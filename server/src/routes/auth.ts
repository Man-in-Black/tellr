import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { AppInfo, LoginResult, TwoFactorSetup, TwoFactorStatus } from '@tellr/shared';
import { config } from '../config.js';
import { audit } from '../core/audit.js';
import { randomId } from '../core/crypto.js';
import { isExternalHost } from '../core/external-host.js';
import { byNet } from '../core/ip.js';
import { AppError, BadRequestError } from '../core/errors.js';
import { MAIL, moduleAllowed } from '../core/module-access.js';
import type { ModuleContext } from '../core/module.js';
import { placesAvailable } from '../core/places.js';
import { policies } from '../core/policies.js';
import { roles } from '../core/roles.js';
import { finishSso, linkSsoToUser, passwordLoginAllowed, pendingIsLink, resolveSsoUser, SSO_COOKIE, SsoError, ssoInfo, ssoLogoutUrl, ssoReady, startSso } from '../core/sso.js';
import { generateRecoveryCodes, generateSecret, otpauthUrl, verifyTotp } from '../core/totp.js';
import { apiTokens } from '../core/tokens.js';
import { webhooks } from '../core/webhooks.js';
import { confirmCurrentPassword, deviceCookie, lockedError, loginGuard, loginMailLimit, reauthCodeGuard, reauthGuard, sessions, toUser, users } from '../core/users.js';
import { parse } from './util.js';

/**
 * Öffentliche Eingaben eng begrenzen: E-Mail höchstens 254 Zeichen (RFC 5321), Passwort höchstens 1024 –
 * sonst landen beliebig lange Werte in Audit-Log, Sperrschlüsseln (auth_failures) und Speicher-Limits.
 */
const EMAIL = z.string().max(254).email();
const PASSWORD = z.string().min(1).max(1024);
const credentials = z.object({ email: EMAIL, password: PASSWORD });
const registration = z.object({ email: EMAIL, name: z.string().min(1).max(200), password: z.string().min(8).max(1024) });

/** Körpergröße öffentlicher Routen (Standard des Servers erlaubt Uploads im zweistelligen MB-Bereich) */
const PUBLIC_BODY_LIMIT = 64 * 1024;
/** Freitexte im Audit-Log kürzen (E-Mail-Adressen höchstens 254 Zeichen) */
const clip = (v: string | undefined, max = 254) => (v === undefined ? undefined : v.slice(0, max));

/**
 * Kurzlebige Tickets zwischen Passwort- und 2FA-Schritt (guardKey: Sperr-Schlüssel des Passwortschritts – Konto oder
 * Gerät; passwordHash: Stand des Passworts, nach einem Wechsel gilt das Ticket nicht mehr)
 */
const loginTickets = new Map<string, { userId: string; created: number; attempts: number; guardKey: string; passwordHash: string | null }>();
/** Noch nicht bestätigte 2FA-Geheimnisse während der Einrichtung */
const pendingSecrets = new Map<string, { secret: string; created: number }>();
/**
 * Obergrenze je Map. pendingSecrets ist je Benutzer (nur angemeldet erreichbar) – dort fliegen die ältesten zuerst.
 * loginTickets entstehen dagegen öffentlich (richtiges Passwort genügt): Je Benutzer höchstens MAX_TICKETS_PER_USER
 * (das älteste desselben Benutzers wird verdrängt); läuft die Map trotzdem insgesamt über, werden NEUE abgelehnt,
 * statt laufende 2FA-Anmeldungen anderer zu verdrängen.
 */
const MAX_PENDING = 10_000;
const MAX_TICKETS_PER_USER = 5;
const TICKET_TTL_MS = 5 * 60_000;
function capMap(m: Map<string, unknown>) {
  while (m.size > MAX_PENDING) m.delete(m.keys().next().value!);
}
function pruneTickets() {
  const now = Date.now();
  for (const [k, v] of loginTickets) if (v.created < now - TICKET_TTL_MS) loginTickets.delete(k);
}
/** Älteste offene Tickets dieses Benutzers verdrängen, bis Platz für ein neues ist (Map hält die Einfügereihenfolge) */
function capUserTickets(userId: string) {
  const own = [...loginTickets].filter(([, v]) => v.userId === userId).map(([k]) => k);
  for (let i = 0; i <= own.length - MAX_TICKETS_PER_USER; i++) loginTickets.delete(own[i]!);
}
setInterval(() => {
  const now = Date.now();
  pruneTickets();
  for (const [k, v] of pendingSecrets) if (v.created < now - 10 * 60_000) pendingSecrets.delete(k);
}, 60_000).unref();

/** Prüft TOTP-Code oder Wiederherstellungscode */
function checkSecondFactor(userId: string, code: string): 'totp' | 'recovery' | null {
  const t = users.totp(userId);
  if (!t.enabled || !t.secret) return null;
  const counter = verifyTotp(t.secret, code, t.lastCounter);
  if (counter !== null) {
    users.setTotpCounter(userId, counter);
    return 'totp';
  }
  if (/[a-z0-9]{5}-?[a-z0-9]{5}/i.test(code.trim()) && users.consumeRecoveryCode(userId, code)) return 'recovery';
  return null;
}

/**
 * Heikle Änderung mit dem zweiten Faktor freigeben (TOTP oder Wiederherstellungscode). Wer in Tellr keine 2FA
 * eingerichtet hat – auch bei Anmeldung per SSO –, kann sie nicht vornehmen.
 */
export function confirmSecondFactor(req: FastifyRequest, code: string, context: string) {
  const id = req.user.id;
  if (!users.totp(id).enabled) {
    throw new AppError(403, 'two_factor_required', 'Dafür ist die Zwei-Faktor-Authentifizierung nötig – bitte zuerst unter Profil → Sicherheit einrichten');
  }
  if (!code.trim()) throw new AppError(400, 'code_required', 'Bitte einen Code aus der Authenticator-App oder einen Wiederherstellungscode angeben');
  reauthCodeGuard.assertNotLocked(id);
  if (!checkSecondFactor(id, code)) {
    reauthCodeGuard.fail(id);
    audit.log('auth.2fa_failed', { req, details: { context } });
    throw new AppError(400, 'invalid_code', 'Code ungültig');
  }
  reauthCodeGuard.reset(id);
}

/** Module, die Gäste nutzen dürfen */
const GUEST_MODULES = new Set(['chat', 'meet', 'notifications']);
/** Verbundene Chat-Dienste und Gast-Links für Anrufe gibt es für Gäste nicht */
const GUEST_HIDDEN_FEATURES = new Set(['chatBridges', 'meetGuests']);

/** Feature-Flags für Gäste: nur die der erlaubten Module, ohne verbundene Chat-Dienste */
function guestFeatures(ctx: ModuleContext, ip: string): Record<string, boolean> {
  const f: Record<string, boolean> = {};
  for (const m of ctx.registry.listModules(ip)) {
    if (!GUEST_MODULES.has(m.id)) continue;
    for (const feat of m.features ?? []) if (!GUEST_HIDDEN_FEATURES.has(feat)) f[feat] = true;
  }
  return f;
}

export async function authRoutes(app: FastifyInstance, ctx: ModuleContext) {
  app.get('/api/app', { config: { public: true, external: true } }, async (req): Promise<AppInfo> => {
    const resolved = sessions.resolve(req) ?? null;
    // Adresse für Externe: ohne angemeldetes Gastkonto (auch bei einer Sitzung interner Konten) nur das Nötigste
    const external = isExternalHost(req.headers);
    if (external && !resolved?.isGuest) {
      return {
        name: config.appName,
        version: '',
        setupRequired: false,
        allowRegistration: false,
        user: null,
        modules: [],
        accountTypes: [],
        features: {},
        vapidPublicKey: null,
        publicUrl: config.publicUrl,
        linkUrl: config.linkUrl,
        external: true,
        policies: { require2fa: false, usersCanCreateApiTokens: false, usersCanInviteGuests: false, linkOpenMode: 'browser', linkOpenModeEnforced: false },
        apiDocsUrl: '',
        sso: null,
      };
    }
    // Berechtigungen aus Rollen (Super-Admins dürfen ohnehin alles, Gäste nichts)
    const user = resolved && { ...resolved, permissions: resolved.isAdmin || resolved.isGuest ? [] : roles.permissionsFor(resolved.id) };
    const p = policies.get();
    return {
      name: config.appName,
      version: config.version,
      setupRequired: users.count() === 0,
      allowRegistration: p.allowRegistration,
      user,
      // Gäste: nur Chat, Anrufe und Benachrichtigungen (Server sperrt alles andere ohnehin)
      modules: user?.isGuest ? ctx.registry.listModules(req.ip).filter((m) => GUEST_MODULES.has(m.id)) : ctx.registry.listModules(req.ip),
      accountTypes: user && !user.isGuest ? ctx.registry.listAccountTypes(user.id, req.ip).filter((t) => policies.accountTypeAllowed(t.type)) : [],
      features: user?.isGuest ? guestFeatures(ctx, req.ip) : { ...ctx.registry.features(req.ip), mail: moduleAllowed(MAIL, req.ip), ...(user && placesAvailable() ? { places: true } : {}) },
      vapidPublicKey: (ctx.kv.get<string>('push', 'vapidPublicKey') ?? config.vapid.publicKey) || null,
      publicUrl: config.publicUrl,
      linkUrl: config.linkUrl,
      ...(external ? { external } : {}),
      policies: {
        require2fa: p.require2fa,
        usersCanCreateApiTokens: p.usersCanCreateApiTokens && !user?.isGuest,
        usersCanInviteGuests: !!user && !user.isGuest && (p.usersCanInviteGuests || user.isAdmin),
        linkOpenMode: p.linkOpenMode,
        linkOpenModeEnforced: p.linkOpenModeEnforced,
        chatMail: { enabled: !!user && p.chatMailEnabled && (!user.isGuest || p.chatMailGuests), delayMin: p.chatMailDelayMin },
      },
      apiDocsUrl: '/api/docs',
      sso: external ? null : ssoInfo(),
    };
  });

  /** Ersteinrichtung: erster Benutzer wird Administrator */
  app.post('/api/auth/setup', { bodyLimit: PUBLIC_BODY_LIMIT, config: { public: true, rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply) => {
    if (users.count() > 0) throw new AppError(409, 'already_setup', 'Tellr ist bereits eingerichtet');
    const body = parse(registration, req.body);
    // firstUser: erneute Prüfung nach dem Hashen, atomar mit dem Einfügen (zwei gleichzeitige Anfragen)
    const user = await users.create({ ...body, isAdmin: true, firstUser: true });
    sessions.create(reply, req, user.id);
    audit.log('auth.setup', { req, actorId: user.id });
    return { user } satisfies LoginResult;
  });

  /** Fehlversuch zählen (Konto bzw. unbekannte E-Mail) und ggf. Sperre protokollieren */
  const countFailure = (req: FastifyRequest, key: string, userId: string | null) => {
    const locked = loginGuard.fail(key);
    if (locked) audit.log('auth.locked', { req, actorId: null, userId, details: { seconds: locked } });
  };

  /**
   * Schritt 1: Passwort. Mit aktiver 2FA folgt Schritt 2 (/api/auth/login/2fa).
   *
   * Schutz vor Raten ohne Aussperren (OWASP „Device Cookies“): Schickt der Browser ein gültiges Geräte-Cookie für
   * genau dieses Konto, zählen Fehlversuche nur auf dieses Gerät (eigene Sperre) – das Limit je E-Mail und die
   * Konto-Sperre greifen dann nicht. Ohne Cookie zählen sie wie bisher auf das Konto bzw. die E-Mail-Adresse.
   */
  app.post('/api/auth/login', { bodyLimit: PUBLIC_BODY_LIMIT, config: { public: true, external: true, rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply): Promise<LoginResult> => {
    const body = parse(credentials, req.body);
    // Adresse für Externe: nur Gastkonten. Interne Konten verhalten sich dort in allem wie unbekannte (Antwort, Dauer,
    // Sperre) – sonst ließe sich ihr Passwort von außen prüfen oder das Konto von außen für die Anmeldung intern sperren.
    const external = isExternalHost(req.headers);
    const found = users.lookupLogin(body.email);
    const known = external && !found?.is_guest ? undefined : found;
    const limitKey = external && !known ? `extern:${body.email}` : body.email;
    const deviceId = known ? deviceCookie.forUser(req, known) : null;
    let key: string;
    if (known && deviceId) {
      key = loginGuard.keyForDevice(known.id, deviceId);
    } else {
      // Limit je E-Mail-Adresse (das Routen-Limit gilt je IP) – erst nach der Geräte-Prüfung, sonst sperrte es auch bekannte Geräte aus
      const wait = loginMailLimit.hit(limitKey);
      if (wait) {
        throw new AppError(429, 'rate_limited', `Zu viele Anmeldeversuche für diese E-Mail-Adresse – bitte in ${Math.max(1, Math.ceil(wait / 60))} Minuten erneut versuchen`);
      }
      // Sperre je Konto (bzw. je unbekannter E-Mail, damit die Sperre nicht verrät, ob es das Konto gibt)
      key = known ? loginGuard.keyForUser(known.id) : loginGuard.keyForEmail(limitKey);
    }
    loginGuard.assertNotLocked(key);
    const verified = await users.verify(body.email, body.password);
    const row = external && !verified?.is_guest ? undefined : verified;
    // Gesperrtes Konto bzw. „nur SSO“ erst nach richtigem Passwort zu melden, verriete das Passwort → gleiche 401
    if (!row || !passwordLoginAllowed(row)) {
      const reason = external && found && !known ? 'external_internal_account' : !row ? (known?.disabled ? 'disabled_or_wrong_password' : 'invalid') : 'sso_only';
      audit.log('auth.login_failed', { req, actorId: null, userId: found?.id ?? null, details: { email: clip(body.email), reason } });
      countFailure(req, key, known?.id ?? null);
      throw new AppError(401, 'invalid_credentials', 'E-Mail oder Passwort falsch');
    }
    if (row.totp_enabled) {
      capUserTickets(row.id);
      if (loginTickets.size >= MAX_PENDING) pruneTickets();
      if (loginTickets.size >= MAX_PENDING) {
        req.log.warn('Anmeldung: zu viele offene 2FA-Anmeldungen – neue werden abgelehnt');
        throw new AppError(503, 'busy', 'Zu viele Anmeldungen gleichzeitig – bitte in einigen Minuten erneut versuchen');
      }
      const ticket = randomId(24);
      loginTickets.set(ticket, { userId: row.id, created: Date.now(), attempts: 0, guardKey: key, passwordHash: row.password_hash });
      return { twoFactorRequired: true, ticket };
    }
    loginGuard.reset(key);
    sessions.create(reply, req, row.id);
    audit.log('auth.login', { req, actorId: row.id });
    return { user: toUser(row) };
  });

  app.post('/api/auth/login/2fa', { bodyLimit: PUBLIC_BODY_LIMIT, config: { public: true, external: true, rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply): Promise<LoginResult> => {
    const body = parse(z.object({ ticket: z.string().max(100), code: z.string().min(6).max(20) }), req.body);
    const t = loginTickets.get(body.ticket);
    if (!t || t.created < Date.now() - TICKET_TTL_MS) {
      loginTickets.delete(body.ticket);
      throw new AppError(401, 'ticket_expired', 'Anmeldung abgelaufen – bitte erneut mit Passwort anmelden');
    }
    // Inzwischen neues Passwort, gesperrt oder nur noch SSO: Der Passwortschritt gilt nicht mehr (Adresse für Externe: nur Gastkonten)
    const row = users.row(t.userId);
    if (!row || row.disabled || row.password_hash !== t.passwordHash || !passwordLoginAllowed(row) || (isExternalHost(req.headers) && !row.is_guest)) {
      loginTickets.delete(body.ticket);
      throw new AppError(401, 'ticket_expired', 'Anmeldung abgelaufen – bitte erneut mit Passwort anmelden');
    }
    // Fehlversuche zählen auf das Konto (bzw. das bekannte Gerät) des Passwortschritts, nicht nur aufs Ticket
    // (sonst je neuem Ticket 5 weitere Versuche)
    const key = t.guardKey;
    const lockedFor = loginGuard.lockedFor(key);
    if (lockedFor) {
      loginTickets.delete(body.ticket);
      throw lockedError(lockedFor);
    }
    const method = checkSecondFactor(t.userId, body.code);
    if (!method) {
      if (++t.attempts >= 5) loginTickets.delete(body.ticket);
      audit.log('auth.2fa_failed', { req, actorId: t.userId });
      countFailure(req, key, t.userId);
      throw new AppError(401, 'invalid_code', 'Code ungültig');
    }
    loginTickets.delete(body.ticket);
    loginGuard.reset(key);
    sessions.create(reply, req, t.userId, { twoFactor: true });
    audit.log('auth.login', { req, actorId: t.userId, details: { twoFactor: method } });
    return { user: users.get(t.userId)! };
  });

  app.post('/api/auth/register', { bodyLimit: PUBLIC_BODY_LIMIT, config: { public: true, rateLimit: { max: 5, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply) => {
    if (!policies.get().allowRegistration || !passwordLoginAllowed(null)) throw new AppError(403, 'registration_disabled', 'Registrierung ist deaktiviert');
    const body = parse(registration, req.body);
    // Selbst gewählte, unbestätigte Adresse → nie automatisch mit einer SSO-Identität verknüpfen
    const user = await users.create({ ...body, emailSelfSet: true });
    sessions.create(reply, req, user.id);
    audit.log('auth.register', { req, actorId: user.id });
    return { user } satisfies LoginResult;
  });

  /** Abmelden; bei SSO-Sitzungen ggf. mit Adresse zum Abmelden beim Anbieter */
  app.post('/api/auth/logout', { bodyLimit: PUBLIC_BODY_LIMIT, config: { public: true, external: true } }, async (req, reply) => {
    const sso = sessions.resolveWithId(req)?.sso ?? false;
    sessions.destroy(req, reply);
    const redirect = sso ? await ssoLogoutUrl() : null;
    return { ok: true, redirect };
  });

  /* ═════════════════════════════ SSO (OIDC) ═════════════════════════════ */

  const ssoFail = (reply: FastifyReply, code: string, link = false) => {
    reply.clearCookie(SSO_COOKIE, { path: '/api/auth/sso' });
    // Verknüpfen aus dem Profil: zurück zu Sicherheit (dort angemeldet), sonst auf die Login-Seite
    return reply.redirect(link ? `/settings/security?sso_link_error=${encodeURIComponent(code)}` : `/?sso_error=${encodeURIComponent(code)}`);
  };
  const setSsoCookie = (reply: FastifyReply, cookie: string) =>
    reply.setCookie(SSO_COOKIE, cookie, {
      path: '/api/auth/sso',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.secureCookies,
      maxAge: 600,
      signed: true,
    });

  /** Leitet zum Anbieter weiter */
  app.get('/api/auth/sso/start', { config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply) => {
    if (!ssoReady()) return ssoFail(reply, 'unavailable');
    try {
      // Zwischenstand (state, nonce, PKCE-Verifier, Ablauf) liegt zustandslos im signierten Cookie (siehe startSso)
      const { url, cookie } = await startSso();
      setSsoCookie(reply, cookie);
      return reply.redirect(url);
    } catch (err) {
      req.log.error({ err }, 'SSO: Anbieter nicht erreichbar');
      return ssoFail(reply, 'unreachable');
    }
  });

  /**
   * Angemeldetes Konto nachträglich mit SSO verknüpfen – auch wenn die E-Mail beim Anbieter anders lautet (sonst
   * legte die erste SSO-Anmeldung ein leeres zweites Konto an). Verlangt das aktuelle Passwort: eine übernommene
   * Sitzung allein darf keine fremde SSO-Identität dauerhaft ans Konto hängen. Liefert die Adresse beim Anbieter;
   * die Rückkehr läuft über /api/auth/sso/callback (Benutzer-ID im signierten Cookie, dort gegen die Sitzung geprüft).
   */
  // Limit wie bei den übrigen Passwortprüfungen in der Sitzung (reauthLimit steht weiter unten)
  app.post('/api/auth/sso/link', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply) => {
    if (!ssoReady()) throw new AppError(409, 'sso_unavailable', 'Die Anmeldung per SSO ist nicht eingerichtet');
    if (req.auth.type !== 'session') throw new AppError(403, 'forbidden', 'Nur in einer angemeldeten Sitzung möglich');
    if (req.user.ssoLinked) throw new BadRequestError('Dein Konto ist bereits mit SSO verknüpft');
    if (req.user.isGuest) throw new AppError(403, 'forbidden', 'Gastkonten lassen sich nicht mit SSO verknüpfen');
    const body = parse(z.object({ password: z.string().max(1024).optional() }), req.body ?? {});
    await confirmCurrentPassword(req, body.password);
    try {
      const { url, cookie } = await startSso({ linkUserId: req.user.id });
      setSsoCookie(reply, cookie);
      audit.log('auth.sso_link_started', { req });
      return { url };
    } catch (err) {
      req.log.error({ err }, 'SSO: Anbieter nicht erreichbar');
      throw new AppError(502, 'sso_unreachable', 'Der Anmeldedienst ist gerade nicht erreichbar');
    }
  });

  /** Rückkehr vom Anbieter */
  app.get('/api/auth/sso/callback', { config: { public: true, rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: byNet } } }, async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const raw = req.cookies[SSO_COOKIE];
    const unsigned = raw ? req.unsignCookie(raw) : undefined;
    const pending = unsigned?.valid ? (unsigned.value ?? undefined) : undefined;
    const link = pendingIsLink(pending);
    if (!ssoReady()) return ssoFail(reply, 'unavailable', link);
    if (q.error) {
      audit.log('auth.sso_failed', { req, actorId: null, details: { reason: clip(q.error, 100), description: clip(q.error_description, 200), link } });
      return ssoFail(reply, q.error === 'access_denied' ? 'denied' : 'failed', link);
    }
    if (!q.code || !q.state) return ssoFail(reply, 'state', link);
    try {
      const identity = await finishSso({ code: q.code, state: q.state, cookie: pending });
      if (identity.linkUserId) {
        // Verknüpfen aus dem Profil: nur in derselben, noch gültigen Sitzung des Benutzers, der es begonnen hat
        const current = sessions.resolveWithId(req);
        if (!current || current.user.id !== identity.linkUserId) throw new SsoError('state', 'Sitzung beendet oder anderer Benutzer angemeldet');
        const row = linkSsoToUser(identity.linkUserId, identity);
        reply.clearCookie(SSO_COOKIE, { path: '/api/auth/sso' });
        audit.log('auth.sso_linked', { req, actorId: row.id, details: { manual: true, email: clip(identity.email, 254), emailVerified: identity.emailVerified } });
        return reply.redirect('/settings/security?sso_link=ok');
      }
      const { row, created, linked, released } = await resolveSsoUser(identity);
      if (released) {
        // Adresse war von einem anderen Konto selbst eingetragen (unbestätigt) – an den bestätigten SSO-Inhaber übergeben
        audit.log('auth.sso_email_released', { req, actorId: null, userId: released.userId, details: { email: released.email, placeholder: released.placeholder } });
      }
      reply.clearCookie(SSO_COOKIE, { path: '/api/auth/sso' });
      sessions.create(reply, req, row.id, { sso: true });
      if (created) audit.log('auth.sso_user_created', { req, actorId: row.id });
      if (linked) audit.log('auth.sso_linked', { req, actorId: row.id, details: { emailVerified: identity.emailVerified } });
      audit.log('auth.login', { req, actorId: row.id, details: { sso: true } });
      return reply.redirect('/');
    } catch (err) {
      const code = err instanceof SsoError ? err.code : 'failed';
      if (!(err instanceof SsoError) || code === 'failed') req.log.warn({ err }, 'SSO-Anmeldung fehlgeschlagen');
      audit.log('auth.sso_failed', { req, actorId: null, details: { reason: code, message: (err as Error).message?.slice(0, 200), link } });
      return ssoFail(reply, code, link);
    }
  });

  app.get('/api/auth/me', async (req) => req.user);

  /** Erneute Prüfungen in der Sitzung: zusätzlich zur Sperre je Konto (reauth:<id>) ein Limit je IP */
  const reauthLimit = { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byNet } };

  app.post('/api/auth/password', { config: reauthLimit }, async (req, reply) => {
    // revokeTokens (Standard: an): API-Tokens widerrufen – wer die Sitzung oder das alte Passwort hatte, könnte sich sonst
    // per Token festgesetzt haben
    const body = parse(z.object({ current: z.string().max(1024), next: z.string().min(8).max(1024), revokeTokens: z.boolean().default(true) }), req.body);
    // checkPassword zählt Fehlversuche und sperrt (reauth:<id>)
    if (!(await users.checkPassword(req.user.id, body.current))) throw new AppError(400, 'invalid_password', 'Aktuelles Passwort ist falsch');
    if (body.current === body.next) throw new BadRequestError('Das neue Passwort muss sich vom alten unterscheiden');
    const before = users.row(req.user.id);
    const device = before ? deviceCookie.forUser(req, before) : null;
    await users.setPassword(req.user.id, body.next, { keepSessionId: req.auth.type === 'session' ? req.auth.sessionId : undefined });
    reauthGuard.reset(req.user.id);
    // Geräte-Cookies gelten nach dem Wechsel nicht mehr (Passwort-Stempel) – dieser Browser bleibt bekanntes Gerät
    // mit derselben Kennung. Mit 2FA kein neues Gerät: Jede neue Kennung hätte eigene Fehlversuche, wer Sitzung und
    // Passwort hat, könnte per Passwortwechsel beliebig weiter Codes raten (die nächste volle Anmeldung stellt es aus).
    if (req.auth.type === 'session' && (device || !users.totp(req.user.id).enabled)) deviceCookie.issue(req, reply, req.user.id, device ?? undefined);
    const tokensRevoked = body.revokeTokens ? apiTokens.deleteAllForUser(req.user.id) : 0;
    // Webhooks wie Tokens behandeln: sonst flössen Ereignisse (neue Mails …) weiter an ein Ziel, das ein Angreifer
    // eingetragen haben könnte. Nur deaktivieren (nicht löschen) – der Benutzer kann sie nach Prüfung wieder einschalten.
    const webhooksDeactivated = body.revokeTokens ? webhooks.deactivateAllForUser(req.user.id) : 0;
    audit.log('auth.password_changed', { req, details: { tokensRevoked, webhooksDeactivated } });
    return { ok: true, tokensRevoked, webhooksDeactivated };
  });

  /* ═════════════════════════════ Zwei-Faktor ═════════════════════════════ */

  app.get('/api/auth/2fa', async (req): Promise<TwoFactorStatus> => {
    const t = users.totp(req.user.id);
    return { enabled: t.enabled, recoveryCodesLeft: t.recovery.length, required: policies.get().require2fa };
  });

  /**
   * Neues Geheimnis + QR-Code erzeugen (noch nicht aktiv). Verlangt das aktuelle Passwort (außer SSO-Sitzung, siehe
   * confirmCurrentPassword) – sonst könnte sich, wer eine Sitzung übernommen hat, per eigener 2FA im Konto festsetzen
   * (und mit /2fa/enable alle anderen Sitzungen, also auch die des Inhabers, beenden).
   */
  app.post('/api/auth/2fa/setup', { config: reauthLimit }, async (req): Promise<TwoFactorSetup> => {
    const body = parse(z.object({ password: z.string().max(1024).optional() }), req.body ?? {});
    if (users.totp(req.user.id).enabled) throw new BadRequestError('2FA ist bereits aktiv – zuerst deaktivieren');
    await confirmCurrentPassword(req, body.password);
    const secret = generateSecret();
    pendingSecrets.delete(req.user.id); // neu einsortieren (Reihenfolge für capMap)
    pendingSecrets.set(req.user.id, { secret, created: Date.now() });
    capMap(pendingSecrets);
    const url = otpauthUrl(secret, req.user.email, config.appName);
    const qrSvg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
    return { secret, otpauthUrl: url, qrSvg };
  });

  /** Einrichtung mit erstem Code bestätigen → Wiederherstellungscodes (einmalig sichtbar) */
  app.post('/api/auth/2fa/enable', { config: reauthLimit }, async (req) => {
    const body = parse(z.object({ code: z.string().max(20), password: z.string().max(1024).optional() }), req.body);
    const pending = pendingSecrets.get(req.user.id);
    if (!pending) throw new BadRequestError('Bitte die Einrichtung neu starten');
    // Auch hier das Passwort (wie bei /2fa/setup) – das Aktivieren ist der Schritt, der andere Sitzungen beendet
    await confirmCurrentPassword(req, body.password);
    const counter = verifyTotp(pending.secret, body.code);
    if (counter === null) throw new AppError(400, 'invalid_code', 'Code ungültig – Uhrzeit des Geräts prüfen');
    const codes = generateRecoveryCodes();
    users.enableTotp(req.user.id, pending.secret, codes);
    users.setTotpCounter(req.user.id, counter);
    pendingSecrets.delete(req.user.id);
    // Alle anderen Sitzungen beenden – wer das Passwort kannte, soll nicht ohne zweiten Faktor angemeldet bleiben
    sessions.revokeAll(req.user.id, req.auth.type === 'session' ? req.auth.sessionId : undefined);
    audit.log('auth.2fa_enabled', { req });
    return { ok: true, recoveryCodes: codes };
  });

  /** Abschalten verlangt Passwort UND einen gültigen Code (TOTP oder Wiederherstellungscode) – eine übernommene Sitzung samt Passwort reicht nicht */
  app.post('/api/auth/2fa/disable', { config: reauthLimit }, async (req) => {
    const body = parse(z.object({ password: z.string().max(1024), code: z.string().max(40).optional() }), req.body);
    if (policies.get().require2fa) throw new AppError(403, 'policy', '2FA ist per Richtlinie vorgeschrieben und kann nicht deaktiviert werden');
    if (!(await users.checkPassword(req.user.id, body.password))) throw new AppError(400, 'invalid_password', 'Passwort ist falsch');
    if (users.totp(req.user.id).enabled) {
      if (!body.code?.trim()) throw new AppError(400, 'code_required', 'Bitte einen Code aus der Authenticator-App oder einen Wiederherstellungscode angeben');
      reauthCodeGuard.assertNotLocked(req.user.id);
      if (!checkSecondFactor(req.user.id, body.code)) {
        reauthCodeGuard.fail(req.user.id);
        audit.log('auth.2fa_failed', { req, details: { context: '2fa_disable' } });
        throw new AppError(400, 'invalid_code', 'Code ungültig');
      }
    }
    users.disableTotp(req.user.id);
    reauthGuard.reset(req.user.id);
    reauthCodeGuard.reset(req.user.id);
    audit.log('auth.2fa_disabled', { req });
    return { ok: true };
  });

  app.post('/api/auth/2fa/recovery-codes', { config: reauthLimit }, async (req) => {
    const body = parse(z.object({ code: z.string().max(40) }), req.body);
    reauthCodeGuard.assertNotLocked(req.user.id);
    if (!checkSecondFactor(req.user.id, body.code)) {
      reauthCodeGuard.fail(req.user.id);
      audit.log('auth.2fa_failed', { req, details: { context: 'recovery_codes' } });
      throw new AppError(400, 'invalid_code', 'Code ungültig');
    }
    reauthCodeGuard.reset(req.user.id);
    const codes = generateRecoveryCodes();
    users.setRecoveryCodes(req.user.id, codes);
    audit.log('auth.2fa_recovery_regenerated', { req });
    return { recoveryCodes: codes };
  });
}
