/**
 * Team-Posteingang für gemeinsam genutzte Postfächer (freigegebenes Microsoft-Postfach, dasselbe
 * IMAP-Postfach bei mehreren Benutzern …): Zuweisung, Status, interne Kommentare, Verlauf und
 * Kollisionshinweis („Anna antwortet gerade“).
 *
 *  - Die Verwaltung (Rolle `teaminbox.manage`) legt Team-Postfächer an: Adresse + Mitglieder (Benutzer/Gruppen).
 *  - Den Teamzustand sieht nur, wer Mitglied ist UND das Postfach selbst eingebunden hat (vom Anbieter bestätigte
 *    Konto-Adresse oder per Graph geprüftes freigegebenes Microsoft-Postfach mit dieser Adresse).
 *  - Schlüssel einer Nachricht: Team-Postfach + Message-ID-Header (siehe store.ts).
 *  - Hook `messageList`/`messageView` → `team` an Listeneinträgen und der geöffneten Nachricht
 *  - Hook `afterSend` → optional Status „wartet“/„erledigt“ nach einer Antwort
 *  - Ereignisse: `teaminbox.changed` (auch als Webhook), `teaminbox.comment`, `teaminbox.presence`, `teaminbox.notify`
 *
 * Abschalten: TELLR_DISABLED_MODULES=teaminbox
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  mentionHandle,
  mentionsHandle,
  TEAM_STATUSES,
  type MessageSummary,
  type ServerEvent,
  type TeamInbox,
  type TeamInboxDirectory,
  type TeamItemDetail,
  type TeamLocation,
  type TeamMember,
  type TeamMessageMeta,
  type TeamOverviewItem,
  type TeamStatus,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { getDb } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { moveFolderRefs } from '../../core/folder-refs.js';
import { userGroups } from '../../core/groups.js';
import { defineModule, type AccountRecord, type ModuleContext } from '../../core/module.js';
import { users } from '../../core/users.js';
import { addressInScope, requirePermission, tenantScope } from '../../routes/admin.js';
import { DEFAULT_TENANT_ID, tenants } from '../../core/tenants.js';
import { parse } from '../../routes/util.js';
import { instances as mailcowInstances } from '../mailcow/store.js';
import { pushStore } from '../notifications/push.js';
import { PresenceTracker } from './presence.js';
import {
  boxStore,
  commentStore,
  defaultInfo,
  historyStore,
  itemStore,
  locationStore,
  MAX_KEY,
  messageKey,
  migrations,
  normalizeMessageId,
  type Box,
} from './store.js';

let ctxRef: ModuleContext | null = null;
const presence = new PresenceTracker();
let sweepTimer: NodeJS.Timeout | null = null;
let pruneTimer: NodeJS.Timeout | null = null;

/** Erledigte Einträge ohne Änderung nach so vielen Tagen entfernen */
const RETENTION_DAYS = Math.max(30, Number(process.env.TEAMINBOX_RETENTION_DAYS) || 365);
/** Fundorte (welche Nachricht hat welche Provider-ID bei wem) nach so vielen Tagen ohne Sichtung entfernen */
const LOCATION_DAYS = 180;
/** Obergrenze gespeicherter Einträge je Team-Postfach (Schlüssel kommen vom Client) */
const MAX_ITEMS_PER_BOX = 500_000;
const MAX_COMMENTS_PER_ITEM = 500;
const MAX_COMMENT = 4000;

type IdParams = { Params: { id: string } };

/* ───────────────────────────── Zugriff ───────────────────────────── */

const norm = (s: string) => s.trim().toLowerCase();

const normHost = (h: unknown) => String(h ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

/** Hosts der vom Admin eingerichteten mailcow-Instanzen (leer ohne mailcow-Modul) */
function mailcowHosts(): Set<string> {
  try {
    if (!ctxRef?.registry.modules.some((m) => m.id === 'mailcow')) return new Set();
    return new Set(mailcowInstances.list().map((i) => normHost(i.hostname)).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** Nachweis, dass ein Konto ein Postfach eingebunden hat: Adresse, bei IMAP zusätzlich der Server */
interface MailboxClaim {
  address: string;
  /** Nur IMAP: zählt nur für Team-Postfächer, deren hinterlegter IMAP-Server genau dieser ist */
  imapHost?: string;
}

/**
 * Eigenes Postfach eines Kontos – die Formular-Adresse allein zählt nie, und nur, wenn die Anmeldung mit diesen Daten
 * schon geklappt hat (loginProven – nicht nach einem bloßen Konfigurationsimport) und der Anbieter sie nicht inzwischen ablehnt:
 *  - Microsoft: nur der UPN (Anmeldename, vom Verzeichnis bestätigt; `mail` kann bei Mandant „common“ frei gesetzt sein)
 *  - Google: die bei der Anmeldung gelieferte Adresse
 *  - mailcow: Login-Benutzername, wenn der Server eine vom Admin eingerichtete mailcow-Instanz ist
 *  - IMAP (und mailcow mit eigenem Server): Login-Benutzername, aber nur zusammen mit dem IMAP-Server – zählt nur,
 *    wenn am Team-Postfach genau dieser Server hinterlegt ist (der Server ist sonst frei wählbar)
 */
function ownClaim(a: AccountRecord): MailboxClaim | null {
  if (!a.loginProven || a.status === 'reauth') return null;
  if (a.type === 'microsoft') {
    const upn = norm(String(a.config.userPrincipalName ?? ''));
    return upn.includes('@') ? { address: upn } : null;
  }
  if (a.type === 'google') {
    const e = norm(a.email ?? '');
    return e.includes('@') ? { address: e } : null;
  }
  if (a.type === 'imap' || a.type === 'mailcow') {
    const login = norm(String(a.config.imapUser || a.config.email || a.email || ''));
    const host = normHost(a.config.imapHost);
    if (!login.includes('@') || !host) return null;
    if (a.type === 'mailcow' && mailcowHosts().has(host)) return { address: login };
    return { address: login, imapHost: host };
  }
  return null;
}

const claimMatches = (c: MailboxClaim, box: Box) => c.address === box.address && (!c.imapHost || (!!box.imapHost && c.imapHost === box.imapHost));

/*
 * Freigegebene Postfächer (nur Microsoft): Die Liste in den Konto-Einstellungen trägt der Benutzer selbst ein – gezählt
 * wird ein Postfach erst, wenn Graph den Zugriff bestätigt hat (Posteingang abrufbar). Ergebnis zwischengespeichert;
 * die Prüfung läuft im Hintergrund, bis dahin zählt das Postfach nicht.
 */
const sharedChecks = new Map<string, { ok: boolean; at: number }>();
const sharedPending = new Set<string>();
const SHARED_OK_TTL_MS = 6 * 3600_000;
const SHARED_FAIL_TTL_MS = 10 * 60_000;
const SHARED_CHECKS_MAX = 20_000;

function sharedReachable(acc: AccountRecord, address: string): boolean {
  const key = `${acc.id}|${address}`;
  const hit = sharedChecks.get(key);
  if ((!hit || Date.now() - hit.at > (hit.ok ? SHARED_OK_TTL_MS : SHARED_FAIL_TTL_MS)) && !sharedPending.has(key)) {
    sharedPending.add(key);
    void (async () => {
      let ok = false;
      try {
        ok = !!(await ctxRef!.accounts.providersFor(acc).mail?.getMailboxFolderId?.(address, 'inbox'));
      } catch {
        ok = false;
      }
      if (sharedChecks.size >= SHARED_CHECKS_MAX) sharedChecks.clear();
      sharedChecks.set(key, { ok, at: Date.now() });
      sharedPending.delete(key);
      if (ok !== !!hit?.ok) audienceCache.clear();
    })();
  }
  // Abgelaufenes „erreichbar“ gilt weiter, bis die neue Prüfung durch ist
  return !!hit?.ok;
}

function verifiedShared(acc: AccountRecord): string[] {
  if (acc.type !== 'microsoft') return [];
  const shared = acc.settings.sharedMailboxes;
  if (!Array.isArray(shared)) return [];
  return [...new Set(shared.filter((s): s is string => typeof s === 'string' && s.includes('@')).map(norm))].slice(0, 50).filter((s) => sharedReachable(acc, s));
}

/** Postfächer, die der Benutzer nachweislich eingebunden hat (bestätigte eigene Postfächer, geprüfte freigegebene) */
function mailboxClaims(userId: string): MailboxClaim[] {
  const out: MailboxClaim[] = [];
  for (const a of ctxRef!.accounts.withCapability(userId, 'mail')) {
    const own = ownClaim(a);
    if (own) out.push(own);
    for (const s of verifiedShared(a)) out.push({ address: s });
  }
  return out;
}

const hasMailbox = (claims: MailboxClaim[], box: Box) => claims.some((c) => claimMatches(c, box));

/** Team-Postfächer, die der Benutzer sehen darf: Mitglied und selbst eingebunden */
function accessibleBoxes(userId: string): Box[] {
  const boxes = boxStore.boxesOfMember(userId);
  if (!boxes.length) return [];
  const claims = mailboxClaims(userId);
  return boxes.filter((b) => hasMailbox(claims, b));
}

function requireBox(userId: string, boxId: string): Box {
  const box = accessibleBoxes(userId).find((b) => b.id === boxId);
  if (!box) throw new NotFoundError('Team-Postfach');
  return box;
}

/** Mitglieder mit eingebundenem Postfach (Empfänger von Ereignissen, mögliche Zuständige) – kurz zwischengespeichert */
const audienceCache = new Map<string, { ids: string[]; at: number }>();
const AUDIENCE_TTL_MS = 30_000;

function audience(box: Box): string[] {
  const hit = audienceCache.get(box.id);
  if (hit && Date.now() - hit.at < AUDIENCE_TTL_MS) return hit.ids;
  const ids = boxStore.memberIds(box.id).filter((u) => hasMailbox(mailboxClaims(u), box));
  audienceCache.set(box.id, { ids, at: Date.now() });
  return ids;
}

function toMember(id: string): TeamMember | null {
  const u = users.get(id);
  return u ? { id: u.id, name: u.name, email: u.email, avatarUrl: u.avatarUrl ?? null } : null;
}

const members = (box: Box) => audience(box).map(toMember).filter((m): m is TeamMember => !!m);

/** Team-Postfach (aus `boxes`), zu dem ein Ordner eines Kontos nachweislich gehört */
function boxOf(acc: AccountRecord, folderId: string, boxes: Box[]): Box | undefined {
  try {
    const shared = acc.type === 'microsoft' ? ctxRef!.accounts.providersFor(acc).mail?.mailboxAddressOf?.(folderId) : null;
    if (shared) return verifiedShared(acc).includes(norm(shared)) ? boxes.find((b) => b.address === norm(shared)) : undefined;
  } catch {
    /* Provider nicht verfügbar → eigenes Postfach */
  }
  const claim = ownClaim(acc);
  return claim ? boxes.find((b) => claimMatches(claim, b)) : undefined;
}

/* ───────────────────────────── Zustand an Nachrichten ───────────────────────────── */

/**
 * Hängt `team` an Nachrichten aus Team-Postfächern und merkt sich, unter welcher Provider-ID der Benutzer
 * sie sieht (für Links aus Benachrichtigungen). Eigene Mails des Team-Postfachs (Absender = Postfach) bleiben außen vor.
 */
function attach<T extends MessageSummary>(userId: string, items: T[], defaults: { accountId?: string; folderId?: string } = {}): T[] {
  const boxes = accessibleBoxes(userId);
  if (!boxes.length || !items.length) return items;
  const accounts = new Map<string, AccountRecord | null>();
  const account = (id: string) => {
    if (!accounts.has(id)) {
      try {
        accounts.set(id, ctxRef!.accounts.get(userId, id));
      } catch {
        accounts.set(id, null);
      }
    }
    return accounts.get(id);
  };
  const perBox = new Map<string, { box: Box; entries: { index: number; key: string; accountId: string; folderId: string }[] }>();
  items.forEach((m, index) => {
    const accountId = m.accountId || defaults.accountId;
    const folderId = m.folderId || defaults.folderId;
    if (!accountId || !folderId) return;
    const acc = account(accountId);
    if (!acc) return;
    const box = boxOf(acc, folderId, boxes);
    if (!box || norm(m.from?.address ?? '') === box.address) return;
    const key = messageKey(m);
    if (!key) return;
    let group = perBox.get(box.id);
    if (!group) perBox.set(box.id, (group = { box, entries: [] }));
    group.entries.push({ index, key, accountId, folderId });
  });
  if (!perBox.size) return items;
  const out = [...items];
  for (const { box, entries } of perBox.values()) {
    const states = itemStore.lookup(box.id, entries.map((e) => e.key));
    for (const e of entries) out[e.index] = { ...out[e.index]!, team: states.get(e.key) ?? defaultInfo(box.id, e.key) };
    try {
      locationStore.record(
        userId,
        box.id,
        entries.map((e) => ({ key: e.key, ref: { accountId: e.accountId, folderId: e.folderId, messageId: items[e.index]!.id } })),
      );
    } catch (err) {
      ctxRef?.log.debug({ err }, 'Team-Posteingang: Fundorte nicht gespeichert');
    }
  }
  return out;
}

/* ───────────────────────────── Ereignisse & Benachrichtigungen ───────────────────────────── */

function publish(box: Box, event: ServerEvent) {
  for (const u of audience(box)) ctxRef!.bus.publish(u, event);
}

const b64url = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
const openUrl = (boxId: string, key: string) => `/teaminbox?box=${encodeURIComponent(boxId)}&key=${b64url(key)}`;

function notify(userId: string, box: Box, key: string, title: string, body?: string) {
  const ctx = ctxRef!;
  ctx.bus.publish(userId, { type: 'teaminbox.notify', boxId: box.id, key, title, body });
  if (!ctx.registry.modules.some((m) => m.id === 'notifications') || !pushStore.hasSubscriptions(userId)) return;
  void pushStore
    .send(userId, { title, body, url: openUrl(box.id, key), tag: `teaminbox-${box.id}-${b64url(key).slice(0, 40)}` })
    .catch((err) => ctx.log.debug({ err }, 'Team-Posteingang: Web Push fehlgeschlagen'));
}

const nameOf = (id: string | null) => (id ? (users.get(id)?.name ?? 'Unbekannt') : 'Tellr');

/** Zuweisung/Status ändern, Ereignisse verschicken und die neue Zuständige benachrichtigen */
function applyUpdate(
  box: Box,
  key: string,
  patch: { assigneeId?: string | null; status?: TeamStatus },
  byUserId: string | null,
  opts: { auto?: boolean; meta?: TeamMessageMeta } = {},
) {
  const r = itemStore.update(box.id, key, patch, byUserId, opts);
  if (!r.assigned && !r.statusChanged) return r.info;
  const subject = itemStore.get(box.id, key)?.meta.subject;
  const base = { type: 'teaminbox.changed' as const, boxId: box.id, boxAddress: box.address, key, info: r.info, subject, byUserId };
  if (r.assigned) publish(box, { ...base, change: 'assigned' });
  if (r.statusChanged) publish(box, { ...base, change: 'status' });
  // Nur an aktuelle Mitglieder (nach Verschieben in einen anderen Mandanten keine Benachrichtigungen mehr)
  if (r.assigned && r.info.assigneeId && r.info.assigneeId !== byUserId && audience(box).includes(r.info.assigneeId)) {
    notify(r.info.assigneeId, box, key, `${nameOf(byUserId)} hat dir eine Mail zugewiesen`, `${box.name}: ${subject || '(ohne Betreff)'}`);
  }
  return r.info;
}

function assertRoom(boxId: string, key: string) {
  if (itemStore.get(boxId, key)) return;
  const n = (getDb().prepare('SELECT COUNT(*) AS n FROM teaminbox_items WHERE box_id = ?').get(boxId) as { n: number }).n;
  if (n >= MAX_ITEMS_PER_BOX) throw new AppError(413, 'teaminbox_quota', 'Zu viele gespeicherte Einträge in diesem Team-Postfach');
}

/* ───────────────────────────── Schemas ───────────────────────────── */

const keySchema = z.string().min(1).max(MAX_KEY);
const metaSchema = z
  .object({
    subject: z.string().max(500).optional(),
    from: z.string().max(320).optional(),
    fromName: z.string().max(200).optional(),
    date: z.string().max(40).optional(),
  })
  .optional();
const statusSchema = z.enum(TEAM_STATUSES as [TeamStatus, ...TeamStatus[]]);

const boxSchema = z.object({
  name: z.string().trim().min(1).max(100),
  tenantId: z.string().max(100).optional(),
  address: z.string().trim().toLowerCase().max(254).email(),
  /** IMAP-Server des Postfachs: IMAP-Konten zählen nur mit genau diesem Server als „eingebunden“ */
  imapHost: z
    .string()
    .trim()
    .toLowerCase()
    .max(253)
    .regex(/^$|^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/, 'Ungültiger Hostname')
    .transform((v) => v.replace(/\.$/, '') || null)
    .nullable()
    .optional(),
  autoOnReply: z.enum(['none', 'waiting', 'done']).default('none'),
  userIds: z.array(z.string().min(1).max(100)).max(1000).default([]),
  groupIds: z.array(z.string().min(1).max(100)).max(500).default([]),
});

/** Nur vorhandene Benutzer (keine Gäste) und Gruppen aus dem Mandanten des Postfachs übernehmen */
function cleanMembers(b: z.infer<typeof boxSchema>, tenantId: string) {
  const userIds = [...new Set(b.userIds)].filter((id) => {
    const u = users.get(id);
    return !!u && !u.isGuest && u.tenantId === tenantId;
  });
  return { ...b, userIds, groupIds: userGroups.existingIds(b.groupIds, tenantId), tenantId };
}

/**
 * Mandant eines neuen bzw. geänderten Postfachs: Delegierte Verwalter (teaminbox.manage) nur der eigene, Super-Admins
 * wählen (Standard: eigener Mandant)
 */
function boxTenant(req: FastifyRequest, wanted: string | undefined, current?: string): string {
  const scope = tenantScope(req);
  if (scope) {
    if (wanted && wanted !== scope) throw new AppError(403, 'forbidden', 'Team-Postfächer lassen sich nur im eigenen Mandanten verwalten');
    return scope;
  }
  const t = wanted ?? current ?? req.user.tenantId ?? DEFAULT_TENANT_ID;
  if (!tenants.exists(t)) throw new AppError(400, 'bad_request', 'Unbekannter Mandant');
  return t;
}

/* ───────────────────────────── Modul ───────────────────────────── */

export default defineModule({
  id: 'teaminbox',
  name: 'Team-Posteingang',
  description: 'Gemeinsame Postfächer im Team bearbeiten: Zuweisung, Status, interne Kommentare, Kollisionshinweis',
  features: ['teaminbox'],
  migrations,
  permissions: [{ kind: 'manage', label: 'Team-Postfächer verwalten', description: 'Team-Postfächer anlegen und Mitglieder (Benutzer, Gruppen) festlegen' }],

  init(ctx) {
    ctxRef = ctx;
    const log = ctx.log.child({ module: 'teaminbox' });

    ctx.hooks.messageList.push((c, items) => attach(c.userId, items, c));
    ctx.hooks.messageView.push(async (c, msg) => attach(c.userId, [msg], c)[0]!);
    ctx.hooks.newMail.push(({ userId, accountId, folderId, messages }) => {
      // Nur Fundorte merken (Links aus Benachrichtigungen) – blockiert nicht
      try {
        attach(userId, messages, { accountId, folderId });
      } catch (err) {
        log.debug({ err }, 'Team-Posteingang: neue Mails nicht zugeordnet');
      }
    });

    // Antwort aus dem Team-Postfach: Status automatisch setzen (Einstellung je Postfach)
    ctx.hooks.afterSend.push(({ userId, accountId, message }) => {
      const ref = message.reference;
      if (!ref || ref.type === 'forward') return;
      const key = normalizeMessageId(message.inReplyTo);
      if (!key) return;
      let acc: AccountRecord;
      try {
        acc = ctx.accounts.get(userId, accountId);
      } catch {
        return;
      }
      const box = boxOf(acc, ref.folderId, accessibleBoxes(userId));
      if (!box || box.autoOnReply === 'none') return;
      const cur = itemStore.get(box.id, key);
      if (cur?.status === 'done' || cur?.status === box.autoOnReply) return;
      try {
        applyUpdate(box, key, { status: box.autoOnReply }, userId, { auto: true, meta: { subject: message.subject?.replace(/^\s*(re|aw|antw)\s*:\s*/i, '') } });
      } catch (err) {
        log.warn({ err }, 'Team-Posteingang: Status nach Antwort nicht gesetzt');
      }
    });

    // Freigegebene Postfächer der Mitglieder nach dem Start vorab prüfen (sonst fehlt der Teamzustand beim ersten Abruf)
    setTimeout(() => {
      try {
        for (const b of boxStore.all()) for (const u of boxStore.memberIds(b.id)) mailboxClaims(u);
      } catch (err) {
        log.debug({ err }, 'Team-Posteingang: Vorabprüfung der Postfächer fehlgeschlagen');
      }
    }, 15_000).unref();

    const resetAudience = () => audienceCache.clear();
    ctx.bus.internal.on('account.created', resetAudience);
    ctx.bus.internal.on('account.updated', resetAudience);
    ctx.bus.internal.on('mail.folders.moved', (m) => {
      try {
        moveFolderRefs(['teaminbox_locations'], m);
      } catch (err) {
        log.warn({ err }, 'Team-Posteingang: Verweise auf verschobenen Ordner nicht angepasst');
      }
    });
    ctx.bus.internal.on('account.deleted', (acc) => {
      resetAudience();
      for (const k of sharedChecks.keys()) if (k.startsWith(`${acc.id}|`)) sharedChecks.delete(k);
      try {
        locationStore.removeAccount(acc.id);
      } catch (err) {
        log.warn({ err }, 'Team-Posteingang: Fundorte des Kontos nicht entfernt');
      }
    });

    // Abgelaufene Anwesenheit melden
    sweepTimer = setInterval(() => {
      for (const { boxId, key } of presence.sweep()) {
        const box = boxStore.get(boxId);
        if (box) publish(box, { type: 'teaminbox.presence', boxId, key, presence: presence.get(boxId, key) });
      }
    }, 10_000);
    sweepTimer.unref();

    const prune = () => {
      try {
        const n = itemStore.prune(RETENTION_DAYS) + locationStore.prune(LOCATION_DAYS);
        if (n) log.info({ removed: n }, 'Alte Einträge des Team-Posteingangs entfernt');
      } catch (err) {
        log.warn({ err }, 'Team-Posteingang: Aufräumen fehlgeschlagen');
      }
    };
    setTimeout(prune, 90_000).unref();
    pruneTimer = setInterval(prune, 24 * 3600_000);
    pruneTimer.unref();
  },

  shutdown() {
    if (sweepTimer) clearInterval(sweepTimer);
    if (pruneTimer) clearInterval(pruneTimer);
  },

  routes(app, ctx) {
    /* ───────────── Mitglieder ───────────── */

    /** Team-Postfächer, die ich sehen darf (Mitglied + eingebunden), mit möglichen Zuständigen */
    app.get('/mine', async (req): Promise<TeamInbox[]> => {
      const boxes = accessibleBoxes(req.user.id);
      const counts = itemStore.assignedOpenCounts(req.user.id);
      return boxes.map((b) => ({
        id: b.id,
        name: b.name,
        address: b.address,
        autoOnReply: b.autoOnReply,
        members: members(b),
        assignedOpen: counts.get(b.id) ?? 0,
      }));
    });

    /** Zustand, Kommentare, Verlauf und Anwesenheit einer Nachricht */
    app.get<{ Querystring: { boxId?: string; key?: string } }>('/item', async (req): Promise<TeamItemDetail> => {
      const q = parse(z.object({ boxId: z.string().min(1).max(100), key: keySchema }), req.query);
      const box = requireBox(req.user.id, q.boxId);
      const item = itemStore.get(box.id, q.key);
      const { updatedAt, meta: _meta, ...info } = item ?? { ...defaultInfo(box.id, q.key), updatedAt: null, meta: {} };
      return {
        box: { id: box.id, name: box.name, address: box.address },
        info,
        members: members(box),
        comments: item ? commentStore.list(box.id, q.key) : [],
        history: item ? historyStore.list(box.id, q.key) : [],
        presence: presence.get(box.id, q.key),
        updatedAt,
      };
    });

    /** Zuweisen (assigneeId null = Zuweisung aufheben) und/oder Status setzen */
    app.post('/item', async (req) => {
      const body = parse(
        z.object({
          boxId: z.string().min(1).max(100),
          key: keySchema,
          assigneeId: z.string().min(1).max(100).nullable().optional(),
          status: statusSchema.optional(),
          meta: metaSchema,
        }),
        req.body,
      );
      const box = requireBox(req.user.id, body.boxId);
      if (body.assigneeId && !audience(box).includes(body.assigneeId)) {
        throw new BadRequestError('Diese Person ist nicht Mitglied des Team-Postfachs oder hat es nicht eingebunden');
      }
      assertRoom(box.id, body.key);
      return applyUpdate(box, body.key, { assigneeId: body.assigneeId, status: body.status }, req.user.id, { meta: body.meta });
    });

    /** Interner Kommentar (nur fürs Team); @kürzel benachrichtigt die erwähnte Person */
    app.post('/comments', async (req) => {
      const body = parse(
        z.object({ boxId: z.string().min(1).max(100), key: keySchema, text: z.string().trim().min(1).max(MAX_COMMENT), meta: metaSchema }),
        req.body,
      );
      const box = requireBox(req.user.id, body.boxId);
      assertRoom(box.id, body.key);
      if (commentStore.count(box.id, body.key) >= MAX_COMMENTS_PER_ITEM) throw new AppError(413, 'teaminbox_quota', 'Zu viele Kommentare an dieser Mail');
      const { comment, count } = commentStore.add(box.id, body.key, req.user.id, body.text, body.meta);
      publish(box, { type: 'teaminbox.comment', boxId: box.id, key: body.key, comments: count, comment, commentId: comment.id });

      const item = itemStore.get(box.id, body.key);
      const subject = item?.meta.subject || '(ohne Betreff)';
      const author = req.user.name;
      const preview = body.text.length > 140 ? `${body.text.slice(0, 140)}…` : body.text;
      const notified = new Set<string>([req.user.id]);
      for (const u of audience(box)) {
        if (notified.has(u)) continue;
        if (mentionsHandle(body.text, mentionHandle(users.get(u)?.email))) {
          notified.add(u);
          notify(u, box, body.key, `${author} hat dich erwähnt – ${subject}`, preview);
        }
      }
      if (item?.assigneeId && !notified.has(item.assigneeId) && audience(box).includes(item.assigneeId)) {
        notify(item.assigneeId, box, body.key, `Neuer Kommentar von ${author} – ${subject}`, preview);
      }
      return comment;
    });

    /** Eigenen Kommentar löschen */
    app.delete<IdParams>('/comments/:id', async (req) => {
      const c = commentStore.get(req.params.id);
      if (!c) throw new NotFoundError('Kommentar');
      const box = requireBox(req.user.id, c.boxId);
      if (c.userId !== req.user.id) throw new AppError(403, 'forbidden', 'Nur eigene Kommentare lassen sich löschen');
      const count = commentStore.remove(c.id);
      publish(box, { type: 'teaminbox.comment', boxId: box.id, key: c.key, comments: count, comment: null, commentId: c.id });
      return { ok: true };
    });

    /** Anwesenheit melden (Heartbeat): mode null = Nachricht bzw. Editor geschlossen */
    app.post('/presence', async (req) => {
      const body = parse(
        z.object({
          boxId: z.string().min(1).max(100),
          key: keySchema,
          tabId: z.string().min(1).max(64),
          mode: z.enum(['viewing', 'replying']).nullable(),
        }),
        req.body,
      );
      const box = requireBox(req.user.id, body.boxId);
      if (presence.set(box.id, body.key, req.user.id, body.tabId, body.mode)) {
        publish(box, { type: 'teaminbox.presence', boxId: box.id, key: body.key, presence: presence.get(box.id, body.key) });
      }
      return { presence: presence.get(box.id, body.key) };
    });

    /** Übersicht über alle eigenen Team-Postfächer (nur Nachrichten mit Teamzustand) */
    app.get<{ Querystring: { filter?: string; boxId?: string } }>('/overview', async (req): Promise<TeamOverviewItem[]> => {
      const q = parse(
        z.object({ filter: z.enum(['mine', 'unassigned', 'open', 'done', 'all']).default('mine'), boxId: z.string().max(100).optional() }),
        req.query,
      );
      const boxes = accessibleBoxes(req.user.id).filter((b) => !q.boxId || b.id === q.boxId);
      return itemStore.overview(
        boxes.map((b) => b.id),
        q.filter,
        req.user.id,
        300,
      );
    });

    /** Wo liegt die Nachricht in meinem Postfach? (Links aus Benachrichtigungen und der Übersicht) */
    app.get<{ Querystring: { boxId?: string; key?: string } }>('/locate', async (req): Promise<TeamLocation> => {
      const q = parse(z.object({ boxId: z.string().min(1).max(100), key: keySchema }), req.query);
      const box = requireBox(req.user.id, q.boxId);
      const loc = locationStore.get(req.user.id, box.id, q.key);
      if (loc) {
        try {
          const acc = ctx.accounts.get(req.user.id, loc.accountId);
          if (boxOf(acc, loc.folderId, [box])) return { kind: 'message', accountId: acc.id, folderId: loc.folderId, id: loc.messageId };
        } catch {
          /* Konto nicht mehr vorhanden → Posteingang des Postfachs */
        }
      }
      // Rückfall: Posteingang des Team-Postfachs, gefiltert nach dem Betreff
      const search = itemStore.get(box.id, q.key)?.meta.subject?.slice(0, 200) || undefined;
      for (const acc of ctx.accounts.withCapability(req.user.id, 'mail')) {
        const mail = ctx.accounts.providersFor(acc).mail;
        if (!mail) continue;
        try {
          if (norm(acc.email ?? '') === box.address) {
            const folderId = await mail.getSpecialFolderId('inbox');
            if (folderId) return { kind: 'folder', accountId: acc.id, folderId, search };
          }
          const shared = (acc.settings.sharedMailboxes ?? []).map((s) => norm(String(s)));
          if (shared.includes(box.address) && mail.getMailboxFolderId) {
            const folderId = await mail.getMailboxFolderId(box.address, 'inbox');
            if (folderId) return { kind: 'folder', accountId: acc.id, folderId, search };
          }
        } catch (err) {
          req.log.debug({ err, accountId: acc.id }, 'Team-Posteingang: Posteingang nicht ermittelt');
        }
      }
      throw new NotFoundError('Nachricht');
    });

    /* ───────────── Verwaltung ───────────── */

    app.get('/admin/boxes', async (req) => {
      requirePermission(req, 'teaminbox.manage');
      return boxStore.adminList(tenantScope(req));
    });

    /** Auswahl für die Mitglieder: Benutzer und Gruppen eines Mandanten (Super-Admins wählen per ?tenantId) */
    app.get<{ Querystring: { tenantId?: string } }>('/admin/directory', async (req): Promise<TeamInboxDirectory> => {
      requirePermission(req, 'teaminbox.manage');
      const tenantId = boxTenant(req, req.query.tenantId || undefined);
      return {
        users: users
          .list(tenantId)
          .filter((u) => !u.isGuest)
          .map((u) => ({ id: u.id, name: u.name, email: u.email, avatarUrl: u.avatarUrl ?? null }))
          .sort((a, b) => a.name.localeCompare(b.name, 'de')),
        groups: userGroups
          .list()
          .filter((g) => g.tenantId === tenantId)
          .map((g) => ({ id: g.id, name: g.name, memberCount: g.memberIds.length })),
      };
    });

    /** Postfach im Mandanten der Anfrage (sonst 404) */
    const boxInScope = (req: FastifyRequest, id: string) => {
      const box = boxStore.get(id);
      const scope = tenantScope(req);
      if (!box || (scope && box.tenantId !== scope)) throw new NotFoundError('Team-Postfach');
      return box;
    };

    /**
     * Adresse frei? Delegierte Verwalter (Mandant) erfahren nicht, ob es ein Postfach eines anderen Mandanten gibt –
     * für sie nur Adressen des eigenen Mandanten und eine allgemeine Meldung.
     */
    const assertAddressFree = (req: FastifyRequest, address: string, exceptId?: string) => {
      const other = boxStore.byAddress(address);
      const scope = tenantScope(req);
      if (scope) {
        if ((other && other.id !== exceptId) || !addressInScope(req, address)) {
          throw new AppError(409, 'conflict', 'Diese Adresse kann hier nicht verwendet werden');
        }
        return;
      }
      if (other && other.id !== exceptId) throw new AppError(409, 'conflict', 'Für diese Adresse gibt es schon ein Team-Postfach');
    };

    app.post('/admin/boxes', async (req) => {
      requirePermission(req, 'teaminbox.manage');
      const raw = parse(boxSchema, req.body);
      const body = cleanMembers(raw, boxTenant(req, raw.tenantId));
      assertAddressFree(req, body.address);
      const id = boxStore.create(body);
      audienceCache.clear();
      audit.log('teaminbox.box_created', { req, details: { id, address: body.address, users: body.userIds.length, groups: body.groupIds.length } });
      return boxStore.adminList().find((b) => b.id === id);
    });

    app.put<IdParams>('/admin/boxes/:id', async (req) => {
      requirePermission(req, 'teaminbox.manage');
      const prev = boxInScope(req, req.params.id);
      const raw = parse(boxSchema, req.body);
      const body = cleanMembers(raw, boxTenant(req, raw.tenantId, prev.tenantId));
      assertAddressFree(req, body.address, prev.id);
      boxStore.update(prev.id, body);
      audienceCache.clear();
      if (prev.address !== body.address) presence.dropBox(prev.id);
      audit.log('teaminbox.box_updated', {
        req,
        details: { id: prev.id, address: body.address, previousAddress: prev.address !== body.address ? prev.address : undefined, users: body.userIds.length, groups: body.groupIds.length },
      });
      return boxStore.adminList().find((b) => b.id === prev.id);
    });

    app.delete<IdParams>('/admin/boxes/:id', async (req) => {
      requirePermission(req, 'teaminbox.manage');
      const prev = boxInScope(req, req.params.id);
      boxStore.delete(prev.id);
      audienceCache.clear();
      presence.dropBox(prev.id);
      audit.log('teaminbox.box_deleted', { req, details: { id: prev.id, address: prev.address } });
      return { ok: true };
    });
  },
});

