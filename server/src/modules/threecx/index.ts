/**
 * 3CX-Anbindung (V20, Call Control API): Click-to-Call aus Tellr.
 *
 * Der Admin verbindet eine oder mehrere Anlagen (Adresse, Client-ID und API-Schlüssel einer API-Anwendung aus
 * 3CX → Integrationen → API), weist sie allen, einzelnen Benutzern oder Gruppen zu und ordnet den Benutzern je Anlage
 * ihre Nebenstelle zu – von Hand oder automatisch über die E-Mail-Adresse (braucht zusätzlich „3CX Configuration API
 * Access“). Benutzer wählen nur das bevorzugte Gerät und – bei mehreren Anlagen – worüber sie anrufen; die Nebenstelle
 * selbst legt der Admin fest, damit niemand von fremden Apparaten aus telefoniert.
 * Eingehende Anrufe an den eigenen Nebenstellen meldet Tellr in Echtzeit (monitor.ts, ein Monitor je Anlage), auf
 * Wunsch mit Namen aus den Kontakten; abschaltbar je Nebenstelle unter Einstellungen → Telefonie.
 *
 * Vorbelegung per Umgebung: THREECX_URL, THREECX_CLIENT_ID, THREECX_API_KEY (legt einmalig eine Anlage „Standard“ an)
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type {
  ServicePrincipals,
  ThreeCxActiveCall,
  ThreeCxAdminConfig,
  ThreeCxAssignmentList,
  ThreeCxAutoAssignResult,
  ThreeCxCallLog,
  ThreeCxCallResult,
  ThreeCxCallerMatch,
  ThreeCxColleagueList,
  ThreeCxContact,
  ThreeCxInstanceAdmin,
  ThreeCxLine,
  ThreeCxMe,
  ThreeCxTestResult,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { delegatedTarget } from '../../core/delegated-target.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { assignmentFields, principals } from '../../core/instance-access.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { assertDelegatedTarget } from '../../core/safe-fetch.js';
import { tenants } from '../../core/tenants.js';
import { users } from '../../core/users.js';
import { addressInScope, requirePermission, requireUserInScope, tenantScope } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { normalizeExtension, normalizeNumber, normalizeThreeCxUrl } from './client.js';
import { lookupCaller } from './caller.js';
import { activeCalls, callLog, colleagues, searchContacts, setMyProfile } from './directory.js';
import { CallMonitor } from './monitor.js';
import { delegatedKey, lines, migrateLegacy, migrations, moduleSwitch, pbx, userLines, type InstanceRow, type UserLine } from './store.js';
import { timelineSource } from './timeline.js';
import { threecxConfigSections } from './transfer.js';

type IdParams = { Params: { id: string } };

/** Ein Monitor je aktiver Anlage */
const monitors = new Map<string, CallMonitor>();
let monitorCtx: ModuleContext | null = null;

/** Anruf-Überwachung neu aufbauen (neue Zugangsdaten, Anlage an/aus, Modul an/aus) */
function restartMonitors() {
  for (const m of monitors.values()) m.stop();
  monitors.clear();
  if (!monitorCtx) return;
  for (const r of pbx.active()) {
    const m = new CallMonitor(monitorCtx, r.id);
    monitors.set(r.id, m);
    m.start();
  }
}

const errText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Profile, die 3CX V20 kennt (Verfügbar, Abwesend, Nicht stören, Mittagspause, Dienstreise) */
const PROFILES = ['Available', 'Away', 'Out of office', 'Custom 1', 'Custom 2'] as const;

/** Anlage der Anfrage: ?instance=… */
function instanceParam(req: FastifyRequest): string | undefined {
  const v = (req.query as Record<string, unknown> | undefined)?.instance;
  return typeof v === 'string' && v && v.length <= 100 ? v : undefined;
}

/** Eigene Nebenstelle für die Anfrage (angegebene Anlage oder die erste) – sonst verständlicher Fehler */
function mine(req: FastifyRequest): UserLine & { client: ReturnType<typeof pbx.client>; cacheKey: string } {
  if (!moduleSwitch.enabled() || !pbx.active().length) throw new AppError(403, 'threecx_disabled', 'Die 3CX-Anbindung ist nicht aktiv');
  if (req.user.isGuest) throw new AppError(403, 'guest_forbidden', 'Für Gäste nicht verfügbar');
  const own = userLines(req.user.id);
  const wanted = instanceParam(req);
  const l = wanted ? own.find((x) => x.inst.id === wanted) : own[0];
  if (!l) {
    throw new AppError(
      409,
      'threecx_no_extension',
      wanted && own.length
        ? 'Auf dieser Telefonanlage ist dir keine Nebenstelle zugeordnet'
        : 'Dir ist noch keine 3CX-Nebenstelle zugeordnet – bitte an den Administrator wenden',
    );
  }
  return { ...l, client: pbx.client(l.inst), cacheKey: pbx.cacheKey(l.inst) };
}

/** Anlage für Verwaltungsrouten: ?instance=… bzw. die erste */
function adminInstance(req: FastifyRequest): InstanceRow | undefined {
  const wanted = instanceParam(req);
  if (wanted) return pbx.get(wanted);
  return pbx.rows()[0];
}

const instanceInput = z.object({
  name: z.string().max(100).default(''),
  baseUrl: z.string().min(1).max(500),
  clientId: z.string().min(1).max(200),
  secret: z.string().max(500).optional(),
  plusPrefix: z.string().regex(/^\d{0,4}$/, 'nur Ziffern').default(''),
  enabled: z.boolean().default(true),
  ...assignmentFields,
});

const adminConfig = (): ThreeCxAdminConfig => ({ enabled: moduleSwitch.enabled(), instances: pbx.rows().map((r) => pbx.info(r)) });

export default defineModule({
  id: 'threecx',
  name: '3CX',
  permissions: [
    { kind: 'config', description: 'Telefonanlagen anlegen (Adresse, Client-ID, Geheimnis), Benutzern/Gruppen zuweisen, Verbindung testen' },
    { kind: 'manage', label: 'Nebenstellen zuordnen', description: 'Benutzern ihre Nebenstelle je Anlage zuweisen, auch automatisch' },
  ],
  description: 'Click-to-Call über 3CX-Telefonanlagen',
  migrations,
  configSections: threecxConfigSections(() => restartMonitors()),
  /** Feature-Flag nur bei mindestens einer vollständig eingerichteten Anlage */
  get features() {
    try {
      return pbx.active().length ? ['threecx'] : [];
    } catch {
      return [];
    }
  },

  init(ctx) {
    migrateLegacy();
    // Anrufe im Kontakt-Zeitstrahl (Nummernabgleich mit den eigenen Anruflisten)
    ctx.hooks.timelineSources.push(timelineSource());
    // Tagesabschluss der Zeiterfassung: Gespräche über zwei Minuten als Vorschläge
    ctx.hooks.timeSuggestionSources.push({
      id: 'threecx',
      label: 'Anrufe',
      available: (userId) => userLines(userId).length > 0,
      async suggest(userId, range) {
        const own = userLines(userId);
        if (!own.length) return [];
        const from = Date.parse(range.from);
        const to = Date.parse(range.to);
        const days = Math.ceil((Date.now() - from) / 86_400_000);
        if (days > 90 || from > Date.now()) return [];
        const multi = own.length > 1;
        const logs = await Promise.all(own.map(async (l) => ({ l, log: await callLog(pbx.client(l.inst), l.line.extension, Math.max(1, days)) })));
        return logs.flatMap(({ l, log }) =>
          log.entries
            .filter((c) => c.answered && c.talkSeconds > 120)
            .map((c) => ({ c, at: Date.parse(c.start) }))
            .filter(({ at }) => at >= from && at < to)
            .map(({ c, at }) => {
              const who = c.name || c.number || 'Unbekannt';
              const title = `${c.direction === 'out' ? 'Anruf bei' : 'Anruf von'} ${who}`;
              const id = multi ? `${l.inst.id}:${c.id}` : c.id;
              return {
                id,
                title,
                description: title,
                begin: new Date(at).toISOString(),
                end: new Date(at + c.talkSeconds * 1000).toISOString(),
                hint: [c.name && c.number ? c.number : null, multi ? l.inst.name : null].filter(Boolean).join(' · ') || undefined,
                link: { type: 'call', id, seriesId: c.number ?? who, label: title },
              };
            }),
        );
      },
    });
    monitorCtx = ctx;
    // Etwas verzögert, damit der Start nicht auf die Anlagen wartet
    setTimeout(() => restartMonitors(), 5_000).unref();
  },

  shutdown() {
    for (const m of monitors.values()) m.stop();
    monitors.clear();
    monitorCtx = null;
  },

  routes(app) {
    /* ═════════════════════════════ Admin: Anlagen ═════════════════════════════ */

    // Auch für die Nebenstellen-Zuordnung (Anlagen auswählen) – Geheimnisse liefert die Route nie aus
    app.get('/admin/config', async (req): Promise<ThreeCxAdminConfig> => {
      requirePermission(req, 'threecx.config', 'threecx.manage');
      return adminConfig();
    });

    /** Modul ein-/ausschalten */
    app.put('/admin/config', async (req): Promise<ThreeCxAdminConfig> => {
      requirePermission(req, 'threecx.config');
      const b = parse(z.object({ enabled: z.boolean() }), req.body);
      moduleSwitch.set(b.enabled);
      restartMonitors();
      audit.log('threecx.config_updated', { req, details: { enabled: b.enabled } });
      return adminConfig();
    });

    app.get('/admin/principals', async (req): Promise<ServicePrincipals> => {
      requirePermission(req, 'threecx.config');
      return principals(tenantScope(req));
    });

    app.post('/admin/instances', async (req): Promise<ThreeCxInstanceAdmin> => {
      requirePermission(req, 'threecx.config');
      const b = parse(instanceInput, req.body);
      const url = normalizeThreeCxUrl(b.baseUrl);
      await assertDelegatedTarget(req.user, url, undefined);
      const r = pbx.create({ ...b, baseUrl: url }, req.user, tenantScope(req));
      restartMonitors();
      audit.log('threecx.instance_created', { req, details: { id: r.id, name: r.name, baseUrl: r.base_url, clientId: r.client_id } });
      return pbx.info(r);
    });

    app.put<IdParams>('/admin/instances/:id', async (req): Promise<ThreeCxInstanceAdmin> => {
      requirePermission(req, 'threecx.config');
      const prev = pbx.get(req.params.id);
      const b = parse(instanceInput, req.body);
      const url = normalizeThreeCxUrl(b.baseUrl);
      await assertDelegatedTarget(req.user, url, prev.base_url);
      const r = pbx.update(prev.id, { ...b, baseUrl: url }, req.user, tenantScope(req));
      restartMonitors();
      audit.log('threecx.instance_updated', {
        req,
        details: { id: r.id, name: r.name, baseUrl: r.base_url, clientId: r.client_id, enabled: !!r.enabled, allUsers: !!r.all_users, secretChanged: !!b.secret?.trim() },
      });
      return pbx.info(r);
    });

    app.delete<IdParams>('/admin/instances/:id', async (req) => {
      requirePermission(req, 'threecx.config');
      const r = pbx.get(req.params.id);
      pbx.remove(r.id);
      restartMonitors();
      audit.log('threecx.instance_deleted', { req, details: { id: r.id, name: r.name, baseUrl: r.base_url } });
      return { ok: true };
    });

    /** Anmeldung und Call-Control-Zugriff prüfen (gespeicherte Anlage oder noch nicht gespeicherte Werte) */
    app.post('/admin/test', async (req): Promise<ThreeCxTestResult> => {
      requirePermission(req, 'threecx.config');
      const b = parse(
        z.object({
          instanceId: z.string().max(100).optional(),
          baseUrl: z.string().max(500).optional(),
          clientId: z.string().max(200).optional(),
          secret: z.string().max(500).optional(),
        }),
        req.body ?? {},
      );
      const inst = b.instanceId ? pbx.get(b.instanceId) : null;
      const saved = inst?.base_url ?? '';
      const testUrl = b.baseUrl?.trim() ? normalizeThreeCxUrl(b.baseUrl) : saved;
      if (!testUrl) throw new BadRequestError('Adresse der Anlage fehlt');
      const key = inst ? delegatedKey(inst.id) : 'threecx:new';
      const delegated = delegatedTarget.restricted(key);
      await assertDelegatedTarget(req.user, testUrl, delegated ? undefined : saved || undefined);
      const client = pbx.client(
        inst,
        { baseUrl: b.baseUrl?.trim() ? testUrl : undefined, clientId: b.clientId?.trim() || undefined, secret: b.secret?.trim() || undefined },
        { restricted: delegatedTarget.testRestricted(key, req.user, testUrl, saved) },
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

    /* ═════════════════════════════ Admin: Nebenstellen ═════════════════════════════ */

    /** Benutzer, die die Anlage nutzen dürfen (bzw. dort noch eine Nebenstelle haben), mit ihrer Nebenstelle */
    app.get('/admin/assignments', async (req): Promise<ThreeCxAssignmentList> => {
      requirePermission(req, 'threecx.manage');
      const inst = adminInstance(req);
      if (!inst) return { instanceId: null, users: [], monitored: null, monitoredError: null };
      const ext = new Map(lines.forInstance(inst.id).map((r) => [r.user_id, r.extension]));
      let monitored: string[] | null = null;
      let monitoredError: string | null = null;
      if (moduleSwitch.enabled() && pbx.ready(inst)) {
        try {
          monitored = (await pbx.client(inst).entities()).map((e) => e.dn);
        } catch (err) {
          monitoredError = errText(err);
        }
      }
      return {
        instanceId: inst.id,
        // Delegierte Verwalter sehen nur Benutzer ihres Mandanten
        users: users
          .list(tenantScope(req))
          .filter((u) => ext.has(u.id) || pbx.canUse(inst, u.id))
          .map((u) => ({ userId: u.id, name: u.name, email: u.email, extension: ext.get(u.id) ?? null })),
        monitored,
        monitoredError,
      };
    });

    app.put<IdParams>('/admin/assignments/:id', async (req) => {
      requirePermission(req, 'threecx.manage');
      const inst = adminInstance(req);
      if (!inst) throw new NotFoundError('3CX-Anlage');
      const u = users.get(requireUserInScope(req, req.params.id).id);
      if (!u) throw new AppError(404, 'not_found', 'Benutzer nicht gefunden');
      const b = parse(z.object({ extension: z.string().max(20).nullable() }), req.body);
      const extension = b.extension?.trim() ? normalizeExtension(b.extension) : null;
      const current = lines.get(inst.id, u.id)?.extension ?? null;
      if (extension && extension !== current && !pbx.canUse(inst, u.id)) {
        throw new AppError(403, 'threecx_not_assigned', 'Die Anlage ist diesem Benutzer nicht zugewiesen – zuerst unter „Telefonanlagen“ zuweisen');
      }
      // Delegierte Rolle: keine Nebenstelle für sich selbst und keine schon vergebene (sonst Anrufliste,
      // Anrufe und Präsenz der Geschäftsführung übernehmen) – das darf nur ein Super-Admin
      // Auch Entfernen/Ändern bestehender Zuordnungen nur Super-Admins – sonst ließe sich eine vergebene Nebenstelle
      // in zwei Schritten (entfernen, neu vergeben) doch übernehmen
      if (!req.user.isAdmin) {
        if (u.id === req.user.id) throw new AppError(403, 'forbidden', 'Die eigene Nebenstelle kann nur ein Super-Admin zuordnen');
        if (current && current !== extension) throw new AppError(403, 'forbidden', 'Bestehende Zuordnungen kann nur ein Super-Admin ändern oder entfernen');
        const holder = extension ? lines.forInstance(inst.id).find((r) => r.extension === extension && r.user_id !== u.id) : undefined;
        if (holder) throw new AppError(409, 'extension_taken', 'Diese Nebenstelle ist schon einem anderen Benutzer zugeordnet');
        // Mandanten: nur Nebenstellen, deren E-Mail-Adresse in der Anlage zum eigenen Mandanten gehört. Ohne
        // Konfigurations-API lässt sich das nicht prüfen → bei mehreren Mandanten nur Super-Admins
        if (extension && tenantScope(req) && tenants.multi()) {
          let pbxEmail: string | undefined;
          try {
            pbxEmail = (await pbx.client(inst).users()).find((p) => p.number === extension)?.email;
          } catch {
            throw new AppError(403, 'forbidden', 'Nebenstelle lässt sich keinem Mandanten zuordnen (3CX-Konfigurations-API nicht erreichbar) – das kann nur ein Super-Admin');
          }
          if (!pbxEmail || !addressInScope(req, pbxEmail)) {
            throw new AppError(403, 'forbidden', 'Diese Nebenstelle gehört nicht zu deinem Mandanten – das kann nur ein Super-Admin zuordnen');
          }
        }
      }
      lines.set(inst.id, u.id, extension);
      audit.log('threecx.extension_assigned', { req, userId: u.id, details: { extension, instance: inst.name } });
      return { ok: true };
    });

    /** Nebenstellen der Anlage über die E-Mail-Adresse zuordnen (nur zugewiesene Benutzer ohne Zuordnung, keine Gäste) */
    app.post('/admin/auto-assign', async (req): Promise<ThreeCxAutoAssignResult> => {
      requirePermission(req, 'threecx.manage');
      const inst = adminInstance(req);
      if (!inst) throw new NotFoundError('3CX-Anlage');
      let pbxUsers: { number: string; email: string }[];
      try {
        pbxUsers = await pbx.client(inst).users();
      } catch (err) {
        if (err instanceof AppError && (err.status === 403 || err.code === 'threecx_auth')) {
          throw new AppError(400, 'threecx_no_config_api', 'Die API-Anwendung hat keinen Zugriff auf die Konfigurations-API. In 3CX „3CX Configuration API Access“ aktivieren (Rolle mit Leserechten) – oder die Nebenstellen von Hand eintragen.');
        }
        throw err;
      }
      const byEmail = new Map(pbxUsers.map((p) => [p.email, p.number]));
      const existing = lines.forInstance(inst.id);
      const assigned = new Set(existing.map((r) => r.user_id));
      // Bereits vergebene Nebenstellen nicht automatisch ein zweites Mal zuordnen
      const taken = new Set(existing.map((r) => r.extension));
      let count = 0;
      let unmatched = 0;
      for (const u of users.list(tenantScope(req))) {
        if (assigned.has(u.id) || !pbx.canUse(inst, u.id)) continue;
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
          lines.set(inst.id, u.id, number);
          taken.add(number);
          count++;
        } else unmatched++;
      }
      audit.log('threecx.auto_assigned', { req, details: { assigned: count, unmatched, instance: inst.name } });
      return { assigned: count, unmatched };
    });

    /* ═════════════════════════════ Eigene Einstellungen ═════════════════════════════ */

    app.get('/me', async (req): Promise<ThreeCxMe> => {
      const enabled = moduleSwitch.enabled() && pbx.active().length > 0;
      const own = enabled && !req.user.isGuest ? userLines(req.user.id) : [];
      const out: ThreeCxLine[] = await Promise.all(
        own.map(async ({ inst, line }) => {
          const l: ThreeCxLine = {
            instanceId: inst.id,
            instanceName: inst.name,
            extension: line.extension,
            deviceId: line.device_id,
            devices: [],
            devicesError: null,
            notifyCalls: !!line.notify_calls,
          };
          try {
            l.devices = (await pbx.client(inst).devices(line.extension)).map((d) => ({ deviceId: d.device_id, userAgent: d.user_agent || d.device_id }));
          } catch (err) {
            l.devicesError = errText(err);
          }
          return l;
        }),
      );
      return { enabled, lines: out, defaultInstanceId: out[0]?.instanceId ?? null };
    });

    app.put('/me/device', async (req) => {
      const { inst } = mine(req);
      const b = parse(z.object({ deviceId: z.string().max(500).nullable() }), req.body);
      lines.setDevice(inst.id, req.user.id, b.deviceId || null);
      return { ok: true };
    });

    /** Bei eingehenden Anrufen benachrichtigen (an/aus, je Nebenstelle) */
    app.put('/me/notify', async (req) => {
      const { inst } = mine(req);
      const b = parse(z.object({ notifyCalls: z.boolean() }), req.body);
      lines.setNotifyCalls(inst.id, req.user.id, b.notifyCalls);
      return { ok: true };
    });

    /* ═════════════════════════════ Anrufen ═════════════════════════════ */

    app.post('/call', async (req): Promise<ThreeCxCallResult> => {
      const { inst, line, client } = mine(req);
      const b = parse(z.object({ number: z.string().min(1).max(100) }), req.body);
      const destination = normalizeNumber(b.number, inst.plus_prefix);
      if (destination === line.extension) throw new BadRequestError('Das ist deine eigene Nebenstelle');

      const devices = await client.devices(line.extension);
      if (!devices.length) {
        throw new AppError(409, 'threecx_no_device', `Für Nebenstelle ${line.extension} ist kein Telefon und keine 3CX-App angemeldet`);
      }
      // Bevorzugtes Gerät, sonst das einzige; bei mehreren ohne Auswahl entscheidet 3CX
      const device = devices.find((d) => d.device_id === line.device_id) ?? (devices.length === 1 ? devices[0] : undefined);
      monitors.get(inst.id)?.noteOutgoing(line.extension, destination);
      const res = await client.makeCall(line.extension, destination, device?.device_id ?? null);
      req.log.info({ userId: req.user.id, extension: line.extension, instance: inst.id, status: res.status }, '3CX: Anruf gestartet');

      const started = res.status === 200 && !!res.data?.result;
      const via = userLines(req.user.id).length > 1 ? ` über ${inst.name}` : '';
      return {
        status: started ? 'started' : 'accepted',
        destination,
        message: started ? `Anruf an ${destination} wird aufgebaut${via}` : `Anruf an ${destination} an 3CX übergeben${via}`,
      };
    });

    /** Laufende Gespräche der eigenen Nebenstelle */
    app.get('/calls/active', async (req): Promise<ThreeCxActiveCall[]> => {
      const { line, client } = mine(req);
      return activeCalls(client, line.extension);
    });

    app.post<{ Params: { pid: string } }>('/calls/active/:pid/drop', async (req) => {
      const { line, client } = mine(req);
      const pid = Number(req.params.pid);
      if (!Number.isInteger(pid)) throw new BadRequestError('Ungültige Gesprächs-ID');
      // Nur eigene Gespräche beenden
      if (!(await activeCalls(client, line.extension)).some((c) => c.participantId === pid)) throw new AppError(404, 'not_found', 'Gespräch nicht (mehr) vorhanden');
      await client.drop(line.extension, pid);
      return { ok: true };
    });

    /* ═════════════════════════════ Bereich „Telefon“ (Konfigurations-API) ═════════════════════════════ */

    app.get('/calls/log', async (req): Promise<ThreeCxCallLog> => {
      const { line, client } = mine(req);
      const q = parse(z.object({ days: z.coerce.number().int().min(1).max(90).default(14), instance: z.string().optional() }), req.query);
      return callLog(client, line.extension, q.days);
    });

    app.get('/contacts', async (req): Promise<ThreeCxContact[]> => {
      const { client, cacheKey } = mine(req);
      const q = parse(z.object({ q: z.string().max(200).default(''), instance: z.string().optional() }), req.query);
      return searchContacts(client, cacheKey, q.q.trim());
    });

    /** Kontakte zu einer Rufnummer (alle, auf die man Zugriff hat) – für Gespräche ohne Meldung, z. B. ausgehende */
    app.get('/caller', async (req): Promise<ThreeCxCallerMatch[]> => {
      const { client, cacheKey } = mine(req);
      const q = parse(z.object({ number: z.string().trim().min(1).max(50), instance: z.string().optional() }), req.query);
      if (!monitorCtx) return [];
      return lookupCaller(monitorCtx, req.user.id, q.number, client, cacheKey);
    });

    app.get('/colleagues', async (req): Promise<ThreeCxColleagueList> => {
      const { line, client, cacheKey } = mine(req);
      const q = parse(z.object({ refresh: z.string().optional(), instance: z.string().optional() }), req.query);
      return colleagues(client, cacheKey, line.extension, q.refresh === '1');
    });

    app.put('/me/profile', async (req) => {
      const { line, client, cacheKey } = mine(req);
      const b = parse(z.object({ profile: z.enum(PROFILES) }), req.body);
      await setMyProfile(client, cacheKey, line.extension, b.profile);
      return { ok: true };
    });
  },
});

