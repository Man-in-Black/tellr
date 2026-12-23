/**
 * mailcow-Integration:
 *  - Admin: Instanzen verwalten, Status, Domains, Postfächer (anlegen/ändern/löschen),
 *    Aliasse, Quarantäne, Sync-Jobs, Provisionierung (Postfach + Tellr-Benutzer + Konto)
 *  - Benutzer (Self-Service für verknüpfte Postfächer): Kontingent, Aliasse,
 *    Wegwerf-Adressen, App-Passwörter, Quarantäne, Passwort ändern
 *  - Kontotyp "mailcow" (IMAP/SMTP + SOGo-Kalender/-Kontakte in einem Schritt)
 *
 * Optional per Umgebung vorbelegen: MAILCOW_URL, MAILCOW_API_KEY, MAILCOW_NAME
 */
import crypto from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MailcowLink, MailcowLinkedMailbox, MailcowLinkResult, MailcowMailboxTemplate, MailcowProvisionResult, ServicePrincipals, UserBrief } from '@tellr/shared';
import { assignmentFields, principals } from '../../core/instance-access.js';
import { audit } from '../../core/audit.js';
import { getDb } from '../../core/db.js';
import { delegatedTarget } from '../../core/delegated-target.js';
import { assertDelegatedTarget } from '../../core/safe-fetch.js';
import { AppError, BadRequestError, NotFoundError, publicErrorMessage } from '../../core/errors.js';
import { defineModule, type AccountRecord, type ModuleContext } from '../../core/module.js';
import { tenants, userMoveHandlers } from '../../core/tenants.js';
import { users } from '../../core/users.js';
import { addressInScope, assertTenantAddress, requirePermission, requireUserInScope, tenantScope } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { verifyImapLogin, type ImapConfig, type ImapSecrets } from '../imap/config.js';
import { buildMailcowSetup, mailcowAccountType } from './account.js';
import type { MailcowClient } from './client.js';
import { mailboxFieldsFromTemplate, mapAlias, mapAppPassword, mapDomain, mapMailbox, mapMailboxTemplate, mapQuarantine, mapStatus, mapSyncJob, mapTempAlias } from './map.js';
import { hostnameOf, instances, links, migrations, normalizeBaseUrl } from './store.js';
import { mailcowConfigSection } from './transfer.js';

type InstParams = { Params: { id: string } };
type MeParams = { Params: { instanceId: string; mailbox: string } };

const domainOf = (mailbox: string) => mailbox.split('@')[1] ?? '';
const enc = encodeURIComponent;
const PROTOCOLS = ['imap_access', 'smtp_access', 'dav_access', 'eas_access', 'pop3_access', 'sieve_access'] as const;

/** Postfach auf einer bekannten mailcow-Instanz, zu dem ein Tellr-Konto gehört */
function linkTarget(acc: AccountRecord): { instanceId: string; mailbox: string } | undefined {
  if (acc.type === 'mailcow') {
    const inst = acc.config.instanceId
      ? instances.list().find((i) => i.id === String(acc.config.instanceId))
      : instances.findByHost(String(acc.config.hostname ?? ''));
    // Nur Konten, die sich tatsächlich bei dieser Instanz anmelden – sonst bewiese eine erfolgreiche Anmeldung
    // (requireVerifiedOwner) nichts über das Postfach auf dieser Instanz
    if (!inst || String(acc.config.imapHost ?? '').trim().toLowerCase() !== inst.hostname.toLowerCase()) return undefined;
    return { instanceId: inst.id, mailbox: acc.email.toLowerCase() };
  }
  if (acc.type === 'imap' && acc.config.imapHost) {
    const inst = instances.findByHost(String(acc.config.imapHost));
    const mailbox = String(acc.config.imapUser ?? '').includes('@') ? String(acc.config.imapUser) : acc.email;
    return inst ? { instanceId: inst.id, mailbox: mailbox.toLowerCase() } : undefined;
  }
  return undefined;
}

/**
 * Darf der Benutzer dieses Postfach automatisch (ohne Admin) verknüpft haben? Nur sein eigenes: Die Adresse muss
 * seiner bestätigten Tellr-Adresse entsprechen (von der Administration gesetzt oder per SSO mit email_verified
 * bestätigt – nicht selbst gewählt bei Registrierung/Profiländerung). Gäste und gesperrte Benutzer nie.
 * Sonst könnte ein Benutzer mit einem IMAP-/mailcow-Konto fremde Postfächer (gemeinsame Postfächer, deren Passwort
 * er kennt, oder bei IMAP ohne „@“ im Anmeldenamen eine beliebige Adresse) in den Self-Service ziehen.
 */
function ownMailboxOf(userId: string, mailbox: string): boolean {
  const u = users.row(userId);
  if (!u || u.disabled || u.is_guest || u.email_self_set) return false;
  return u.email.trim().toLowerCase() === mailbox.trim().toLowerCase();
}

/**
 * Ziel einer automatischen Verknüpfung: Postfach des Kontos auf einer bekannten Instanz, Anmeldename = Postfach
 * (die erfolgreiche Anmeldung bei der Einrichtung beweist dann den Besitz genau dieses Postfachs) und Postfach =
 * eigene bestätigte Adresse des Benutzers.
 */
function autoLinkTarget(acc: AccountRecord): { instanceId: string; mailbox: string } | undefined {
  const t = linkTarget(acc);
  // Nur Instanzen, die dem Benutzer zugewiesen sind
  if (!t || !instances.canUse(t.instanceId, acc.userId)) return undefined;
  const login = String(acc.config.imapUser || acc.email || '').trim().toLowerCase();
  if (login !== t.mailbox || acc.email.trim().toLowerCase() !== t.mailbox) return undefined;
  return ownMailboxOf(acc.userId, t.mailbox) ? t : undefined;
}

/** Verknüpft das eigene Postfach des Benutzers, wenn er es als Konto auf einer bekannten mailcow-Instanz einrichtet. */
function autoLink(ctx: ModuleContext, acc: AccountRecord) {
  try {
    const t = autoLinkTarget(acc);
    if (t) links.add(acc.userId, t.instanceId, t.mailbox, { auto: true });
    pruneAutoLinks(ctx, acc.userId);
  } catch {
    /* Verknüpfung ist optional */
  }
}

/** Automatische Verknüpfungen entfernen, zu denen der Benutzer kein passendes Tellr-Konto mehr hat */
function pruneAutoLinks(ctx: ModuleContext, userId: string, removedAccountId?: string) {
  const current = new Set(
    ctx.accounts
      .list(userId)
      .filter((a) => a.id !== removedAccountId)
      .map(autoLinkTarget)
      .filter((t): t is { instanceId: string; mailbox: string } => !!t)
      .map((t) => `${t.instanceId}\u0000${t.mailbox}`),
  );
  for (const l of links.autoForUser(userId)) {
    if (current.has(`${l.instanceId}\u0000${l.mailbox.toLowerCase()}`)) continue;
    links.remove(userId, l.instanceId, l.mailbox);
    audit.log('mailcow.link_removed', { userId, actorId: null, details: { mailbox: l.mailbox, auto: true } });
  }
}

const APP_PW_PROTOCOLS = ['imap_access', 'smtp_access', 'dav_access'];

/** Eigenes Mail-Konto des Benutzers für dieses Postfach (mailcow oder IMAP) */
function mailAccountFor(ctx: ModuleContext, userId: string, mailbox: string): AccountRecord | undefined {
  const mb = mailbox.toLowerCase();
  return ctx.accounts
    .list(userId)
    .find((a) => (a.type === 'mailcow' || a.type === 'imap') && (a.email.toLowerCase() === mb || String(a.config.imapUser ?? '').toLowerCase() === mb));
}

/** Vom Admin über ein App-Passwort eingerichtet? */
const isManaged = (acc: AccountRecord, instanceId?: string) =>
  acc.type === 'mailcow' && !!acc.config.appPasswordId && (!instanceId || acc.config.instanceId === instanceId);

/**
 * Richtet dem Benutzer das Postfach in Tellr ein, ohne dass jemand dessen Passwort kennt:
 * Tellr legt in mailcow ein App-Passwort (IMAP/SMTP/DAV) an und baut damit ein mailcow-Konto.
 * Das Passwort liegt nur verschlüsselt im Konto; beim Löschen des Kontos wird es in mailcow entfernt.
 */
async function grantMailAccess(ctx: ModuleContext, userId: string, instanceId: string, mailbox: string): Promise<{ accountId: string; created: boolean }> {
  const existing = mailAccountFor(ctx, userId, mailbox);
  if (existing) return { accountId: existing.id, created: false };

  const user = users.get(userId);
  if (!user) throw new NotFoundError('Benutzer');
  const client = instances.client(instanceId);
  const listIds = async () => (await client.getList(`app-passwd/all/${enc(mailbox)}`)).map(mapAppPassword).map((p) => p.id);

  const before = new Set(await listIds());
  const password = randomPassword(32);
  await client.write('add/app-passwd', {
    username: mailbox,
    app_name: `Tellr (${user.email})`,
    app_passwd: password,
    app_passwd2: password,
    active: '1',
    protocols: APP_PW_PROTOCOLS,
  });
  const appPasswordId = (await listIds()).find((id) => !before.has(id));
  if (!appPasswordId) throw new AppError(502, 'mailcow_error', 'mailcow: App-Passwort wurde angelegt, aber nicht gefunden');

  try {
    // verify: der IMAP/SMTP-Login mit dem neuen App-Passwort muss klappen
    const setup = await buildMailcowSetup({ name: user.name || mailbox, email: mailbox, password, instanceId, enableDav: true }, { verify: true });
    setup.config = { ...setup.config, appPasswordId };
    return { accountId: ctx.accounts.create(userId, 'mailcow', setup, { loginProven: true }).id, created: true };
  } catch (err) {
    await client.write('delete/app-passwd', [appPasswordId]).catch(() => undefined);
    throw err;
  }
}

/** App-Passwort eines vom Admin eingerichteten Kontos in mailcow löschen (Konto wurde entfernt) */
async function revokeAppPassword(ctx: ModuleContext, acc: AccountRecord) {
  if (!isManaged(acc) || !acc.config.instanceId) return;
  try {
    const client = instances.client(String(acc.config.instanceId));
    const id = String(acc.config.appPasswordId);
    // Nur ein App-Passwort genau dieses Postfachs löschen, das Tellr angelegt hat (Name „Tellr (…)“, siehe grantMailAccess)
    const own = (await client.getList(`app-passwd/all/${enc(acc.email.toLowerCase())}`)).map(mapAppPassword).find((p) => p.id === id);
    if (!own || !/^Tellr \(/.test(own.name)) {
      ctx.log.warn({ mailbox: acc.email, appPasswordId: id }, 'mailcow: App-Passwort gehört nicht zu diesem Konto – nicht gelöscht');
      return;
    }
    await client.write('delete/app-passwd', [id]);
    audit.log('mailcow.access_revoked', { userId: acc.userId, details: { mailbox: acc.email, appPasswordId: acc.config.appPasswordId } });
  } catch (err) {
    ctx.log.warn({ err, mailbox: acc.email }, 'mailcow: App-Passwort konnte nicht gelöscht werden');
  }
}

/** Läuft das Modul? (gesetzt in init) */
let activeCtx: ModuleContext | null = null;

/**
 * Mandantenwechsel: vom Admin zugeordnete Postfächer samt eingerichtetem Konto (und App-Passwort) entziehen. Bleiben
 * dürfen das Postfach mit der eigenen bestätigten Adresse und Postfächer, deren Domain zum neuen Mandanten gehört.
 * Bei abgeschaltetem Modul lässt sich das App-Passwort nicht entfernen – dann holt init das nach (revokePending).
 */
userMoveHandlers.push((userId, { to }) => {
  const db = getDb();
  const keep = (mailbox: string) => ownMailboxOf(userId, mailbox) || tenants.forEmail(mailbox) === to;
  let removed = 0;
  if (db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'mailcow_links'`).get()) {
    for (const l of links.forUser(userId).filter((x) => !keep(x.mailbox))) {
      links.remove(userId, l.instanceId, l.mailbox);
      removed++;
    }
  }
  const managed = (
    db
      .prepare(`SELECT id, email FROM accounts WHERE user_id = ? AND type = 'mailcow' AND json_extract(config_json, '$.appPasswordId') IS NOT NULL`)
      .all(userId) as { id: string; email: string }[]
  ).filter((a) => !keep(a.email));
  const flag = db.prepare(`UPDATE accounts SET enabled = 0, config_json = json_set(config_json, '$.revokePending', json('true')) WHERE id = ?`);
  for (const a of managed) flag.run(a.id);
  return { removed: removed + managed.length, after: () => activeCtx && removePending(activeCtx, managed.map((a) => a.id)) };
});

/** Zum Entzug vorgemerkte Konten löschen (das App-Passwort entfernt der account.deleted-Handler) */
function removePending(ctx: ModuleContext, ids?: string[]) {
  const rows = getDb()
    .prepare(`SELECT id, user_id, email FROM accounts WHERE type = 'mailcow' AND json_extract(config_json, '$.revokePending') = 1`)
    .all() as { id: string; user_id: string; email: string }[];
  for (const r of rows.filter((x) => !ids || ids.includes(x.id))) {
    ctx.accounts.delete(r.user_id, r.id).catch((err) => ctx.log.warn({ err, mailbox: r.email }, 'mailcow: Konto nach Mandantenwechsel nicht entfernt'));
  }
}

/**
 * Grenzen der delegierten Rolle `mailcow.manage` (der API-Schlüssel kann alles – Tellr muss selbst eingrenzen):
 *  - Postfächer mit der Adresse eines Super-Admins verwaltet nur ein Super-Admin
 *  - mit `targetUserId` (Verknüpfen/Mailzugriff einrichten): das Postfach mit der bestätigten Adresse eines anderen
 *    Benutzers nur diesem selbst zuordnen, und fremde Postfächer nicht mit sich selbst verknüpfen
 * Sonst könnte ein Rolleninhaber sich per App-Passwort die Mail beliebiger Kolleginnen (auch der Admins) einrichten.
 */
function guardMailbox(req: FastifyRequest, mailbox: string, targetUserId?: string) {
  if (req.user.isAdmin) return;
  const mb = mailbox.trim().toLowerCase();
  const db = getDb();
  const adminMailbox = db
    .prepare(
      // Nur die eigene Adresse eines Super-Admins – Funktionspostfächer (info@, support@ …), an denen auch ein Admin
      // hängt, soll der Helpdesk weiter verwalten können
      `SELECT 1 FROM users WHERE is_admin = 1 AND email = ? LIMIT 1`,
    )
    .get(mb);
  if (adminMailbox) throw new AppError(403, 'forbidden', 'Postfächer von Super-Admins kann nur ein Super-Admin verwalten');
  if (targetUserId === undefined) return;
  const owner = db.prepare('SELECT id FROM users WHERE email = ? AND email_self_set = 0 AND is_guest = 0').get(mb) as { id: string } | undefined;
  if (owner && owner.id !== targetUserId) {
    throw new AppError(403, 'forbidden', 'Das Postfach ist die Adresse eines anderen Benutzers – nur ein Super-Admin kann es jemand anderem zuordnen');
  }
  if (targetUserId === req.user.id && owner?.id !== req.user.id) {
    throw new AppError(403, 'forbidden', 'Fremde Postfächer mit sich selbst verknüpfen kann nur ein Super-Admin');
  }
}

/**
 * Mandanten: delegierte Verwalter (mailcow.manage ohne Super-Admin) sehen und ändern nur Postfächer, Aliase, Domains,
 * Quarantäne-Einträge und Sync-Jobs, deren Adresse zum eigenen Mandanten gehört (admin.ts addressInScope) – fremde
 * gelten als nicht vorhanden (404). Ergänzt guardMailbox, ersetzt es nicht.
 */
function requireAddressInScope(req: FastifyRequest, address: string) {
  if (!addressInScope(req, address)) throw new NotFoundError('Postfach');
}

/** Neue Adresse (Postfach, Alias, Tellr-Benutzer) durch delegierte Verwalter nur mit Domains des eigenen Mandanten */
function assertNewAddress(req: FastifyRequest, address: string) {
  const scope = tenantScope(req);
  if (scope) assertTenantAddress(address, scope);
}

/** Prüft, dass das Postfach mit dem Benutzer verknüpft ist, und liefert den API-Client. */
function own(req: FastifyRequest, instanceId: string, mailbox: string) {
  const mb = mailbox.trim().toLowerCase();
  const link = links.get(req.user.id, instanceId, mb);
  // Automatische Verknüpfungen bei jedem Zugriff erneut prüfen (z. B. ältere Verknüpfungen von vor dieser Regel oder
  // inzwischen geänderte Tellr-Adresse) – vom Admin angelegte Verknüpfungen gelten unverändert
  // Automatische Verknüpfungen nur für das eigene Postfach auf einer zugewiesenen Instanz
  if (!link || (link.auto && (!ownMailboxOf(req.user.id, mb) || !instances.canUse(instanceId, req.user.id)))) {
    throw new AppError(403, 'forbidden', 'Dieses Postfach ist nicht mit Ihrem Benutzer verknüpft');
  }
  return { client: instances.client(instanceId), mailbox: mb, auto: link.auto };
}

/**
 * Sensible Aktionen (Postfach-Passwort ändern, App-Passwörter anlegen) bei automatisch verknüpften Postfächern:
 * nur, wenn der Benutzer aktuell ein Tellr-Konto mit dieser Adresse auf dieser Instanz hat und dessen
 * gespeicherte Zugangsdaten noch gültig sind (frische IMAP-Anmeldung). Vom Admin verknüpfte Postfächer sind frei.
 */
async function requireVerifiedOwner(ctx: ModuleContext, userId: string, instanceId: string, mailbox: string, auto: boolean) {
  if (!auto) return;
  const denied = (msg: string) =>
    new AppError(
      403,
      'mailcow_owner_unverified',
      `${msg} Diese Aktion ist für automatisch verknüpfte Postfächer nur mit einem gültigen eigenen Konto möglich – bitte das Konto unter Einstellungen → Konten neu verbinden oder die Verknüpfung durch die Administration bestätigen lassen.`,
    );
  const candidates = ctx.accounts.list(userId).filter((a) => {
    const t = linkTarget(a);
    return !!t && t.instanceId === instanceId && t.mailbox === mailbox;
  });
  if (!candidates.length) throw denied('Kein Tellr-Konto mit dieser Adresse gefunden.');
  for (const acc of candidates) {
    const config = acc.config as unknown as ImapConfig;
    const secrets = acc.secrets as unknown as ImapSecrets;
    if (!config.imapHost || !secrets.imapPassword) continue;
    // Anmeldename muss dem Postfach entsprechen (sonst beweist die Anmeldung nichts über dieses Postfach)
    if (String(config.imapUser || config.email || acc.email).toLowerCase() !== mailbox) continue;
    try {
      if (await verifyImapLogin(config, secrets)) return;
    } catch (err) {
      ctx.log.warn({ err: (err as Error).message, mailbox }, 'mailcow: Zugangsdaten konnten nicht geprüft werden');
      throw new AppError(502, 'mailcow_owner_check_failed', 'Die Zugangsdaten des Postfachs konnten gerade nicht geprüft werden – bitte später erneut versuchen.');
    }
  }
  throw denied('Die gespeicherten Zugangsdaten des Kontos sind nicht mehr gültig.');
}

/** Neue Zugangsdaten in den eigenen Tellr-Konten dieses Postfachs hinterlegen */
function updateAccountSecrets(ctx: ModuleContext, userId: string, mailbox: string, password: string): number {
  let n = 0;
  for (const acc of ctx.accounts.list(userId)) {
    if (acc.email.toLowerCase() !== mailbox && String(acc.config.imapUser ?? '').toLowerCase() !== mailbox) continue;
    if (acc.type !== 'mailcow' && acc.type !== 'imap') continue;
    if (isManaged(acc)) continue; // nutzt ein App-Passwort, das bleibt gültig
    const secrets: Record<string, unknown> = { ...acc.secrets, imapPassword: password };
    if (secrets.smtpPassword) secrets.smtpPassword = password;
    ctx.accounts.update(userId, acc.id, { secrets, status: 'ok', statusMessage: null });
    n++;
  }
  return n;
}

function randomPassword(len = 24): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
}

/**
 * Nur ASCII: mailcow wandelt Unicode-Domains per idn_to_ascii um – Vollbreiten-/IDN-Schreibweisen fänden sonst keinen
 * Mandanten (→ Standardmandant), würden bei mailcow aber zur echten (fremden) Domain
 */
const LOCAL_PART_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
const ALIAS_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]*@[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;

const mailboxCreateSchema = z.object({
  localPart: z.string().min(1).max(64).regex(LOCAL_PART_RE, 'Ungültiger Teil vor dem @ (nur ASCII)'),
  domain: z.string().min(3).max(253).regex(DOMAIN_RE, 'Ungültige Domain (nur ASCII, ggf. Punycode)'),
  name: z.string().max(200).default(''),
  password: z.string().min(8),
  quotaMb: z.number().int().min(0).max(10_000_000).default(3072),
  active: z.boolean().default(true),
  templateId: z.string().max(20).optional(),
});

/**
 * Body für POST add/mailbox. Mit Vorlage werden deren Einstellungen (Protokolle, Tags, ACLs,
 * TLS, Quarantäne, Ratelimit …) übernommen; Kontingent und Aktiv-Status kommen aus dem Formular,
 * das sie mit den Werten der Vorlage vorbelegt.
 * keepPassword: Tellr richtet mit dem Passwort direkt ein Konto ein – ein erzwungener
 * Passwortwechsel würde dieses Konto beim ersten Login ins Leere laufen lassen.
 */
async function mailboxAddBody(client: MailcowClient, b: z.infer<typeof mailboxCreateSchema>, keepPassword: boolean): Promise<Record<string, unknown>> {
  let fromTemplate: Record<string, unknown> = {};
  if (b.templateId) {
    const tpl = (await client.getList('mailbox/template/all')).find((t) => String(t.id) === b.templateId);
    if (!tpl) throw new BadRequestError('Postfachvorlage nicht gefunden');
    fromTemplate = mailboxFieldsFromTemplate(tpl);
  }
  return {
    force_pw_update: '0',
    ...fromTemplate,
    ...(keepPassword ? { force_pw_update: '0' } : {}),
    local_part: b.localPart,
    domain: b.domain,
    name: b.name,
    password: b.password,
    password2: b.password,
    quota: String(b.quotaMb),
    active: b.active ? '1' : '0',
  };
}

export default defineModule({
  id: 'mailcow',
  name: 'mailcow',
  permissions: [
    { kind: 'config', description: 'mailcow-Instanzen mit Adresse und API-Schlüssel anlegen, ändern, löschen und testen' },
    {
      kind: 'manage',
      label: 'Postfächer verwalten',
      description: 'Domains, Postfächer, Aliasse, Quarantäne und Sync-Jobs; Postfächer mit Tellr-Benutzern verknüpfen und neue Benutzer anlegen',
    },
  ],
  description: 'Verwaltung und Self-Service für mailcow-Mailserver',
  features: ['mailcow'],
  migrations,
  accountTypes: [mailcowAccountType],
  configSections: [mailcowConfigSection],

  init(ctx) {
    // Instanz aus Umgebungsvariablen vorbelegen
    const url = process.env.MAILCOW_URL;
    const key = process.env.MAILCOW_API_KEY;
    if (url && key && !instances.list().length) {
      try {
        instances.create({ name: process.env.MAILCOW_NAME ?? 'mailcow', baseUrl: url, apiKey: key });
      } catch (err) {
        ctx.log.warn({ err }, 'mailcow-Instanz aus Umgebung konnte nicht angelegt werden');
      }
    }
    activeCtx = ctx;
    ctx.bus.internal.on('account.created', (acc) => autoLink(ctx, acc));
    ctx.bus.internal.on('account.updated', (acc) => autoLink(ctx, acc));
    ctx.bus.internal.on('account.deleted', (acc) => {
      try {
        pruneAutoLinks(ctx, acc.userId, acc.id);
      } catch (err) {
        ctx.log.warn({ err }, 'mailcow: automatische Verknüpfungen konnten nicht bereinigt werden');
      }
      void revokeAppPassword(ctx, acc);
    });
    removePending(ctx); // Umzug bei abgeschaltetem Modul
  },

  routes(app, ctx) {
    /* ═════════════════════════════ Admin ═════════════════════════════ */

    app.get('/instances', async (req) => {
      requirePermission(req, 'mailcow.config', 'mailcow.manage');
      return instances.list();
    });

    /** Benutzer und Gruppen für die Zuweisung (delegiert: nur eigener Mandant) */
    app.get('/principals', async (req): Promise<ServicePrincipals> => {
      requirePermission(req, 'mailcow.config');
      return principals(tenantScope(req));
    });

    app.post('/instances', async (req) => {
      requirePermission(req, 'mailcow.config');
      const body = parse(
        z.object({ name: z.string().max(100).default(''), baseUrl: z.string().min(3), apiKey: z.string().min(8), ...assignmentFields }),
        req.body,
      );
      // Instanz-Hosts gelten als freigegebene Ziele für alle (IMAP/SMTP/DAV) – delegierte Rollen nur öffentliche
      await assertDelegatedTarget(req.user, normalizeBaseUrl(body.baseUrl), undefined);
      const created = instances.create(body);
      instances.setAccess(created.id, body, tenantScope(req));
      const inst = instances.get(created.id);
      delegatedTarget.record(`mailcow:${inst.id}`, req.user, inst.baseUrl, '');
      audit.log('mailcow.instance_created', { req, details: { baseUrl: inst.baseUrl, allUsers: inst.allUsers } });
      return inst;
    });

    app.patch<InstParams>('/instances/:id', async (req) => {
      requirePermission(req, 'mailcow.config');
      const body = parse(
        z.object({
          name: z.string().max(100).optional(),
          baseUrl: z.string().optional(),
          apiKey: z.string().optional(),
          // Ohne Vorgaben: fehlende Felder lassen die Zuweisung unverändert
          allUsers: z.boolean().optional(),
          userIds: z.array(z.string().max(100)).max(5000).optional(),
          groupIds: z.array(z.string().max(100)).max(1000).optional(),
        }),
        req.body,
      );
      const prev = instances.get(req.params.id);
      const prevUrl = prev.baseUrl;
      if (body.baseUrl) await assertDelegatedTarget(req.user, normalizeBaseUrl(body.baseUrl), prevUrl);
      instances.update(req.params.id, body);
      if (body.allUsers !== undefined || body.userIds || body.groupIds) {
        instances.setAccess(
          req.params.id,
          { allUsers: body.allUsers ?? prev.allUsers, userIds: body.userIds ?? prev.userIds, groupIds: body.groupIds ?? prev.groupIds },
          tenantScope(req),
        );
      }
      const inst = instances.get(req.params.id);
      delegatedTarget.record(`mailcow:${inst.id}`, req.user, inst.baseUrl, prevUrl);
      audit.log('mailcow.instance_updated', { req, details: { id: inst.id, keyChanged: !!body.apiKey, allUsers: inst.allUsers } });
      return inst;
    });

    app.delete<InstParams>('/instances/:id', async (req) => {
      requirePermission(req, 'mailcow.config');
      instances.delete(req.params.id);
      delegatedTarget.forget(`mailcow:${req.params.id}`);
      audit.log('mailcow.instance_deleted', { req, details: { id: req.params.id } });
      return { ok: true };
    });

    app.post<InstParams>('/instances/:id/test', async (req) => {
      requirePermission(req, 'mailcow.config');
      const v = await instances.client(req.params.id).getObject<{ version?: string }>('status/version');
      return { ok: true, version: v?.version ?? null };
    });

    app.get<InstParams>('/instances/:id/status', async (req) => {
      requirePermission(req, 'mailcow.manage');
      const c = instances.client(req.params.id);
      const [version, containers, vmail] = await Promise.allSettled([c.getObject('status/version'), c.getObject('status/containers'), c.getObject('status/vmail')]);
      if (version.status === 'rejected' && containers.status === 'rejected') throw version.reason;
      const val = <T>(r: PromiseSettledResult<T>) => (r.status === 'fulfilled' ? r.value : null);
      return mapStatus(val(version), val(containers), val(vmail));
    });

    app.get<InstParams>('/instances/:id/domains', async (req) => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('domain/all')).map(mapDomain).filter((d) => addressInScope(req, `x@${d.domain}`));
    });

    app.get<InstParams>('/instances/:id/mailboxes', async (req) => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('mailbox/all'))
        .map(mapMailbox)
        .filter((m) => addressInScope(req, m.username))
        .sort((a, b) => a.username.localeCompare(b.username));
    });

    app.post<InstParams>('/instances/:id/mailboxes', async (req) => {
      requirePermission(req, 'mailcow.manage');
      const b = parse(mailboxCreateSchema, req.body);
      // Postfach mit der Adresse eines Super-Admins neu anlegen (→ dessen Mails empfangen) nur Super-Admins
      guardMailbox(req, `${b.localPart}@${b.domain}`);
      assertNewAddress(req, `${b.localPart}@${b.domain}`);
      const client = instances.client(req.params.id);
      await client.write('add/mailbox', await mailboxAddBody(client, b, false));
      const mailbox = `${b.localPart}@${b.domain}`.toLowerCase();
      audit.log('mailcow.mailbox_created', { req, details: { mailbox, templateId: b.templateId ?? null } });
      return { ok: true, mailbox };
    });

    /** Postfachvorlagen der Instanz (mailcow ab 2023; ältere Versionen liefern keine) */
    app.get<InstParams>('/instances/:id/templates', async (req): Promise<MailcowMailboxTemplate[]> => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('mailbox/template/all'))
        .map(mapMailboxTemplate)
        .filter((t) => t.id)
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
    });

    app.patch<InstParams & { Params: { mailbox: string } }>('/instances/:id/mailboxes/:mailbox', async (req) => {
      requirePermission(req, 'mailcow.manage');
      const b = parse(
        z.object({ name: z.string().max(200).optional(), quotaMb: z.number().int().min(0).optional(), active: z.boolean().optional(), password: z.string().min(8).optional() }),
        req.body,
      );
      const attr: Record<string, unknown> = {};
      if (b.name !== undefined) attr.name = b.name;
      if (b.quotaMb !== undefined) attr.quota = String(b.quotaMb);
      if (b.active !== undefined) attr.active = b.active ? '1' : '0';
      if (b.password) {
        attr.password = b.password;
        attr.password2 = b.password;
      }
      if (!Object.keys(attr).length) throw new BadRequestError('Keine Änderungen angegeben');
      requireAddressInScope(req, req.params.mailbox);
      guardMailbox(req, req.params.mailbox);
      await instances.client(req.params.id).write('edit/mailbox', { items: [req.params.mailbox], attr });
      audit.log('mailcow.mailbox_updated', { req, details: { mailbox: req.params.mailbox, fields: Object.keys(attr).filter((k) => !k.startsWith('password')), passwordChanged: !!b.password } });
      return { ok: true };
    });

    app.delete<InstParams & { Params: { mailbox: string } }>('/instances/:id/mailboxes/:mailbox', async (req) => {
      requirePermission(req, 'mailcow.manage');
      requireAddressInScope(req, req.params.mailbox);
      guardMailbox(req, req.params.mailbox);
      await instances.client(req.params.id).write('delete/mailbox', [req.params.mailbox]);
      audit.log('mailcow.mailbox_deleted', { req, details: { mailbox: req.params.mailbox } });
      return { ok: true };
    });

    app.get<InstParams>('/instances/:id/aliases', async (req) => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('alias/all'))
        .map(mapAlias)
        .filter((a) => addressInScope(req, a.address))
        .sort((a, b) => a.address.localeCompare(b.address));
    });

    app.post<InstParams>('/instances/:id/aliases', async (req) => {
      requirePermission(req, 'mailcow.manage');
      // Eine einzelne Adresse oder @domain (Catch-all) – mailcow trennt sonst an Leerzeichen/Komma/Semikolon (Prüfung umgehbar)
      const b = parse(
        z.object({ address: z.string().min(3).max(320).regex(ALIAS_RE, 'Ungültige Alias-Adresse (nur ASCII, ggf. Punycode)'), goto: z.string().min(3).max(10_000), active: z.boolean().default(true) }),
        req.body,
      );
      // Alias mit der Adresse eines Super-Admins (→ dessen Mails umleiten) nur Super-Admins; ein Ziel (goto) dorthin ist harmlos
      guardMailbox(req, b.address);
      assertNewAddress(req, b.address);
      await instances.client(req.params.id).write('add/alias', { address: b.address, goto: b.goto, active: b.active ? '1' : '0' });
      audit.log('mailcow.alias_created', { req, details: { address: b.address, goto: b.goto } });
      return { ok: true };
    });

    app.delete<InstParams & { Params: { aliasId: string } }>('/instances/:id/aliases/:aliasId', async (req) => {
      requirePermission(req, 'mailcow.manage');
      if (!req.user.isAdmin || tenantScope(req)) {
        const alias = (await instances.client(req.params.id).getList('alias/all')).map(mapAlias).find((a) => a.id === req.params.aliasId);
        if (alias) guardMailbox(req, alias.address);
        // Delegierte Verwalter: nur Aliase des eigenen Mandanten (unbekannte IDs ebenfalls 404)
        if (tenantScope(req) && (!alias || !addressInScope(req, alias.address))) throw new NotFoundError('Alias');
      }
      await instances.client(req.params.id).write('delete/alias', [req.params.aliasId]);
      audit.log('mailcow.alias_deleted', { req, details: { id: req.params.aliasId } });
      return { ok: true };
    });

    app.get<InstParams>('/instances/:id/quarantine', async (req) => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('quarantine/all')).map(mapQuarantine).filter((q) => addressInScope(req, q.recipient));
    });

    app.delete<InstParams & { Params: { qid: string } }>('/instances/:id/quarantine/:qid', async (req) => {
      requirePermission(req, 'mailcow.manage');
      if (tenantScope(req)) {
        const item = (await instances.client(req.params.id).getList('quarantine/all')).map(mapQuarantine).find((q) => q.id === req.params.qid); // gelöscht wird per id – nur darauf abgleichen
        if (!item || !addressInScope(req, item.recipient)) throw new NotFoundError('Quarantäne-Eintrag');
      }
      await instances.client(req.params.id).write('delete/qitem', [req.params.qid]);
      return { ok: true };
    });

    app.get<InstParams>('/instances/:id/syncjobs', async (req) => {
      requirePermission(req, 'mailcow.manage');
      return (await instances.client(req.params.id).getList('syncjobs/all/no_log')).map(mapSyncJob).filter((j) => addressInScope(req, j.mailbox));
    });

    /* ───────────── Verknüpfungen Benutzer ↔ Postfach ───────────── */

    /** Benutzer zur Auswahl beim Verknüpfen und Anlegen (ohne Gäste) */
    app.get('/users', async (req): Promise<UserBrief[]> => {
      requirePermission(req, 'mailcow.manage');
      // Delegierte Verwalter sehen nur Benutzer ihres Mandanten, Super-Admins alle
      return users
        .adminList(tenantScope(req))
        .filter((u) => !u.isGuest)
        .map((u) => ({ id: u.id, name: u.name, email: u.email }));
    });

    app.get('/links', async (req): Promise<MailcowLink[]> => {
      requirePermission(req, 'mailcow.manage');
      const scope = tenantScope(req);
      return links.all().filter((l) => !scope || users.row(l.userId)?.tenant_id === scope).map((l) => {
        const acc = mailAccountFor(ctx, l.userId, l.mailbox);
        return { ...l, mailAccess: acc ? (isManaged(acc) ? 'managed' : 'own') : null };
      });
    });

    /** Verknüpfen; mit createAccount zusätzlich das Postfach per App-Passwort unter „Mails“ einrichten (auch für bestehende Verknüpfungen) */
    app.post('/links', async (req): Promise<MailcowLinkResult> => {
      requirePermission(req, 'mailcow.manage');
      const b = parse(z.object({ userId: z.string(), instanceId: z.string(), mailbox: z.string().email(), createAccount: z.boolean().default(false) }), req.body);
      requireUserInScope(req, b.userId);
      instances.get(b.instanceId);
      const mailbox = b.mailbox.trim().toLowerCase();
      if (!req.user.isAdmin && users.get(b.userId)?.isAdmin) throw new AppError(403, 'forbidden', 'Super-Admins kann nur ein Super-Admin Postfächer zuordnen');
      requireAddressInScope(req, mailbox);
      guardMailbox(req, mailbox, b.userId);
      const isNew = !links.has(b.userId, b.instanceId, mailbox);
      links.add(b.userId, b.instanceId, mailbox);
      if (isNew) audit.log('mailcow.link_added', { req, userId: b.userId, details: { mailbox } });

      const warnings: string[] = [];
      let accountId: string | null = null;
      let accountCreated = false;
      if (b.createAccount) {
        try {
          const r = await grantMailAccess(ctx, b.userId, b.instanceId, mailbox);
          accountId = r.accountId;
          accountCreated = r.created;
          if (r.created) audit.log('mailcow.access_granted', { req, userId: b.userId, details: { mailbox, accountId } });
        } catch (err) {
          warnings.push(`Verknüpft, aber Mailzugriff nicht eingerichtet: ${(err as Error).message}`);
        }
      }
      return { ok: true, accountId, accountCreated, warnings };
    });

    /** Verknüpfung lösen; mit revoke=1 auch das vom Admin eingerichtete Konto samt App-Passwort entfernen */
    app.delete<{ Querystring: { userId: string; instanceId: string; mailbox: string; revoke?: string } }>('/links', async (req) => {
      requirePermission(req, 'mailcow.manage');
      const { userId, instanceId } = req.query;
      const mailbox = String(req.query.mailbox ?? '').trim().toLowerCase();
      requireUserInScope(req, String(userId));
      // Verknüpfungen/Konten von Super-Admins löst nur ein Super-Admin
      if (!req.user.isAdmin && users.get(String(userId))?.isAdmin) throw new AppError(403, 'forbidden', 'Verknüpfungen von Super-Admins kann nur ein Super-Admin lösen');
      let revoked = 0;
      if (req.query.revoke === '1' || req.query.revoke === 'true') {
        const managed = ctx.accounts.list(userId).filter((a) => isManaged(a, instanceId) && a.email.toLowerCase() === mailbox);
        for (const acc of managed) {
          await ctx.accounts.delete(userId, acc.id); // App-Passwort entfernt der account.deleted-Handler
          revoked++;
        }
      }
      links.remove(userId, instanceId, mailbox);
      audit.log('mailcow.link_removed', { req, userId, details: { mailbox, accountsRemoved: revoked } });
      // Selbst eingerichtete Konten bleiben – der Aufrufer soll das wissen
      return { ok: true, accountsRemoved: revoked, accountRemains: !!mailAccountFor(ctx, userId, mailbox) };
    });

    /* ───────────── Provisionierung ───────────── */

    app.post('/provision', async (req): Promise<MailcowProvisionResult> => {
      requirePermission(req, 'mailcow.manage');
      const b = parse(
        mailboxCreateSchema.extend({
          instanceId: z.string(),
          tellrUser: z.discriminatedUnion('mode', [
            z.object({ mode: z.literal('none') }),
            z.object({ mode: z.literal('existing'), userId: z.string() }),
            z.object({
              mode: z.literal('new'),
              email: z.string().email(),
              name: z.string().min(1),
              password: z.string().min(8),
              isAdmin: z.boolean().optional(),
              mustChangePassword: z.boolean().optional(),
            }),
          ]),
          addAccount: z.boolean().default(true),
        }),
        req.body,
      );
      // Wer nur mailcow verwalten darf, legt keine Super-Admins an
      if (b.tellrUser.mode === 'new' && b.tellrUser.isAdmin && !req.user.isAdmin) {
        throw new AppError(403, 'forbidden', 'Nur Super-Admins können Super-Admins anlegen');
      }
      // Mandanten: Postfach und neuer Tellr-Benutzer nur mit Domains des eigenen Mandanten (wie POST /api/admin/users)
      assertNewAddress(req, `${b.localPart}@${b.domain}`);
      if (b.tellrUser.mode === 'new') assertNewAddress(req, b.tellrUser.email);
      const warnings: string[] = [];
      const client = instances.client(b.instanceId);
      if (b.tellrUser.mode === 'existing') {
        const target = users.get(requireUserInScope(req, b.tellrUser.userId).id);
        if (!target) throw new NotFoundError('Tellr-Benutzer');
        if (target.isAdmin && !req.user.isAdmin) throw new AppError(403, 'forbidden', 'Super-Admins kann nur ein Super-Admin Postfächer zuordnen');
        // Wie beim Verknüpfen: keine fremden Adressen, nichts für sich selbst
        guardMailbox(req, `${b.localPart}@${b.domain}`, target.id);
      } else guardMailbox(req, `${b.localPart}@${b.domain}`);

      await client.write('add/mailbox', await mailboxAddBody(client, b, b.tellrUser.mode !== 'none' && b.addAccount));
      const mailbox = `${b.localPart}@${b.domain}`.toLowerCase();

      let userId: string | null = null;
      if (b.tellrUser.mode === 'existing') userId = b.tellrUser.userId;
      else if (b.tellrUser.mode === 'new') {
        try {
          const u = await users.create({
            email: b.tellrUser.email,
            name: b.tellrUser.name,
            password: b.tellrUser.password,
            isAdmin: b.tellrUser.isAdmin,
            mustChangePassword: b.tellrUser.mustChangePassword ?? true,
            // Delegierte Verwalter legen nur im eigenen Mandanten an; Super-Admins: Domain bzw. eigener Mandant
            tenantId: tenantScope(req),
            inviterId: req.user.id,
            // Nur von Super-Admins gesetzte Adressen gelten als bestätigt (automatische SSO-Verknüpfung per E-Mail,
            // core/sso.ts) – sonst könnte ein mailcow-Verwalter ein Konto mit bekanntem Passwort für einen
            // künftigen Administrator vorbereiten
            emailSelfSet: !req.user.isAdmin,
          });
          userId = u.id;
        } catch (err) {
          warnings.push(`Postfach angelegt, aber Tellr-Benutzer nicht: ${(err as Error).message}`);
        }
      }

      let accountId: string | null = null;
      if (userId) {
        links.add(userId, b.instanceId, mailbox);
        if (b.addAccount) {
          try {
            const setup = await buildMailcowSetup({ name: b.name || mailbox, email: mailbox, password: b.password, instanceId: b.instanceId, enableDav: true }, { verify: false });
            accountId = ctx.accounts.create(userId, 'mailcow', setup, { loginProven: true }).id; // Postfach gerade selbst angelegt
          } catch (err) {
            warnings.push(`Konto konnte nicht angelegt werden: ${(err as Error).message}`);
          }
        }
      }
      audit.log('mailcow.provisioned', { req, userId, details: { mailbox, accountId, instance: hostnameOf(instances.get(b.instanceId).baseUrl) } });
      return { mailbox, userId, accountId, warnings };
    });

    /* ═════════════════════════════ Self-Service ═════════════════════════════ */

    app.get('/me/mailboxes', async (req): Promise<MailcowLinkedMailbox[]> => {
      // Automatische Verknüpfungen nur für das eigene Postfach (siehe ownMailboxOf)
      const mine = links
        .forUser(req.user.id)
        .filter((l) => !links.get(req.user.id, l.instanceId, l.mailbox)?.auto || (ownMailboxOf(req.user.id, l.mailbox) && instances.canUse(l.instanceId, req.user.id)));
      return Promise.all(
        mine.map(async (l) => {
          try {
            const list = await instances.client(l.instanceId).getList(`mailbox/${enc(l.mailbox)}`);
            const raw = list.find((m) => String(m.username ?? '').toLowerCase() === l.mailbox) ?? list[0];
            return { instanceId: l.instanceId, instanceName: l.instanceName ?? '', mailbox: l.mailbox, info: raw ? mapMailbox(raw) : null, error: raw ? null : 'Postfach nicht gefunden' };
          } catch (err) {
            // Fehlertext bereinigt (keine internen Adressen/Pfade an den Client), vollständig nur im Log
            req.log.warn({ err, instanceId: l.instanceId }, 'mailcow: Postfach nicht abrufbar');
            return { instanceId: l.instanceId, instanceName: l.instanceName ?? '', mailbox: l.mailbox, info: null, error: publicErrorMessage((err as Error).message) };
          }
        }),
      );
    });

    app.get<MeParams>('/me/:instanceId/:mailbox/aliases', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      return (await client.getList('alias/all'))
        .map(mapAlias)
        .filter((a) => a.goto.toLowerCase().split(/[,\s]+/).includes(mailbox) && a.address.toLowerCase() !== mailbox);
    });

    /* Wegwerf-Adressen (mailcow: "Spam-Aliasse" / time-limited aliases) */
    const tempList = async (client: ReturnType<typeof instances.client>, mailbox: string) =>
      (await client.getList(`time_limited_aliases/${enc(mailbox)}`)).map(mapTempAlias);

    app.get<MeParams>('/me/:instanceId/:mailbox/temp-aliases', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      return tempList(client, mailbox);
    });

    app.post<MeParams>('/me/:instanceId/:mailbox/temp-aliases', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      const b = parse(z.object({ validityHours: z.number().int().min(1).max(8760 * 2).optional(), description: z.string().max(200).optional() }), req.body ?? {});
      const before = new Set((await tempList(client, mailbox)).map((a) => a.address));
      const body: Record<string, unknown> = { username: mailbox, domain: domainOf(mailbox) };
      if (b.validityHours) body.validity = b.validityHours;
      if (b.description) body.description = b.description;
      await client.write('add/time_limited_alias', body);
      const after = await tempList(client, mailbox);
      return { created: after.find((a) => !before.has(a.address)) ?? null, items: after };
    });

    app.delete<MeParams & { Params: { address: string } }>('/me/:instanceId/:mailbox/temp-aliases/:address', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      const list = await tempList(client, mailbox);
      if (!list.some((a) => a.address.toLowerCase() === req.params.address.toLowerCase())) throw new NotFoundError('Wegwerf-Adresse');
      await client.write('delete/time_limited_alias', [req.params.address]);
      return { ok: true };
    });

    /* App-Passwörter */
    const appPwList = async (client: ReturnType<typeof instances.client>, mailbox: string) =>
      (await client.getList(`app-passwd/all/${enc(mailbox)}`)).map(mapAppPassword);

    app.get<MeParams>('/me/:instanceId/:mailbox/app-passwords', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      return appPwList(client, mailbox);
    });

    app.post<MeParams>('/me/:instanceId/:mailbox/app-passwords', async (req) => {
      const { client, mailbox, auto } = own(req, req.params.instanceId, req.params.mailbox);
      const b = parse(z.object({ name: z.string().min(1).max(100), protocols: z.array(z.enum(PROTOCOLS)).min(1) }), req.body);
      await requireVerifiedOwner(ctx, req.user.id, req.params.instanceId, mailbox, auto);
      const password = randomPassword();
      await client.write('add/app-passwd', {
        username: mailbox,
        app_name: b.name,
        app_passwd: password,
        app_passwd2: password,
        active: '1',
        protocols: b.protocols,
      });
      audit.log('mailcow.app_password_created', { req, details: { mailbox, name: b.name } });
      // Passwort nur in dieser Antwort – wird nirgends gespeichert
      return { password, items: await appPwList(client, mailbox) };
    });

    app.delete<MeParams & { Params: { id: string } }>('/me/:instanceId/:mailbox/app-passwords/:id', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      if (!(await appPwList(client, mailbox)).some((p) => p.id === req.params.id)) throw new NotFoundError('App-Passwort');
      if (ctx.accounts.list(req.user.id).some((a) => isManaged(a, req.params.instanceId) && String(a.config.appPasswordId) === req.params.id)) {
        throw new BadRequestError('Dieses App-Passwort nutzt Tellr für Ihr Postfach unter „Mails“. Entfernen Sie stattdessen das Konto unter Einstellungen → Konten.');
      }
      await client.write('delete/app-passwd', [req.params.id]);
      audit.log('mailcow.app_password_deleted', { req, details: { mailbox, id: req.params.id } });
      return { ok: true };
    });

    /* Quarantäne */
    const myQuarantine = async (client: ReturnType<typeof instances.client>, mailbox: string) =>
      (await client.getList('quarantine/all')).map(mapQuarantine).filter((q) => q.recipient.toLowerCase() === mailbox);

    app.get<MeParams>('/me/:instanceId/:mailbox/quarantine', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      return myQuarantine(client, mailbox);
    });

    app.delete<MeParams & { Params: { qid: string } }>('/me/:instanceId/:mailbox/quarantine/:qid', async (req) => {
      const { client, mailbox } = own(req, req.params.instanceId, req.params.mailbox);
      if (!(await myQuarantine(client, mailbox)).some((q) => q.id === req.params.qid)) throw new NotFoundError('Quarantäne-Eintrag');
      await client.write('delete/qitem', [req.params.qid]);
      return { ok: true };
    });

    /* Postfach-Passwort ändern (Bestätigung mit dem Tellr-Passwort) */
    app.post<MeParams>('/me/:instanceId/:mailbox/password', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
      const { client, mailbox, auto } = own(req, req.params.instanceId, req.params.mailbox);
      const b = parse(z.object({ tellrPassword: z.string().min(1), password: z.string().min(8) }), req.body);
      if (!(await users.checkPassword(req.user.id, b.tellrPassword))) throw new AppError(400, 'invalid_password', 'Tellr-Passwort ist falsch');
      await requireVerifiedOwner(ctx, req.user.id, req.params.instanceId, mailbox, auto);
      await client.write('edit/mailbox', { items: [mailbox], attr: { password: b.password, password2: b.password } });
      const updated = updateAccountSecrets(ctx, req.user.id, mailbox, b.password);
      audit.log('mailcow.mailbox_password_changed', { req, details: { mailbox, accountsUpdated: updated } });
      return { ok: true, accountsUpdated: updated };
    });
  },
});
