/**
 * 3CX-Anbindung (V20, Call Control API): Click-to-Call aus Tellr.
 *
 * Der Admin verbindet die Anlage (Adresse, Client-ID und API-Schlüssel einer API-Anwendung aus
 * 3CX → Integrationen → API) und ordnet Tellr-Benutzern ihre Nebenstelle zu – von Hand oder
 * automatisch über die E-Mail-Adresse (braucht zusätzlich „3CX Configuration API Access“).
 * Benutzer wählen nur das bevorzugte Gerät; die Nebenstelle selbst legt der Admin fest, damit
 * niemand von fremden Apparaten aus telefoniert.
 * Eingehende Anrufe an der eigenen Nebenstelle meldet Tellr in Echtzeit (monitor.ts), auf Wunsch
 * mit Namen aus den Kontakten; abschaltbar je Benutzer unter Einstellungen → Telefonie.
 *
 * Vorbelegung per Umgebung: THREECX_URL, THREECX_CLIENT_ID, THREECX_API_KEY
 */
import { delegatedTarget } from '../../core/delegated-target.js';
import { assertDelegatedTarget } from '../../core/safe-fetch.js';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type {
  ThreeCxActiveCall,
  ThreeCxAdminConfig,
  ThreeCxAssignmentList,
  ThreeCxAutoAssignResult,
  ThreeCxCallLog,
  ThreeCxCallResult,
  ThreeCxColleagueList,
  ThreeCxContact,
  ThreeCxMe,
  ThreeCxTestResult,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import { parseSection, sameOriginUrl, tryDecrypt, userTableSection, type ConfigSection } from '../../core/config-transfer.js';
import { kv } from '../../core/db.js';
import { users } from '../../core/users.js';
import { addressInScope, requirePermission, requireUserInScope, tenantScope } from '../../routes/admin.js';
import { tenants } from '../../core/tenants.js';
import { parse } from '../../routes/util.js';
import { normalizeExtension, normalizeNumber, normalizeThreeCxUrl } from './client.js';
import { activeCalls, callLog, colleagues, searchContacts, setMyProfile } from './directory.js';
import { CallMonitor } from './monitor.js';
import { adminConfig, extensions, migrations } from './store.js';
import { timelineSource } from './timeline.js';

type IdParams = { Params: { id: string } };

let monitor: CallMonitor | null = null;

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Profile, die 3CX V20 kennt (Verfügbar, Abwesend, Nicht stören, Mittagspause, Dienstreise) */
const PROFILES = ['Available', 'Away', 'Out of office', 'Custom 1', 'Custom 2'] as const;

/** Anbindung aktiv und Nebenstelle zugeordnet – sonst verständlicher Fehler */
function mine(req: FastifyRequest) {
  if (!adminConfig.ready()) throw new AppError(403, 'threecx_disabled', 'Die 3CX-Anbindung ist nicht aktiv');
  if (req.user.isGuest) throw new AppError(403, 'guest_forbidden', 'Für Gäste nicht verfügbar');
  const row = extensions.get(req.user.id);
  if (!row) throw new AppError(409, 'threecx_no_extension', 'Dir ist noch keine 3CX-Nebenstelle zugeordnet – bitte an den Administrator wenden');
  const cfg = adminConfig.get();
  return { row, client: adminConfig.client(), cacheKey: `${cfg.baseUrl}|${cfg.clientId}` };
}

/** Export/Import: Anlagenzugang (System, Schlüssel nur zusammen mit seiner Adresse) und Nebenstellen (je Benutzer) */
const configSections: ConfigSection[] = [
  {
    id: 'threecx.admin',
    label: '3CX: Anlagenzugang',
    scope: 'system',
    order: 200,
    hasSecrets: true,
    export() {
      const s = kv.get<{ enabled: boolean; baseUrl: string; clientId: string; plusPrefix?: string; secretEnc?: string | null }>('threecx', 'admin');
      if (!s) return undefined;
      const secret = tryDecrypt(s.secretEnc);
      return { data: { enabled: s.enabled, baseUrl: s.baseUrl, clientId: s.clientId, plusPrefix: s.plusPrefix ?? '' }, secrets: secret ? { secret } : undefined };
    },
    import(payload) {
      const v = parseSection(
        z.object({
          enabled: z.boolean(),
          baseUrl: z.string().max(500),
          clientId: z.string().max(200),
          plusPrefix: z.string().regex(/^\d{0,4}$/).catch(''),
        }),
        payload.data,
        '3CX',
      );
      const secret = payload.secrets && typeof (payload.secrets as { secret?: unknown }).secret === 'string' ? (payload.secrets as { secret: string }).secret : undefined;
      const baseUrl = v.baseUrl.trim() ? normalizeThreeCxUrl(v.baseUrl) : '';
      const prev = adminConfig.get();
      // Gespeicherten Schlüssel nie an eine andere Anlage schicken
      if (!secret && prev.secretConfigured && baseUrl && !sameOriginUrl(baseUrl, prev.baseUrl)) {
        throw new BadRequestError('Die Adresse der Anlage weicht ab – sie wird nur zusammen mit dem API-Schlüssel übernommen (Export mit Passphrase)');
      }
      // Systemimport nur durch Super-Admins: geänderte Adresse gilt als von ihnen gesetzt
      adminConfig.set({ enabled: v.enabled, baseUrl, clientId: v.clientId.trim(), plusPrefix: v.plusPrefix, secret });
      delegatedTarget.record('threecx', { isAdmin: true }, baseUrl, prev.baseUrl);
      monitor?.start();
    },
  },
  userTableSection({
    id: 'threecx.extension',
    label: '3CX: Nebenstelle',
    order: 200,
    adminOnly: true,
    table: 'threecx_extensions',
    conflict: ['user_id'],
    columns: ['extension', 'device_id', 'notify_calls'],
    prepare(row) {
      if (typeof row.extension !== 'string' || !/^\d{1,10}$/.test(row.extension)) return 'Ungültige Nebenstelle übersprungen';
      row.notify_calls = row.notify_calls ? 1 : 0;
    },
  }),
];

export default defineModule({
  id: 'threecx',
  name: '3CX',
  permissions: [
    { kind: 'config', description: 'Adresse der Telefonanlage, Client-ID und Geheimnis festlegen, Verbindung testen' },
    { kind: 'manage', label: 'Nebenstellen zuordnen', description: 'Benutzern ihre Nebenstelle zuweisen, auch automatisch' },
  ],
  description: 'Click-to-Call über die 3CX-Telefonanlage',
  migrations,
  configSections,
  /** Feature-Flag nur bei vollständiger Einrichtung durch den Admin */
  get features() {
    try {
      return adminConfig.ready() ? ['threecx'] : [];
    } catch {
      return [];
    }
  },

  init(ctx) {
    // Anrufe im Kontakt-Zeitstrahl (Nummernabgleich mit der eigenen Anrufliste)
    ctx.hooks.timelineSources.push(timelineSource());
    // Tagesabschluss der Zeiterfassung: Gespräche über zwei Minuten als Vorschläge
    ctx.hooks.timeSuggestionSources.push({
      id: 'threecx',
      label: 'Anrufe',
      available: (userId) => adminConfig.ready() && !!extensions.get(userId),
      async suggest(userId, range) {
        const row = extensions.get(userId);
        if (!row) return [];
        const from = Date.parse(range.from);
        const to = Date.parse(range.to);
        const days = Math.ceil((Date.now() - from) / 86_400_000);
        if (days > 90 || from > Date.now()) return [];
        const log = await callLog(adminConfig.client(), row.extension, Math.max(1, days));
        return log.entries
          .filter((c) => c.answered && c.talkSeconds > 120)
          .map((c) => ({ c, at: Date.parse(c.start) }))
          .filter(({ at }) => at >= from && at < to)
          .map(({ c, at }) => {
            const who = c.name || c.number || 'Unbekannt';
            const title = `${c.direction === 'out' ? 'Anruf bei' : 'Anruf von'} ${who}`;
            return {
              id: c.id,
              title,
              description: title,
              begin: new Date(at).toISOString(),
              end: new Date(at + c.talkSeconds * 1000).toISOString(),
              hint: c.name && c.number ? c.number : undefined,
              link: { type: 'call', id: c.id, seriesId: c.number ?? who, label: title },
            };
          });
      },
    });
    monitor = new CallMonitor(ctx);
    // Etwas verzögert, damit der Start nicht auf die Anlage wartet
    setTimeout(() => monitor?.start(), 5_000).unref();
  },

  shutdown() {
    monitor?.stop();
    monitor = null;
  },

  routes(app, ctx) {
    /* ═════════════════════════════ Admin ═════════════════════════════ */

    // Auch für die Nebenstellen-Zuordnung (zeigt, ob die Anbindung steht) – das Geheimnis liefert die Route nie aus
    app.get('/admin/config', async (req): Promise<ThreeCxAdminConfig> => {
      requirePermission(req, 'threecx.config', 'threecx.manage');
      return adminConfig.get();
    });

    app.put('/admin/config', async (req): Promise<ThreeCxAdminConfig> => {
      requirePermission(req, 'threecx.config');
      const b = parse(
        z.object({
          enabled: z.boolean(),
          baseUrl: z.string().max(500).default(''),
          clientId: z.string().max(200).default(''),
          secret: z.string().max(500).optional(),
          plusPrefix: z.string().regex(/^\d{0,4}$/, 'nur Ziffern').default(''),
        }),
        req.body,
      );
      const cfg = {
        enabled: b.enabled,
        baseUrl: b.baseUrl.trim() ? normalizeThreeCxUrl(b.baseUrl) : '',
        clientId: b.clientId.trim(),
        plusPrefix: b.plusPrefix,
        secret: b.secret?.trim() || undefined,
      };
      const prevUrl = adminConfig.get().baseUrl;
      await assertDelegatedTarget(req.user, cfg.baseUrl, prevUrl);
      adminConfig.set(cfg);
      // Erst nach erfolgreichem Speichern (set wirft ohne Schlüssel für eine neue Adresse)
      delegatedTarget.record('threecx', req.user, cfg.baseUrl, prevUrl);
      // Neue Zugangsdaten bzw. an/aus → Anruf-Überwachung neu aufbauen
      monitor?.start();
      audit.log('threecx.config_updated', { req, details: { enabled: cfg.enabled, baseUrl: cfg.baseUrl, clientId: cfg.clientId, secretChanged: !!cfg.secret } });
      return adminConfig.get();
    });

    /** Anmeldung und Call-Control-Zugriff prüfen (mit noch nicht gespeicherten Werten möglich) */
    app.post('/admin/test', async (req): Promise<ThreeCxTestResult> => {
      requirePermission(req, 'threecx.config');
      const b = parse(z.object({ baseUrl: z.string().max(500).optional(), clientId: z.string().max(200).optional(), secret: z.string().max(500).optional() }), req.body ?? {});
      const saved = adminConfig.get().baseUrl;
      const testUrl = b.baseUrl?.trim() ? normalizeThreeCxUrl(b.baseUrl) : saved;
      const delegated = delegatedTarget.restricted('threecx');
      await assertDelegatedTarget(req.user, testUrl, delegated ? undefined : saved);
      const client = adminConfig.client(
        {
          baseUrl: b.baseUrl?.trim() ? normalizeThreeCxUrl(b.baseUrl) : undefined,
          clientId: b.clientId?.trim() || undefined,
          secret: b.secret?.trim() || undefined,
        },
        { restricted: delegatedTarget.testRestricted('threecx', req.user, testUrl, saved) },
      );
      const entities = await client.entities();
      const monitored = entities.map((e) => e.dn).filter(Boolean).sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
      // Konfigurations-API getrennt prüfen (Schnelltest laut 3CX-Doku) – sie ist optional
      let configApi: ThreeCxTestResult['configApi'];
      try {
        const n = (await client.pbxUsers()).length;
        const role = await client.tokenRole();
        const limited = !!role && !/owner/i.test(role);
        configApi = {
          ok: !limited,
          message:
            `Konfigurations-API erreichbar – ${n} Benutzer sichtbar` +
            (role ? `, Rolle laut 3CX: „${role}“` : '') +
            (limited
              ? '. Für die Anrufliste braucht es System-Eigentümer („owners“). Ist die Rolle in 3CX so eingestellt, greift vermutlich eine Konsolenbeschränkung: Die IP-Adresse des Tellr-Servers muss dort freigegeben sein.'
              : ''),
        };
      } catch (err) {
        const up = err instanceof AppError ? (err.details as { status?: number } | undefined) : undefined;
        configApi = {
          ok: false,
          message: `Konfigurations-API nicht nutzbar${up?.status ? ` (HTTP ${up.status})` : ''}: ${errText(err)}`,
        };
      }
      return {
        ok: true,
        monitored,
        configApi,
        message: monitored.length
          ? `Verbunden – ${monitored.length} Nebenstelle${monitored.length === 1 ? '' : 'n'} abrufbar`
          : 'Verbunden – aber keine Nebenstellen abrufbar. In 3CX unter Integrationen → API die zu überwachenden Nebenstellen eintragen.',
      };
    });

    app.get('/admin/assignments', async (req): Promise<ThreeCxAssignmentList> => {
      requirePermission(req, 'threecx.manage');
      const ext = new Map(extensions.all().map((r) => [r.user_id, r.extension]));
      let monitored: string[] | null = null;
      let monitoredError: string | null = null;
      if (adminConfig.ready()) {
        try {
          monitored = (await adminConfig.client().entities()).map((e) => e.dn);
        } catch (err) {
          monitoredError = errText(err);
        }
      }
      return {
        // Delegierte Verwalter sehen nur Benutzer ihres Mandanten
        users: users.list(tenantScope(req)).map((u) => ({ userId: u.id, name: u.name, email: u.email, extension: ext.get(u.id) ?? null })),
        monitored,
        monitoredError,
      };
    });

    app.put<IdParams>('/admin/assignments/:id', async (req) => {
      requirePermission(req, 'threecx.manage');
      const u = users.get(requireUserInScope(req, req.params.id).id);
      if (!u) throw new AppError(404, 'not_found', 'Benutzer nicht gefunden');
      const b = parse(z.object({ extension: z.string().max(20).nullable() }), req.body);
      const extension = b.extension?.trim() ? normalizeExtension(b.extension) : null;
      // Delegierte Rolle: keine Nebenstelle für sich selbst und keine schon vergebene (sonst Anrufliste,
      // Anrufe und Präsenz der Geschäftsführung übernehmen) – das darf nur ein Super-Admin
      // Auch Entfernen/Ändern bestehender Zuordnungen nur Super-Admins – sonst ließe sich eine vergebene Nebenstelle
      // in zwei Schritten (entfernen, neu vergeben) doch übernehmen
      if (!req.user.isAdmin) {
        if (u.id === req.user.id) throw new AppError(403, 'forbidden', 'Die eigene Nebenstelle kann nur ein Super-Admin zuordnen');
        const current = extensions.get(u.id)?.extension ?? null;
        if (current && current !== extension) throw new AppError(403, 'forbidden', 'Bestehende Zuordnungen kann nur ein Super-Admin ändern oder entfernen');
        const holder = extension ? extensions.all().find((r) => r.extension === extension && r.user_id !== u.id) : undefined;
        if (holder) throw new AppError(409, 'extension_taken', 'Diese Nebenstelle ist schon einem anderen Benutzer zugeordnet');
        // Mandanten: nur Nebenstellen, deren E-Mail-Adresse in der Anlage zum eigenen Mandanten gehört. Ohne
        // Konfigurations-API lässt sich das nicht prüfen → bei mehreren Mandanten nur Super-Admins
        if (extension && tenantScope(req) && tenants.multi()) {
          let pbxEmail: string | undefined;
          try {
            pbxEmail = (await adminConfig.client().users()).find((p) => p.number === extension)?.email;
          } catch {
            throw new AppError(403, 'forbidden', 'Nebenstelle lässt sich keinem Mandanten zuordnen (3CX-Konfigurations-API nicht erreichbar) – das kann nur ein Super-Admin');
          }
          if (!pbxEmail || !addressInScope(req, pbxEmail)) {
            throw new AppError(403, 'forbidden', 'Diese Nebenstelle gehört nicht zu deinem Mandanten – das kann nur ein Super-Admin zuordnen');
          }
        }
      }
      extensions.set(u.id, extension);
      audit.log('threecx.extension_assigned', { req, userId: u.id, details: { extension } });
      return { ok: true };
    });

    /** Nebenstellen über die E-Mail-Adresse zuordnen (nur Benutzer ohne Zuordnung, keine Gäste) */
    app.post('/admin/auto-assign', async (req): Promise<ThreeCxAutoAssignResult> => {
      requirePermission(req, 'threecx.manage');
      let pbxUsers: { number: string; email: string }[];
      try {
        pbxUsers = await adminConfig.client().users();
      } catch (err) {
        if (err instanceof AppError && (err.status === 403 || err.code === 'threecx_auth')) {
          throw new AppError(400, 'threecx_no_config_api', 'Die API-Anwendung hat keinen Zugriff auf die Konfigurations-API. In 3CX „3CX Configuration API Access“ aktivieren (Rolle mit Leserechten) – oder die Nebenstellen von Hand eintragen.');
        }
        throw err;
      }
      const byEmail = new Map(pbxUsers.map((p) => [p.email, p.number]));
      const existing = extensions.all();
      const assigned = new Set(existing.map((r) => r.user_id));
      // Bereits vergebene Nebenstellen nicht automatisch ein zweites Mal zuordnen
      const taken = new Set(existing.map((r) => r.extension));
      let count = 0;
      let unmatched = 0;
      for (const u of users.list(tenantScope(req))) {
        if (assigned.has(u.id)) continue;
        // Nur bestätigte Adressen (von der Administration gesetzt oder per SSO bestätigt) aktiver Benutzer –
        // Gäste und selbst eingetragene Adressen (Registrierung, Profil) sind frei wählbar und dürfen keine fremde
        // Nebenstelle übernehmen (gleiche Regel wie mailcow ownMailboxOf)
        const r = users.row(u.id);
        if (!r || r.disabled || r.is_guest || r.email_self_set) {
          unmatched++;
          continue;
        }
        // Delegierte Verwalter: nur Adressen (= Nebenstellen) des eigenen Mandanten
        if (!addressInScope(req, u.email)) {
          unmatched++;
          continue;
        }
        const number = byEmail.get(u.email.trim().toLowerCase());
        if (number && /^\d{1,10}$/.test(number) && !taken.has(number)) {
          extensions.set(u.id, number);
          taken.add(number);
          count++;
        } else unmatched++;
      }
      audit.log('threecx.auto_assigned', { req, details: { assigned: count, unmatched } });
      return { assigned: count, unmatched };
    });

    /* ═════════════════════════════ Eigene Einstellungen ═════════════════════════════ */

    app.get('/me', async (req): Promise<ThreeCxMe> => {
      const enabled = adminConfig.ready();
      const row = extensions.get(req.user.id);
      const me: ThreeCxMe = {
        enabled,
        extension: row?.extension ?? null,
        deviceId: row?.device_id ?? null,
        devices: [],
        devicesError: null,
        notifyCalls: row ? !!row.notify_calls : true,
      };
      if (enabled && row) {
        try {
          me.devices = (await adminConfig.client().devices(row.extension)).map((d) => ({ deviceId: d.device_id, userAgent: d.user_agent || d.device_id }));
        } catch (err) {
          me.devicesError = errText(err);
        }
      }
      return me;
    });

    app.put('/me/device', async (req) => {
      const row = extensions.get(req.user.id);
      if (!row) throw new AppError(409, 'threecx_no_extension', 'Dir ist noch keine Nebenstelle zugeordnet');
      const b = parse(z.object({ deviceId: z.string().max(500).nullable() }), req.body);
      extensions.setDevice(req.user.id, b.deviceId || null);
      return { ok: true };
    });

    /** Bei eingehenden Anrufen benachrichtigen (an/aus) */
    app.put('/me/notify', async (req) => {
      const row = extensions.get(req.user.id);
      if (!row) throw new AppError(409, 'threecx_no_extension', 'Dir ist noch keine Nebenstelle zugeordnet');
      const b = parse(z.object({ notifyCalls: z.boolean() }), req.body);
      extensions.setNotifyCalls(req.user.id, b.notifyCalls);
      return { ok: true };
    });

    /* ═════════════════════════════ Anrufen ═════════════════════════════ */

    app.post('/call', async (req): Promise<ThreeCxCallResult> => {
      const { row, client } = mine(req);
      const b = parse(z.object({ number: z.string().min(1).max(100) }), req.body);
      const destination = normalizeNumber(b.number, adminConfig.get().plusPrefix);
      if (destination === row.extension) throw new BadRequestError('Das ist deine eigene Nebenstelle');

      const devices = await client.devices(row.extension);
      if (!devices.length) {
        throw new AppError(409, 'threecx_no_device', `Für Nebenstelle ${row.extension} ist kein Telefon und keine 3CX-App angemeldet`);
      }
      // Bevorzugtes Gerät, sonst das einzige; bei mehreren ohne Auswahl entscheidet 3CX
      const device = devices.find((d) => d.device_id === row.device_id) ?? (devices.length === 1 ? devices[0] : undefined);
      monitor?.noteOutgoing(row.extension, destination);
      const res = await client.makeCall(row.extension, destination, device?.device_id ?? null);
      ctx.log.info({ userId: req.user.id, extension: row.extension, status: res.status }, '3CX: Anruf gestartet');

      const started = res.status === 200 && !!res.data?.result;
      return {
        status: started ? 'started' : 'accepted',
        destination,
        message: started ? `Anruf an ${destination} wird aufgebaut` : `Anruf an ${destination} an 3CX übergeben`,
      };
    });

    /** Laufende Gespräche der eigenen Nebenstelle */
    app.get('/calls/active', async (req): Promise<ThreeCxActiveCall[]> => {
      const { row, client } = mine(req);
      return activeCalls(client, row.extension);
    });

    app.post<{ Params: { pid: string } }>('/calls/active/:pid/drop', async (req) => {
      const { row, client } = mine(req);
      const pid = Number(req.params.pid);
      if (!Number.isInteger(pid)) throw new BadRequestError('Ungültige Gesprächs-ID');
      // Nur eigene Gespräche beenden
      if (!(await activeCalls(client, row.extension)).some((c) => c.participantId === pid)) throw new AppError(404, 'not_found', 'Gespräch nicht (mehr) vorhanden');
      await client.drop(row.extension, pid);
      return { ok: true };
    });

    /* ═════════════════════════════ Bereich „Telefon“ (Konfigurations-API) ═════════════════════════════ */

    app.get('/calls/log', async (req): Promise<ThreeCxCallLog> => {
      const { row, client } = mine(req);
      const q = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(14) }), req.query);
      return callLog(client, row.extension, q.days);
    });

    app.get('/contacts', async (req): Promise<ThreeCxContact[]> => {
      const { client, cacheKey } = mine(req);
      const q = parse(z.object({ q: z.string().max(200).default('') }), req.query);
      return searchContacts(client, cacheKey, q.q.trim());
    });

    app.get('/colleagues', async (req): Promise<ThreeCxColleagueList> => {
      const { row, client, cacheKey } = mine(req);
      const q = parse(z.object({ refresh: z.string().optional() }), req.query);
      return colleagues(client, cacheKey, row.extension, q.refresh === '1');
    });

    app.put('/me/profile', async (req) => {
      const { row, client, cacheKey } = mine(req);
      const b = parse(z.object({ profile: z.enum(PROFILES) }), req.body);
      await setMyProfile(client, cacheKey, row.extension, b.profile);
      return { ok: true };
    });
  },
});
