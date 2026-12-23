/** Admin-Bereich: Übersicht, Benutzerverwaltung, Richtlinien, Audit-Log. */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { CHAT_MAIL_DELAY_MAX, CHAT_MAIL_DELAY_MIN, DEFAULT_TENANT_ID, TENANT_ADMIN_PERMISSION, type AdminOverview, type RolesView, type UserAdminScope } from '@tellr/shared';
import { config } from '../config.js';
import { audit } from '../core/audit.js';
import { getDb } from '../core/db.js';
import { AppError, BadRequestError } from '../core/errors.js';
import type { ModuleContext } from '../core/module.js';
import { envAllows, moduleAvailable, moduleSettings, restartable } from '../core/module-settings.js';
import { allModules } from '../modules/index.js';
import { policies } from '../core/policies.js';
import { userGroups } from '../core/groups.js';
import { roles } from '../core/roles.js';
import { apiTokens } from '../core/tokens.js';
import { loginGuard, sessions, users, type UserRow } from '../core/users.js';
import { tenantOf, tenants, tenantsModuleActive } from '../core/tenants.js';
import { systemSettings } from '../core/system-settings.js';
import { testSso } from '../core/sso.js';
import { webhooks } from '../core/webhooks.js';
import { createBackend } from '../modules/ai/backends.js';
import { syncUserBridges } from '../modules/chat/bridges/manager.js';
import { parse } from './util.js';

const startedAt = Date.now();

/** Systemrichtlinien (auch für den Konfigurationsimport) */
export const policiesSchema = z.object({
  allowRegistration: z.boolean().optional(),
  require2fa: z.boolean().optional(),
  sessionDays: z.number().int().min(1).max(365).optional(),
  allowedAccountTypes: z.array(z.string().max(100)).max(200).optional(),
  maxAccountsPerUser: z.number().int().min(0).max(1000).optional(),
  usersCanCreateApiTokens: z.boolean().optional(),
  usersCanInviteGuests: z.boolean().optional(),
  internalTargets: z.array(z.string().trim().min(1).max(255)).max(200).optional(),
  linkOpenMode: z.enum(['ask', 'browser', 'sandbox']).optional(),
  linkOpenModeEnforced: z.boolean().optional(),
  bookingPagesAllowed: z.boolean().optional(),
  chatMailEnabled: z.boolean().optional(),
  chatMailDelayMin: z.number().int().min(CHAT_MAIL_DELAY_MIN).max(CHAT_MAIL_DELAY_MAX).optional(),
  chatMailGuests: z.boolean().optional(),
});

/**
 * Admin-Sonderrechte für diese Anfrage? Administrator UND (Browser-Sitzung oder API-Token mit Scope "admin").
 * Für Stellen, an denen Admins mehr dürfen als andere (fremde Einladungen/Meetings, Stammdaten …) – ein
 * read/write-Token eines Admins soll dort nur die Rechte eines normalen Benutzers haben.
 */
export function isAdminReq(req: FastifyRequest): boolean {
  if (!req.user?.isAdmin) return false;
  return req.auth?.type !== 'token' || req.auth.scopes.includes('admin');
}

/** Super-Admin-Rechte; per API-Token zusätzlich Scope "admin" (auch für Admin-Routen der Module außerhalb von /api/admin) */
export function requireAdmin(req: FastifyRequest) {
  if (!req.user?.isAdmin) throw new AppError(403, 'forbidden', 'Nur für Super-Admins');
  if (req.auth?.type === 'token' && !req.auth.scopes.includes('admin')) {
    throw new AppError(403, 'insufficient_scope', 'Token benötigt den Scope "admin"');
  }
}

/** Berechtigungen aus Rollen je Anfrage nur einmal lesen */
const permissionCache = new WeakMap<FastifyRequest, string[]>();

function rolePermissions(req: FastifyRequest): string[] {
  let p = permissionCache.get(req);
  if (!p) permissionCache.set(req, (p = roles.permissionsFor(req.user.id)));
  return p;
}

/**
 * Darf die Anfrage eine der Berechtigungen ausüben (z. B. "mailcow.manage")? Super-Admins immer, sonst über Rollen.
 * Wie bei requireAdmin gilt per API-Token zusätzlich der Scope "admin" – ein read/write-Token verwaltet nichts.
 */
export function hasPermission(req: FastifyRequest, ...perms: string[]): boolean {
  if (!req.user || req.user.isGuest) return false;
  if (req.auth?.type === 'token' && !req.auth.scopes.includes('admin')) return false;
  if (req.user.isAdmin) return true;
  const mine = rolePermissions(req);
  return perms.some((p) => mine.includes(p));
}

/** Eine der Berechtigungen ist nötig (Super-Admins dürfen immer) */
export function requirePermission(req: FastifyRequest, ...perms: string[]) {
  if (hasPermission(req, ...perms)) return;
  // Berechtigt, aber per Token ohne Scope "admin" → verständlichere Meldung
  const tokenWithoutScope = req.auth?.type === 'token' && !req.auth.scopes.includes('admin');
  if (tokenWithoutScope && req.user && !req.user.isGuest && (req.user.isAdmin || rolePermissions(req).some((p) => perms.includes(p)))) {
    throw new AppError(403, 'insufficient_scope', 'Token benötigt den Scope "admin"');
  }
  throw new AppError(403, 'forbidden', 'Dafür fehlt die Berechtigung');
}

/**
 * Mandant, auf den sich Benutzer-Auswahl und -Verwaltung dieser Anfrage beschränken: null = mandantenübergreifend
 * (Super-Admin mit Admin-Rechten für die Anfrage), sonst der eigene Mandant. Für alle Stellen, an denen delegierte
 * Verwalter (Rollen) Benutzer sehen oder auswählen – Super-Admins bleiben mandantenübergreifend.
 */
export function tenantScope(req: FastifyRequest): string | null {
  return isAdminReq(req) ? null : (tenantOf(req.user.id) ?? DEFAULT_TENANT_ID);
}

/** Benutzer im Mandanten der Anfrage (siehe tenantScope), sonst 404 – die Existenz fremder Benutzer wird nicht verraten */
export function requireUserInScope(req: FastifyRequest, userId: string): UserRow {
  const row = users.row(userId);
  const scope = tenantScope(req);
  if (!row || (scope && row.tenant_id !== scope)) throw new AppError(404, 'not_found', 'Benutzer nicht gefunden');
  return row;
}

/**
 * Mandant, zu dem eine Adresse gehört: Mandant ihrer Domain, Adressen ohne zugeordnete Domain gehören zum
 * Standardmandanten (dort landen auch Benutzer ohne Domain-Zuordnung). Mit nur dem Standardmandanten also immer dieser.
 */
export function tenantForAddress(address: string): string {
  return tenants.forEmail(address) ?? DEFAULT_TENANT_ID;
}

/**
 * Darf die Anfrage diese Adresse sehen/verwalten (Postfächer, Aliase, Domains, Nebenstellen delegierter Verwalter)?
 * Super-Admins immer, sonst nur Adressen des eigenen Mandanten (siehe tenantForAddress).
 */
export function addressInScope(req: FastifyRequest, address: string): boolean {
  const scope = tenantScope(req);
  return !scope || tenantForAddress(address) === scope;
}

/**
 * Adresse für einen neuen Benutzer bzw. ein neues Postfach durch einen delegierten Verwalter des Mandanten tenantId:
 * nie mit der Domain eines anderen Mandanten; hat der eigene Mandant Domains, nur mit diesen (keine Adressen
 * unzugeordneter Domains vorab belegen). Sonst 403.
 */
export function assertTenantAddress(address: string, tenantId: string) {
  const byDomain = tenants.forEmail(address);
  if (byDomain && byDomain !== tenantId) throw new AppError(403, 'forbidden', 'Die Domain dieser Adresse gehört zu einem anderen Mandanten');
  const own = tenants.exists(tenantId) ? tenants.get(tenantId).domains : [];
  if (own.length && byDomain !== tenantId) {
    throw new AppError(403, 'forbidden', `Nur Adressen mit den Domains deines Mandanten (${own.join(', ')})`);
  }
}

/** Routen unter /api/admin, die auch Mandanten-Admins (Berechtigung users.manage) aufrufen dürfen – alle anderen nur Super-Admins */
const TENANT_ADMIN_ROUTES = new Set([
  'GET /api/admin/users',
  'POST /api/admin/users',
  'PATCH /api/admin/users/:id',
  'POST /api/admin/users/:id/password',
  'POST /api/admin/users/:id/reset-2fa',
  'POST /api/admin/users/:id/unlock-login',
  'POST /api/admin/users/:id/logout',
  'GET /api/admin/user-scope',
  'GET /api/admin/audit',
]);

function dirSize(dir: string): number {
  let total = 0;
  try {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      total += e.isDirectory() ? dirSize(p) : fs.statSync(p).size;
    }
  } catch {
    /* fehlt */
  }
  return total;
}

/** Ohne Modul „Mandanten“ lässt sich nur noch der Standardmandant wählen */
function assertTenantChoice(tenantId: string) {
  if (tenantId !== DEFAULT_TENANT_ID && !tenantsModuleActive()) throw new AppError(409, 'module_disabled', 'Das Modul „Mandanten“ ist abgeschaltet');
}

export async function adminRoutes(app: FastifyInstance, ctx: ModuleContext) {
  // Alle Routen unter /api/admin erfordern Admin-Rechte – schon in onRequest (nach dem Anmelde-Hook), also bevor der
  // Body gelesen wird: sonst könnte jeder Angemeldete z. B. den Admin-Import (200 MB) puffern und parsen lassen
  app.addHook('onRequest', async (req) => {
    // Routenmuster statt roher URL (der Router dekodiert /api/%61dmin/… zu /api/admin/…)
    const route = req.routeOptions.url ?? req.url;
    if (!route.startsWith('/api/admin/')) return;
    // Benutzerverwaltung des eigenen Mandanten auch für Mandanten-Admins – die Routen prüfen den Mandanten selbst
    if (req.routeOptions.url && TENANT_ADMIN_ROUTES.has(`${req.method} ${req.routeOptions.url}`)) requirePermission(req, TENANT_ADMIN_PERMISSION);
    else requireAdmin(req);
    // Mandanten-Verwaltung nur mit aktivem Modul „tenants“
    if ((route === '/api/admin/tenants' || route.startsWith('/api/admin/tenants/')) && !tenantsModuleActive()) {
      throw new AppError(404, 'module_disabled', 'Das Modul „Mandanten“ ist abgeschaltet');
    }
  });

  /** Super-Admin (mit Admin-Rechten für diese Anfrage)? Sonst ist es ein Mandanten-Admin (Hook oben) */
  const superReq = (req: FastifyRequest) => isAdminReq(req);

  /**
   * Darf die Anfrage diesen Benutzer verwalten? Super-Admins immer. Mandanten-Admins nur Benutzer des eigenen
   * Mandanten, keine Super-Admins, keine anderen Mandanten-Admins und niemanden mit Berechtigungen, die sie selbst
   * nicht haben – gezählt werden alle zugewiesenen Rollen, auch bei gesperrten Konten und Gästen (sonst ließe sich
   * ein gesperrtes Konto mit höheren Rechten per Passwort setzen + Entsperren übernehmen). Das eigene Konto nur mit
   * allowSelf (Namen ändern) – Passwort, 2FA, Sperren und Sitzungen des eigenen Kontos über die Verwaltung nur Super-Admins.
   */
  const requireManageable = (req: FastifyRequest, targetId: string, opts: { allowSelf?: boolean } = {}): UserRow => {
    const target = requireUserInScope(req, targetId);
    if (superReq(req)) return target;
    if (target.is_admin) throw new AppError(403, 'forbidden', 'Super-Admins kann nur ein Super-Admin verwalten');
    if (target.id === req.user.id) {
      if (opts.allowSelf) return target;
      throw new AppError(403, 'forbidden', 'Das eigene Konto verwaltest du unter Profil bzw. Sicherheit – hier nur ein Super-Admin');
    }
    const theirs = roles.assignedPermissionsFor(target.id);
    if (theirs.includes(TENANT_ADMIN_PERMISSION)) throw new AppError(403, 'forbidden', 'Andere Mandanten-Admins verwaltet nur ein Super-Admin');
    const mine = new Set(rolePermissions(req));
    if (theirs.some((p) => !mine.has(p))) {
      throw new AppError(403, 'forbidden', 'Diese Person hat Berechtigungen, die du selbst nicht hast – das kann nur ein Super-Admin ändern');
    }
    return target;
  };

  /** Rollen, die die Anfrage vergeben darf (Super-Admin: alle) */
  const assignableRoles = (req: FastifyRequest) => roles.assignable(superReq(req) ? null : rolePermissions(req));

  /** Rollen eines Benutzers setzen (nur vergebbare Rollen werden geändert) */
  const applyRoles = (req: FastifyRequest, userId: string, roleIds: string[] | undefined) => {
    if (!roleIds) return undefined;
    const allowed = superReq(req) ? null : new Set(assignableRoles(req).map((r) => r.id));
    const res = roles.setUserRoles(userId, roleIds, allowed);
    return res.added.length || res.removed.length ? res : undefined;
  };

  /** Was die Benutzerverwaltung anzeigen darf (Super-Admin: alles, Mandanten-Admin: eigener Mandant) */
  app.get('/api/admin/user-scope', async (req): Promise<UserAdminScope> => {
    const scope = tenantScope(req);
    return {
      superAdmin: superReq(req),
      tenantId: scope,
      // Ohne Modul „Mandanten“ nur der eigene bzw. der Standardmandant (blendet die Mandanten-Auswahl aus)
      tenants: tenants
        .list()
        .filter((t) => (!scope || t.id === scope) && (tenantsModuleActive() || t.id === (scope ?? DEFAULT_TENANT_ID)))
        .map((t) => ({ id: t.id, name: t.name })),
      assignableRoles: assignableRoles(req).map((r) => ({ id: r.id, name: r.name, description: r.description, permissions: r.permissions })),
    };
  });

  app.get('/api/admin/overview', async (): Promise<AdminOverview> => {
    const all = users.adminList();
    const accounts = getDb().prepare('SELECT type, status FROM accounts').all() as { type: string; status: string }[];
    const byType: Record<string, number> = {};
    for (const a of accounts) byType[a.type] = (byType[a.type] ?? 0) + 1;
    const dbFile = path.join(config.dataDir, 'tellr.db');
    const dbSize = ['', '-wal'].reduce((s, suf) => s + (fs.existsSync(dbFile + suf) ? fs.statSync(dbFile + suf).size : 0), 0);
    return {
      version: config.version,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      nodeVersion: process.version,
      users: {
        total: all.length,
        admins: all.filter((u) => u.isAdmin).length,
        disabled: all.filter((u) => u.disabled).length,
        with2fa: all.filter((u) => u.twoFactorEnabled).length,
      },
      sessionsActive: sessions.activeCount(),
      accounts: { total: accounts.length, byType, withErrors: accounts.filter((a) => a.status !== 'ok').length },
      scheduledPending: (getDb().prepare(`SELECT COUNT(*) AS n FROM scheduled_sends WHERE status = 'pending'`).get() as { n: number }).n,
      apiTokens: apiTokens.count(),
      dbSizeBytes: dbSize,
      uploadsSizeBytes: dirSize(path.join(config.dataDir, 'uploads')),
      modules: ctx.registry.listModules(),
      features: ctx.registry.features(),
      recentAudit: audit.list({ limit: 10 }).items,
    };
  });

  /* ───────────── Benutzer ───────────── */

  app.get('/api/admin/users', async (req) => users.adminList(tenantScope(req)));

  app.post('/api/admin/users', async (req) => {
    const { roleIds, tenantId, ...body } = parse(
      z.object({
        email: z.string().max(254).email(),
        name: z.string().min(1).max(200),
        password: z.string().min(8).max(1024),
        isAdmin: z.boolean().optional(),
        mustChangePassword: z.boolean().optional(),
        isGuest: z.boolean().optional(),
        /** Nur Super-Admins; ohne Angabe automatisch (Domain, sonst Mandant des Anlegenden bzw. Standard) */
        tenantId: z.string().max(100).nullish(),
        roleIds: z.array(z.string().max(100)).max(200).optional(),
      }),
      req.body,
    );
    let targetTenant: string | null = tenantId ?? null;
    if (tenantId) assertTenantChoice(tenantId);
    if (!superReq(req)) {
      // Mandanten-Admin: nur im eigenen Mandanten, keine Super-Admins, keine Adressen einer fremden Mandanten-Domain
      if (body.isAdmin) throw new AppError(403, 'forbidden', 'Nur Super-Admins können Super-Admins anlegen');
      if (tenantId && tenantId !== tenantScope(req)) throw new AppError(403, 'forbidden', 'Benutzer lassen sich nur im eigenen Mandanten anlegen');
      targetTenant = tenantScope(req);
      assertTenantAddress(body.email, targetTenant!);
    }
    const user = await users.create({
      ...body,
      invitedBy: body.isGuest ? req.user.id : null,
      inviterId: req.user.id,
      tenantId: targetTenant,
      // Wie bei mailcow: nur von Super-Admins gesetzte Adressen gelten als bestätigt (automatische SSO-Verknüpfung
      // per E-Mail, core/sso.ts) – ein Mandanten-Admin bereitet so kein Konto mit bekanntem Passwort für Dritte vor
      emailSelfSet: !superReq(req),
    });
    const rolesChanged = applyRoles(req, user.id, roleIds);
    audit.log('admin.user_created', {
      req,
      userId: user.id,
      details: { email: user.email, isAdmin: !!user.isAdmin, isGuest: !!body.isGuest, tenantId: users.row(user.id)?.tenant_id, ...(rolesChanged ? { roles: rolesChanged } : {}) },
    });
    return user;
  });

  const guardLastAdmin = (targetId: string, removingAdmin: boolean) => {
    const target = users.require(targetId);
    if (removingAdmin && target.is_admin && !target.disabled && users.adminCount() <= 1) {
      throw new BadRequestError('Es muss mindestens ein aktiver Administrator bestehen bleiben');
    }
  };

  app.patch<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    const body = parse(
      z.object({
        name: z.string().min(1).max(200).optional(),
        email: z.string().max(254).email().optional(),
        isAdmin: z.boolean().optional(),
        disabled: z.boolean().optional(),
        isGuest: z.boolean().optional(),
      }),
      req.body,
    );
    const extra = parse(
      z.object({
        roleIds: z.array(z.string().max(100)).max(200).optional(),
        tenantId: z.string().max(100).optional(),
        /** Beim Verschieben direkt zugewiesene Dienste, Nebenstellen und Postfächer behalten */
        keepGrants: z.boolean().default(false),
      }),
      req.body,
    );
    requireManageable(req, req.params.id, { allowSelf: true });
    if (extra.tenantId !== undefined) assertTenantChoice(extra.tenantId);
    if (!superReq(req)) {
      // Mandanten-Admin: Name, Sperre und Rollen – E-Mail (SSO-Verknüpfung), Admin-/Gaststatus und Mandant nur Super-Admins
      if (body.email !== undefined || body.isAdmin !== undefined || body.isGuest !== undefined || extra.tenantId !== undefined) {
        throw new AppError(403, 'forbidden', 'E-Mail-Adresse, Admin-/Gaststatus und Mandant kann nur ein Super-Admin ändern');
      }
    }
    if (req.params.id === req.user.id && (body.disabled || body.isAdmin === false || body.isGuest)) {
      throw new BadRequestError('Eigenes Konto kann nicht deaktiviert oder herabgestuft werden');
    }
    if (req.params.id === req.user.id && extra.roleIds && !superReq(req)) throw new BadRequestError('Die eigenen Rollen kann nur ein Super-Admin ändern');
    guardLastAdmin(req.params.id, body.isAdmin === false || body.disabled === true || body.isGuest === true);
    // Von der Administration GEÄNDERTE Adresse gilt als bestätigt (SSO-Verknüpfung per E-Mail wieder möglich).
    // users.update setzt das Flag nur zurück, wenn sich die Adresse tatsächlich ändert (ohne Groß-/Kleinschreibung) –
    // ein Speichern mit unveränderter Adresse bestätigt eine selbst gewählte Adresse nicht.
    const before = users.require(req.params.id);
    const wasDisabled = !!before.disabled;
    const wasGuest = !!before.is_guest;
    const user = users.update(req.params.id, { ...body, emailSelfSet: body.email ? false : undefined });
    let revoked: { tokensRevoked: number; webhooksDeactivated: number } | undefined;
    // Herabstufen zum Gast wirkt wie Sperren für alles, was Gäste nicht dürfen (Mail, Konten, API, Webhooks)
    const demotedToGuest = !wasGuest && !!user.isGuest;
    if ((body.disabled && !wasDisabled) || demotedToGuest) {
      // Sperren bzw. Herabstufen = Zugang entziehen: Sitzungen (users.update), API-Tokens und Webhooks; Verbindungen
      // seiner Konten (IMAP IDLE, Caches) schließen – die Hintergrunddienste überspringen gesperrte Benutzer und Gäste
      // (listAllEnabled). Die Konten selbst bleiben erhalten (Hochstufen zum Benutzer stellt sie wieder her).
      revoked = {
        tokensRevoked: apiTokens.deleteAllForUser(req.params.id),
        webhooksDeactivated: webhooks.deactivateAllForUser(req.params.id),
      };
      for (const acc of ctx.accounts.list(req.params.id)) await ctx.accounts.invalidate(acc.id);
    }
    // Chat-Anbindungen (Mattermost, Talk, Teams): beim Sperren/Herabstufen anhalten, beim Entsperren/Hochstufen wieder starten
    if (body.disabled !== undefined || body.isGuest !== undefined) syncUserBridges(req.params.id);
    const rolesChanged = applyRoles(req, req.params.id, extra.roleIds);
    let moved: { from: string; to: string } | undefined;
    if (extra.tenantId !== undefined && extra.tenantId !== before.tenant_id) {
      moved = tenants.moveUser(req.params.id, extra.tenantId, { keepGrants: extra.keepGrants });
      audit.log('admin.user_moved', { req, userId: req.params.id, details: moved });
    }
    audit.log('admin.user_updated', {
      req,
      userId: req.params.id,
      details: { ...body, ...revoked, ...(demotedToGuest ? { demotedToGuest } : {}), ...(rolesChanged ? { roles: rolesChanged } : {}) },
    });
    return moved || rolesChanged ? users.get(req.params.id)! : user;
  });

  /**
   * Selbst gewählte E-Mail-Adresse (Registrierung, Gast-Beitritt, Profil) ausdrücklich als bestätigt markieren –
   * danach darf eine SSO-Anmeldung mit dieser Adresse das Konto übernehmen. Nur nach Prüfung der Adresse!
   */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/confirm-email', async (req) => {
    const row = users.require(req.params.id);
    if (!row.email_self_set) throw new BadRequestError('Die E-Mail-Adresse gilt bereits als bestätigt');
    users.update(row.id, { confirmEmail: true });
    audit.log('admin.email_confirmed', { req, userId: row.id, details: { email: row.email } });
    return { ok: true };
  });

  /** Anmeldesperre aufheben (Konto, E-Mail-Limit, Geräte und erneute Passwortprüfung) */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/unlock-login', async (req) => {
    const row = requireManageable(req, req.params.id);
    loginGuard.unlockUser(row.id, row.email);
    audit.log('admin.login_unlocked', { req, userId: row.id });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req) => {
    if (req.params.id === req.user.id) throw new BadRequestError('Eigenes Konto kann nicht gelöscht werden');
    guardLastAdmin(req.params.id, true);
    const target = users.require(req.params.id);
    for (const acc of ctx.accounts.list(req.params.id)) await ctx.accounts.delete(req.params.id, acc.id);
    // Erneut prüfen, unmittelbar vor dem Löschen (ohne await dazwischen): Während der Konten-Abbau lief, könnte ein
    // anderer Admin den letzten weiteren Admin gesperrt oder gelöscht haben
    guardLastAdmin(req.params.id, true);
    users.delete(req.params.id);
    // Laufende Chat-Anbindungen des gelöschten Benutzers sofort beenden
    syncUserBridges(req.params.id);
    audit.log('admin.user_deleted', { req, userId: null, details: { email: target.email } });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/password', async (req) => {
    const body = parse(z.object({ password: z.string().min(8).max(1024), mustChange: z.boolean().default(true) }), req.body);
    requireManageable(req, req.params.id);
    await users.setPassword(req.params.id, body.password, { mustChange: body.mustChange });
    // Neues Passwort = Zugang neu vergeben: auch API-Tokens des Benutzers widerrufen
    const tokensRevoked = apiTokens.deleteAllForUser(req.params.id);
    const webhooksDeactivated = webhooks.deactivateAllForUser(req.params.id);
    audit.log('admin.password_reset', { req, userId: req.params.id, details: { tokensRevoked, webhooksDeactivated } });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset-2fa', async (req) => {
    requireManageable(req, req.params.id);
    users.disableTotp(req.params.id);
    audit.log('admin.2fa_reset', { req, userId: req.params.id });
    return { ok: true };
  });

  /**
   * SSO-Verknüpfung lösen: der nächste SSO-Login ordnet wieder über die E-Mail-Adresse zu.
   * Wie beim Zurücksetzen des Passworts wird der Zugang neu vergeben: alle Sitzungen (nicht nur die per SSO
   * entstandenen), API-Tokens und Webhooks des Benutzers werden widerrufen bzw. abgeschaltet – wer über die alte
   * Identität angemeldet war oder sich per Token festgesetzt hat, bleibt sonst drin. Löst die Administration die
   * eigene Verknüpfung, bleibt nur die aktuelle Sitzung bestehen.
   */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/unlink-sso', async (req) => {
    const row = users.require(req.params.id);
    if (!row.sso_subject) throw new BadRequestError('Der Benutzer ist nicht mit SSO verknüpft');
    users.linkSso(row.id, null);
    sessions.revokeAll(row.id, row.id === req.user.id && req.auth.type === 'session' ? req.auth.sessionId : undefined);
    const tokensRevoked = apiTokens.deleteAllForUser(row.id);
    const webhooksDeactivated = webhooks.deactivateAllForUser(row.id);
    audit.log('admin.sso_unlinked', { req, userId: row.id, details: { tokensRevoked, webhooksDeactivated } });
    return { ok: true, tokensRevoked, webhooksDeactivated };
  });

  /**
   * SSO-Verknüpfung eines anderen Kontos übernehmen (nur Super-Admins, wie Lösen): Hat die erste SSO-Anmeldung wegen
   * abweichender E-Mail beim Anbieter ein zweites Konto angelegt, bekommt das eigentliche Konto die Identität – die
   * nächste SSO-Anmeldung landet dort. Die Quelle wird standardmäßig deaktiviert (Daten bleiben, Löschen von Hand);
   * ihre Sitzungen, API-Tokens und Webhooks enden in jedem Fall, das Ziel behält seine.
   */
  app.post<{ Params: { id: string } }>('/api/admin/users/:id/take-sso', async (req) => {
    const body = parse(z.object({ fromUserId: z.string().min(1).max(100), disableSource: z.boolean().default(true) }), req.body);
    const target = users.require(req.params.id);
    const source = users.require(body.fromUserId);
    if (target.id === source.id) throw new BadRequestError('Quell- und Zielkonto sind identisch');
    if (target.is_guest) throw new BadRequestError('Gastkonten lassen sich nicht mit SSO verknüpfen');
    if (target.sso_subject) throw new BadRequestError('Das Zielkonto ist bereits mit SSO verknüpft – vorher lösen');
    if (!source.sso_subject) throw new BadRequestError('Das Quellkonto ist nicht mit SSO verknüpft');
    // Eigenes Konto nicht deaktivieren (sonst sperrt man sich aus)
    const disableSource = body.disableSource && source.id !== req.user.id;
    users.transferSso(source.id, target.id, disableSource);
    sessions.revokeAll(source.id, source.id === req.user.id && req.auth.type === 'session' ? req.auth.sessionId : undefined);
    const tokensRevoked = apiTokens.deleteAllForUser(source.id);
    const webhooksDeactivated = webhooks.deactivateAllForUser(source.id);
    audit.log('admin.sso_transferred', {
      req,
      userId: target.id,
      details: { fromUserId: source.id, fromEmail: source.email, sourceDisabled: disableSource, tokensRevoked, webhooksDeactivated },
    });
    return { ok: true, sourceDisabled: disableSource };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/logout', async (req) => {
    requireManageable(req, req.params.id);
    sessions.revokeAll(req.params.id);
    const tokensRevoked = apiTokens.deleteAllForUser(req.params.id);
    const webhooksDeactivated = webhooks.deactivateAllForUser(req.params.id);
    audit.log('admin.sessions_revoked', { req, userId: req.params.id, details: { tokensRevoked, webhooksDeactivated } });
    return { ok: true };
  });

  app.get<{ Params: { id: string } }>('/api/admin/users/:id/accounts', async (req) => ctx.accounts.list(req.params.id).map((a) => ctx.accounts.toInfo(a)));

  app.get<{ Params: { id: string } }>('/api/admin/users/:id/sessions', async (req) => sessions.list(req.params.id));

  /* ───────────── Gruppen (Sichtbarkeit im Chat) ───────────── */

  const groupSchema = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).nullish(),
    memberIds: z.array(z.string().max(100)).max(2000).optional(),
    /** Mandant der Gruppe (Standard: Standardmandant) – Mitglieder nur aus diesem Mandanten */
    tenantId: z.string().max(100).optional(),
  });

  app.get('/api/admin/groups', async () => userGroups.list());

  app.post('/api/admin/groups', async (req) => {
    const body = parse(groupSchema, req.body);
    if (body.tenantId !== undefined) assertTenantChoice(body.tenantId);
    const group = userGroups.create(body);
    audit.log('admin.group_created', { req, details: { id: group.id, name: group.name, members: group.memberIds.length } });
    return group;
  });

  app.patch<{ Params: { id: string } }>('/api/admin/groups/:id', async (req) => {
    const body = parse(groupSchema.partial(), req.body);
    if (body.tenantId !== undefined) assertTenantChoice(body.tenantId);
    const group = userGroups.update(req.params.id, body);
    audit.log('admin.group_updated', { req, details: { id: group.id, name: group.name, members: group.memberIds.length } });
    return group;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/groups/:id', async (req) => {
    const group = userGroups.get(req.params.id);
    userGroups.delete(req.params.id);
    audit.log('admin.group_deleted', { req, details: { id: group.id, name: group.name } });
    return { ok: true };
  });

  /* ───────────── Mandanten (nur Super-Admins) ───────────── */

  const domainList = z.array(z.string().trim().max(253)).max(50);

  app.get('/api/admin/tenants', async () => tenants.list());

  app.post('/api/admin/tenants', async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(100), domains: domainList.optional() }), req.body);
    const t = tenants.create(body);
    audit.log('admin.tenant_created', { req, details: { id: t.id, name: t.name, domains: t.domains } });
    return t;
  });

  app.patch<{ Params: { id: string } }>('/api/admin/tenants/:id', async (req) => {
    const body = parse(z.object({ name: z.string().trim().min(1).max(100).optional(), domains: domainList.optional() }), req.body);
    const t = tenants.update(req.params.id, body);
    audit.log('admin.tenant_updated', { req, details: { id: t.id, name: t.name, domains: t.domains } });
    return t;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/tenants/:id', async (req) => {
    const t = tenants.get(req.params.id);
    tenants.delete(req.params.id);
    audit.log('admin.tenant_deleted', { req, details: { id: t.id, name: t.name } });
    return { ok: true };
  });

  /** Benutzer einem Mandanten zuordnen (verschieben) */
  app.post<{ Params: { id: string } }>('/api/admin/tenants/:id/users', async (req) => {
    const { userIds, keepGrants } = parse(z.object({ userIds: z.array(z.string().max(100)).min(1).max(5000), keepGrants: z.boolean().default(false) }), req.body);
    const target = tenants.get(req.params.id);
    let moved = 0;
    for (const id of [...new Set(userIds)]) {
      if (!users.row(id)) continue;
      const r = tenants.moveUser(id, target.id, { keepGrants });
      if (r.from !== r.to) {
        moved++;
        audit.log('admin.user_moved', { req, userId: id, details: r });
      }
    }
    return { ok: true, moved };
  });

  /* ───────────── Rollen (Modul-Berechtigungen) ───────────── */

  const permissionList = z.array(z.string().max(120)).max(500);
  const roleSchema = z.object({
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).nullish(),
    permissions: permissionList.optional(),
    userIds: z.array(z.string().max(100)).max(5000).optional(),
    groupIds: z.array(z.string().max(100)).max(1000).optional(),
  });
  const knownPermissions = () => new Set(ctx.registry.permissions().map((p) => p.id));
  const roleAudit = (r: { id: string; name: string; permissions: string[]; userIds: string[]; groupIds: string[] }) => ({
    id: r.id,
    name: r.name,
    permissions: r.permissions,
    users: r.userIds.length,
    groups: r.groupIds.length,
  });

  app.get('/api/admin/roles', async (): Promise<RolesView> => ({ roles: roles.list(), permissions: ctx.registry.permissions() }));

  app.post('/api/admin/roles', async (req) => {
    const role = roles.create(parse(roleSchema, req.body), knownPermissions());
    audit.log('admin.role_created', { req, details: roleAudit(role) });
    return role;
  });

  app.patch<{ Params: { id: string } }>('/api/admin/roles/:id', async (req) => {
    const role = roles.update(req.params.id, parse(roleSchema.partial(), req.body), knownPermissions());
    audit.log('admin.role_updated', { req, details: roleAudit(role) });
    return role;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/roles/:id', async (req) => {
    const role = roles.get(req.params.id);
    roles.delete(req.params.id);
    audit.log('admin.role_deleted', { req, details: { id: role.id, name: role.name } });
    return { ok: true };
  });

  /* ───────────── Richtlinien ───────────── */

  app.get('/api/admin/policies', async () => policies.get());

  app.put('/api/admin/policies', async (req) => {
    const body = parse(policiesSchema, req.body);
    const next = policies.set(body);
    audit.log('admin.policies_updated', { req, details: body });
    return next;
  });

  /** Alle Kontotypen (auch nicht erlaubte) – für den Richtlinien-Editor */
  app.get('/api/admin/account-types', async () => ctx.registry.listAccountTypes());

  /* ───────────── Module ein-/ausschalten (wirkt nach Neustart) ───────────── */

  const modulesView = () => moduleSettings.view(allModules, new Set(ctx.registry.modules.map((m) => m.id)));

  app.get('/api/admin/modules', async () => modulesView());

  app.put<{ Params: { id: string } }>('/api/admin/modules/:id', async (req) => {
    const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
    const mod = allModules.find((m) => m.id === req.params.id);
    if (!mod) throw new AppError(404, 'not_found', 'Unbekanntes Modul');
    if (!envAllows(mod)) {
      throw new AppError(409, 'module_env_locked', 'Dieses Modul ist per Umgebungsvariable (TELLR_MODULES/TELLR_DISABLED_MODULES) festgelegt');
    }
    if (!moduleAvailable(mod)) throw new AppError(409, 'module_unavailable', 'Dieses Modul ist auf diesem Server nicht verfügbar');
    if (mod.id === 'tenants' && !enabled) {
      const n = tenants.usersOutsideDefault();
      if (n) throw new AppError(409, 'tenants_in_use', `Noch ${n} Benutzer in anderen Mandanten – bitte erst alle in den Standardmandanten verschieben`);
    }
    const wasEnabled = !moduleSettings.disabled().includes(mod.id);
    if (wasEnabled !== enabled) {
      moduleSettings.setEnabled(mod.id, enabled);
      audit.log(enabled ? 'admin.module_enabled' : 'admin.module_disabled', { req, details: { module: mod.id, name: mod.name } });
    }
    return modulesView();
  });

  /** Neustart (nur im Container: die Restart-Richtlinie startet Tellr danach wieder) */
  app.post('/api/admin/restart', async (req, reply) => {
    if (!restartable()) {
      throw new AppError(409, 'restart_unavailable', 'Tellr kann hier nicht selbst neu starten – bitte den Dienst bzw. Container neu starten');
    }
    audit.log('admin.restart', { req });
    req.log.warn('Neustart aus dem Admin-Bereich angefordert');
    // Erst antworten, dann sauber herunterfahren
    reply.raw.once('finish', () => {
      setTimeout(() => {
        // Offene Echtzeit-Verbindungen (SSE) halten app.close() auf – spätestens nach 5 s beenden
        setTimeout(() => process.exit(0), 5_000).unref();
        void app
          .close()
          .catch(() => undefined)
          .finally(() => process.exit(0));
      }, 250);
    });
    return { ok: true };
  });

  /* ───────────── Dienste: Microsoft/Google-App, KI-Backend ───────────── */

  app.get('/api/admin/services', async () => systemSettings.view());

  app.put('/api/admin/services', async (req) => {
    const fieldValue = z.union([z.string().max(20_000), z.number(), z.boolean(), z.null()]).optional();
    const fields = z.record(z.string().max(100), fieldValue);
    const body = parse(
      z.object({
        microsoft: fields.optional(),
        google: fields.optional(),
        ai: fields.optional(),
        search: fields.optional(),
        places: fields.optional(),
        sso: fields.optional(),
        transcription: fields.optional(),
        office: fields.optional(),
      }),
      req.body,
    );
    const changed = systemSettings.update(body);
    // Neue Zugangsdaten → zwischengespeicherte Provider neu aufbauen
    if (changed.some((c) => c.startsWith('microsoft.') || c.startsWith('google.'))) {
      for (const acc of ctx.accounts.listAllEnabled({ includeDisabledUsers: true })) {
        if (acc.type === 'microsoft' || acc.type === 'google') await ctx.accounts.invalidate(acc.id);
      }
    }
    if (changed.length) audit.log('admin.services_updated', { req, details: { fields: changed } });
    return systemSettings.view();
  });

  /** SSO-Anbieter testen (Discovery mit den gespeicherten Einstellungen) */
  app.post('/api/admin/services/sso/test', async () => {
    try {
      return { ok: true, ...(await testSso()) };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  });

  /**
   * KI-Verbindung testen – optional mit noch nicht gespeicherten Werten.
   * Der gespeicherte API-Schlüssel geht nur an die gespeicherte Adresse: Wer eine andere URL testet, muss den
   * Schlüssel mitschicken – sonst ließe er sich (z. B. mit einem übernommenen Admin-Token) an einen eigenen Server ausleiten.
   */
  app.post('/api/admin/services/ai/test', async (req) => {
    const body = parse(
      z.object({ backend: z.enum(['ollama', 'openai']).optional(), baseUrl: z.string().max(2000).optional(), apiKey: z.string().max(2000).optional() }),
      req.body ?? {},
    );
    const current = config.ai;
    const baseUrl = (body.baseUrl?.trim() || current.baseUrl).replace(/(?<!\/)\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/.test(baseUrl)) throw new BadRequestError('Bitte eine gültige http(s)-URL angeben');
    const sameUrl = baseUrl === current.baseUrl.replace(/(?<!\/)\/+$/, '');
    if (!body.apiKey && current.apiKey && !sameUrl) {
      throw new BadRequestError('Für eine andere Adresse bitte den API-Schlüssel erneut eingeben – der gespeicherte wird nur an die gespeicherte Adresse gesendet');
    }
    const backend = createBackend({
      backend: body.backend ?? current.backend,
      baseUrl,
      apiKey: body.apiKey || (sameUrl ? current.apiKey : ''),
    });
    try {
      const details = await backend.listModels();
      return { ok: true, models: details.map((m) => m.name), modelDetails: details };
    } catch (err) {
      return { ok: false, models: [], modelDetails: [], error: (err as Error).message };
    }
  });

  /* ───────────── Audit-Log ───────────── */

  // Mandanten-Admins sehen nur Einträge zu Benutzern ihres Mandanten
  app.get<{ Querystring: { limit?: string; offset?: string; userId?: string; action?: string } }>('/api/admin/audit', async (req) =>
    audit.list({
      limit: Math.min(1000, Math.max(1, Math.trunc(Number(req.query.limit ?? 100)) || 100)),
      offset: Math.max(0, Math.trunc(Number(req.query.offset ?? 0)) || 0),
      userId: req.query.userId || undefined,
      action: req.query.action || undefined,
      tenantId: tenantScope(req) ?? undefined,
    }),
  );
}
