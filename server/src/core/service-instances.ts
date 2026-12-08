/**
 * Mehrere Instanzen eines angebundenen Dienstes (Paperless-ngx, Mail-Archiver, BookStack) mit Zuweisung an Benutzer
 * und Gruppen. Gemeinsam für alle drei Module: Tabellen (core-009), Sichtbarkeit, persönliche Zugangsdaten je Instanz,
 * Admin-/Benutzer-Routen, Konfigurations-Export und die einmalige Übernahme des Bestands (eine Admin-Adresse +
 * Tabelle <modul>_credentials).
 *
 * Sicherheitsregeln wie bisher:
 *  - Zugangsdaten gehen nur an die Origin, unter der sie eingegeben wurden (token_url). Ändert die Administration
 *    die Adresse einer Instanz, muss jeder Benutzer seinen Token neu eingeben.
 *  - Eigene Instanzen eines Benutzers und von delegierten Rollen (`<modul>.config`) gesetzte Adressen laufen über
 *    safeFetch (keine internen Ziele, auch nicht nach DNS-Wechsel); Super-Admins dürfen interne Adressen eintragen.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  SERVICE_MAX_INSTANCES,
  SERVICE_MAX_PERSONAL_INSTANCES,
  type InstanceService,
  type ServiceAdminConfig,
  type ServiceInstanceAdmin,
  type ServicePrincipals,
  type ServiceTestResult,
  type ServiceUserConfig,
  type ServiceUserInstance,
} from '@tellr/shared';
import { requirePermission, tenantScope } from '../routes/admin.js';
import { parse } from '../routes/util.js';
import { audit } from './audit.js';
import { type ConfigSection, parseSection, tryDecrypt } from './config-transfer.js';
import { decrypt, encrypt, uuid } from './crypto.js';
import { getDb, kv } from './db.js';
import { delegatedTarget } from './delegated-target.js';
import { AppError, BadRequestError, NotFoundError } from './errors.js';
import { sameOrigin } from './http.js';
import { assertDelegatedTarget, safeFetch, sameTarget } from './safe-fetch.js';

interface InstanceRow {
  id: string;
  service: string;
  name: string;
  base_url: string;
  enabled: number;
  all_users: number;
  owner_user_id: string | null;
  created_at: string;
}

interface CredRow {
  instance_id: string;
  user_id: string;
  token_id: string | null;
  secret_enc: string;
  token_url: string;
}

export interface ServiceSpec<C> {
  service: InstanceService;
  /** Anzeigename, z. B. „Paperless“ */
  label: string;
  /** Präfix der Fehlercodes (bisherige Codes bleiben gleich: paperless_…, archiver_…, bookstack_…) */
  errorPrefix: string;
  /** Bezeichnung des Geheimnisses, z. B. „API-Token“ */
  secretLabel: string;
  /** Wo Benutzer ihre Zugangsdaten eintragen, z. B. „Einstellungen → Paperless“ */
  settingsPath: string;
  /** Umgebungsvariable der früheren Standardadresse (nur für die Übernahme des Bestands) */
  envUrl: string;
  /** BookStack: Token-ID + Secret */
  needsTokenId?: boolean;
  normalizeUrl(v: string): string;
  /** Kürzel des Geheimnisses zur Wiedererkennung */
  hint?(secret: string): string;
  makeClient(url: string, secret: string, tokenId: string | null, restricted: boolean): C;
  /** Zugangsdaten prüfen (wirft bei Fehlern) */
  verify(client: C): Promise<unknown>;
  /** Verbindungstest ohne Zugangsdaten: Antwort auswerten (Meldung bei Erfolg, sonst AppError werfen) */
  probe(url: string, doFetch: typeof fetch): Promise<string>;
  /** Bisherige Tabelle mit den Zugangsdaten (Übernahme des Bestands) */
  legacy: { table: string; secretCol: string; tokenIdCol?: string };
  /** Reihenfolge der Abschnitte im Konfigurations-Export */
  configOrder: number;
}

export interface ResolvedInstance {
  id: string;
  name: string;
  baseUrl: string;
  personal: boolean;
}

const db = () => getDb();
const delegatedKey = (service: string, id: string) => `${service}:${id}`;

const instanceInput = z.object({
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(100),
  baseUrl: z.string().max(500),
  enabled: z.boolean().default(true),
  allUsers: z.boolean().default(false),
  userIds: z.array(z.string().max(100)).max(10_000).default([]),
  groupIds: z.array(z.string().max(100)).max(1000).default([]),
});

const credentialInput = z.object({ secret: z.string().max(1000).optional(), tokenId: z.string().max(200).optional() });

type IdParams = { Params: { id: string } };

export function serviceInstances<C>(spec: ServiceSpec<C>) {
  const S = spec.service;
  const KV = S;
  const err = {
    disabled: () => new AppError(403, `${spec.errorPrefix}_disabled`, `Die ${spec.label}-Anbindung ist vom Administrator deaktiviert`),
    notConfigured: (msg: string) => new AppError(409, `${spec.errorPrefix}_not_configured`, msg),
  };

  /* ───────────────────────────── Lesen ───────────────────────────── */

  const row = (id: string) => db().prepare('SELECT * FROM service_instances WHERE id = ? AND service = ?').get(id, S) as InstanceRow | undefined;
  const cred = (instanceId: string, userId: string) =>
    db().prepare('SELECT * FROM service_credentials WHERE instance_id = ? AND user_id = ?').get(instanceId, userId) as CredRow | undefined;
  const usable = (c: CredRow | undefined, inst: InstanceRow) => !!c && sameOrigin(c.token_url, inst.base_url);
  const restricted = (inst: InstanceRow) => !!inst.owner_user_id || delegatedTarget.restricted(delegatedKey(S, inst.id));

  /** Instanzen, die der Benutzer nutzen darf: eigene + eingeschaltete, ihm (direkt, über Gruppe oder alle) zugewiesene */
  function visibleRows(userId: string): InstanceRow[] {
    return db()
      .prepare(
        `SELECT i.* FROM service_instances i WHERE i.service = ? AND i.enabled = 1 AND (
           i.owner_user_id = ?
           OR (i.owner_user_id IS NULL AND (
             (i.all_users = 1 AND EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.is_guest = 0))
             OR EXISTS (SELECT 1 FROM service_instance_users su WHERE su.instance_id = i.id AND su.user_id = ?)
             OR EXISTS (SELECT 1 FROM service_instance_groups sg JOIN user_group_members m ON m.group_id = sg.group_id
                        WHERE sg.instance_id = i.id AND m.user_id = ?)
           ))
         ) ORDER BY (i.owner_user_id IS NOT NULL), i.name COLLATE NOCASE, i.created_at`,
      )
      .all(S, userId, userId, userId, userId) as InstanceRow[];
  }

  function enabled(): boolean {
    const stored = kv.get<{ enabled?: boolean }>(KV, 'admin');
    return stored?.enabled ?? !!process.env[spec.envUrl];
  }

  function setEnabled(on: boolean) {
    const stored = kv.get<Record<string, unknown>>(KV, 'admin') ?? {};
    kv.set(KV, 'admin', { ...stored, enabled: on });
  }

  function adminInfo(r: InstanceRow): ServiceInstanceAdmin {
    const users = db().prepare('SELECT user_id FROM service_instance_users WHERE instance_id = ?').all(r.id) as { user_id: string }[];
    const groups = db().prepare('SELECT group_id FROM service_instance_groups WHERE instance_id = ?').all(r.id) as { group_id: string }[];
    const { n } = db().prepare('SELECT COUNT(*) AS n FROM service_credentials WHERE instance_id = ?').get(r.id) as { n: number };
    return {
      id: r.id,
      name: r.name,
      baseUrl: r.base_url,
      enabled: !!r.enabled,
      allUsers: !!r.all_users,
      userIds: users.map((u) => u.user_id),
      groupIds: groups.map((g) => g.group_id),
      credentialCount: n,
      createdAt: r.created_at,
    };
  }

  const adminRows = () =>
    db().prepare('SELECT * FROM service_instances WHERE service = ? AND owner_user_id IS NULL ORDER BY name COLLATE NOCASE, created_at').all(S) as InstanceRow[];

  function userInstance(r: InstanceRow, userId: string): ServiceUserInstance {
    const c = cred(r.id, userId);
    const ok = usable(c, r);
    const secret = ok ? tryDecrypt(c!.secret_enc) : null;
    return {
      id: r.id,
      name: r.name,
      baseUrl: r.base_url,
      personal: !!r.owner_user_id,
      configured: ok && secret !== null,
      tokenHint: secret ? (spec.hint ?? ((s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`))(secret) : null,
      tokenId: ok ? c!.token_id : null,
    };
  }

  function userConfig(userId: string): ServiceUserConfig {
    const list = visibleRows(userId).map((r) => userInstance(r, userId));
    return { enabled: enabled(), instances: list, defaultInstanceId: list.find((i) => i.configured)?.id ?? null };
  }

  /* ───────────────────────────── Zugriff ───────────────────────────── */

  /** Instanz für eine Anfrage: angegebene (muss sichtbar sein) oder die erste eingerichtete */
  function resolve(userId: string, instanceId?: string | null): { inst: InstanceRow; cred: CredRow } {
    if (!enabled()) throw err.disabled();
    const rows = visibleRows(userId);
    let inst: InstanceRow | undefined;
    if (instanceId) {
      inst = rows.find((r) => r.id === instanceId);
      if (!inst) throw new NotFoundError(`${spec.label}-Instanz`);
    } else {
      inst = rows.find((r) => usable(cred(r.id, userId), r));
      if (!inst) {
        throw err.notConfigured(
          rows.length
            ? `Bitte zuerst einen ${spec.label}-${spec.secretLabel} hinterlegen (${spec.settingsPath})`
            : `Ihnen ist keine ${spec.label}-Instanz zugewiesen`,
        );
      }
    }
    const c = cred(inst.id, userId);
    if (!c) throw err.notConfigured(`Bitte zuerst einen ${spec.secretLabel} für „${inst.name}“ hinterlegen (${spec.settingsPath})`);
    // Zugangsdaten nie an eine andere Adresse senden als die, unter der sie gespeichert wurden
    if (!usable(c, inst)) {
      throw err.notConfigured(`Die Adresse von „${inst.name}“ hat sich geändert – bitte den ${spec.secretLabel} unter „${spec.settingsPath}“ erneut eingeben`);
    }
    return { inst, cred: c };
  }

  function clientFor(inst: InstanceRow, c: CredRow): C {
    return spec.makeClient(inst.base_url, decrypt(c.secret_enc), c.token_id, restricted(inst));
  }

  const toResolved = (r: InstanceRow): ResolvedInstance => ({ id: r.id, name: r.name, baseUrl: r.base_url, personal: !!r.owner_user_id });

  /** Instanz-ID einer Anfrage: ?instance=… (auch bei POST) */
  function instanceParam(req: FastifyRequest): string | undefined {
    const q = req.query as Record<string, unknown> | undefined;
    const v = q?.instance;
    return typeof v === 'string' && v && v.length <= 100 ? v : undefined;
  }

  /* ───────────────────────────── Schreiben (Administration) ───────────────────────────── */

  /** Benutzer/Gruppen setzen; delegierte Verwalter ändern nur Zuweisungen ihres Mandanten, fremde bleiben */
  function setAssignments(id: string, userIds: string[], groupIds: string[], scope: string | null) {
    const tenantUsers = (ids: string[]) =>
      ids.length
        ? (db()
            .prepare(`SELECT id FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ${scope ? 'AND tenant_id = ?' : ''}`)
            .all(...ids, ...(scope ? [scope] : [])) as { id: string }[]).map((r) => r.id)
        : [];
    const tenantGroups = (ids: string[]) =>
      ids.length
        ? (db()
            .prepare(`SELECT id FROM user_groups WHERE id IN (${ids.map(() => '?').join(',')}) ${scope ? 'AND tenant_id = ?' : ''}`)
            .all(...ids, ...(scope ? [scope] : [])) as { id: string }[]).map((r) => r.id)
        : [];
    const oldUsers = (db().prepare('SELECT user_id FROM service_instance_users WHERE instance_id = ?').all(id) as { user_id: string }[]).map((r) => r.user_id);
    const oldGroups = (db().prepare('SELECT group_id FROM service_instance_groups WHERE instance_id = ?').all(id) as { group_id: string }[]).map((r) => r.group_id);
    const keepUsers = scope ? oldUsers.filter((u) => !tenantUsers([u]).length) : [];
    const keepGroups = scope ? oldGroups.filter((g) => !tenantGroups([g]).length) : [];
    const users = [...new Set([...keepUsers, ...tenantUsers([...new Set(userIds)])])];
    const groups = [...new Set([...keepGroups, ...tenantGroups([...new Set(groupIds)])])];
    db().prepare('DELETE FROM service_instance_users WHERE instance_id = ?').run(id);
    db().prepare('DELETE FROM service_instance_groups WHERE instance_id = ?').run(id);
    const iu = db().prepare('INSERT INTO service_instance_users (instance_id, user_id) VALUES (?, ?)');
    const ig = db().prepare('INSERT INTO service_instance_groups (instance_id, group_id) VALUES (?, ?)');
    for (const u of users) iu.run(id, u);
    for (const g of groups) ig.run(id, g);
  }

  function createAdmin(input: z.infer<typeof instanceInput>, actor: { isAdmin: boolean }, scope: string | null): InstanceRow {
    const { n } = db().prepare('SELECT COUNT(*) AS n FROM service_instances WHERE service = ? AND owner_user_id IS NULL').get(S) as { n: number };
    if (n >= SERVICE_MAX_INSTANCES) throw new BadRequestError(`Höchstens ${SERVICE_MAX_INSTANCES} Instanzen`);
    const id = uuid();
    const url = spec.normalizeUrl(input.baseUrl);
    db().transaction(() => {
      db()
        .prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, S, input.name.trim(), url, input.enabled ? 1 : 0, input.allUsers ? 1 : 0);
      setAssignments(id, input.userIds, input.groupIds, scope);
    })();
    delegatedTarget.record(delegatedKey(S, id), actor, url, '');
    return row(id)!;
  }

  function updateAdmin(id: string, input: z.infer<typeof instanceInput>, actor: { isAdmin: boolean }, scope: string | null): InstanceRow {
    const old = row(id);
    if (!old || old.owner_user_id) throw new NotFoundError(`${spec.label}-Instanz`);
    const url = spec.normalizeUrl(input.baseUrl);
    db().transaction(() => {
      db()
        .prepare('UPDATE service_instances SET name = ?, base_url = ?, enabled = ?, all_users = ? WHERE id = ?')
        .run(input.name.trim(), url, input.enabled ? 1 : 0, input.allUsers ? 1 : 0, id);
      setAssignments(id, input.userIds, input.groupIds, scope);
    })();
    delegatedTarget.record(delegatedKey(S, id), actor, url, old.base_url);
    return row(id)!;
  }

  function removeInstance(id: string) {
    db().prepare('DELETE FROM service_instances WHERE id = ?').run(id);
    delegatedTarget.forget(delegatedKey(S, id));
  }

  /* ───────────────────────────── Zugangsdaten ───────────────────────────── */

  /** Zugangsdaten prüfen und speichern; ohne neues Geheimnis bleibt das gespeicherte (nur an gleicher Adresse) */
  async function saveCredential(userId: string, inst: InstanceRow, input: z.infer<typeof credentialInput>) {
    const old = cred(inst.id, userId);
    const oldUsable = usable(old, inst);
    const secret = input.secret?.trim() || (oldUsable ? decrypt(old!.secret_enc) : '');
    if (!secret) throw new BadRequestError(old ? `Die Adresse wurde geändert – bitte den ${spec.secretLabel} erneut eingeben` : `${spec.secretLabel} fehlt`);
    let tokenId: string | null = null;
    if (spec.needsTokenId) {
      tokenId = input.tokenId?.trim() || (oldUsable ? old!.token_id : null);
      if (!tokenId) throw new BadRequestError('Token-ID fehlt');
    }
    // Vor dem Speichern prüfen
    await spec.verify(spec.makeClient(inst.base_url, secret, tokenId, restricted(inst)));
    writeCred(inst.id, userId, tokenId, secret, inst.base_url);
  }

  /** tokenUrl: Adresse, gegen die die Zugangsdaten geprüft wurden (an sie sind sie ab jetzt gebunden) */
  function writeCred(instanceId: string, userId: string, tokenId: string | null, secret: string, tokenUrl: string) {
    db()
      .prepare(
        `INSERT INTO service_credentials (instance_id, user_id, token_id, secret_enc, token_url) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(instance_id, user_id) DO UPDATE SET token_id = excluded.token_id, secret_enc = excluded.secret_enc,
           token_url = excluded.token_url, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .run(instanceId, userId, tokenId, encrypt(secret), tokenUrl);
  }

  /* ───────────────────────────── Übernahme des Bestands ───────────────────────────── */

  /**
   * Einmalig: frühere Admin-Adresse (kv bzw. Umgebung) → Instanz „Standard“ für alle, Zugangsdaten ohne eigene Adresse
   * → Zugang zu dieser Instanz, Zugangsdaten mit eigener Adresse → eigene Instanz des Benutzers.
   */
  function migrateLegacy() {
    if (kv.get<boolean>(KV, 'instances_migrated')) {
      seedFromEnv();
      return;
    }
    const L = spec.legacy;
    const hasTable = !!db().prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(L.table);
    db().transaction(() => {
      const stored = kv.get<{ enabled?: boolean; baseUrl?: string }>(KV, 'admin');
      const rawUrl = stored?.baseUrl ?? process.env[spec.envUrl] ?? '';
      let defaultId: string | null = null;
      let defaultUrl = '';
      if (rawUrl.trim()) {
        try {
          defaultUrl = spec.normalizeUrl(rawUrl);
          defaultId = uuid();
          db()
            .prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users) VALUES (?, ?, ?, ?, 1, 1)')
            .run(defaultId, S, 'Standard', defaultUrl);
          if (delegatedTarget.restricted(S)) kv.set('delegated-target', delegatedKey(S, defaultId), true);
        } catch {
          defaultId = null;
        }
      }
      // Gespeicherten Modul-Schalter ohne die alte Adresse behalten; ohne gespeicherte Einstellung gilt weiter die Umgebung
      if (stored) kv.set(KV, 'admin', { enabled: stored.enabled ?? !!process.env[spec.envUrl] });
      delegatedTarget.forget(S);
      if (hasTable) {
        const rows = db().prepare(`SELECT * FROM ${L.table}`).all() as Record<string, string | null>[];
        const ins = db().prepare(
          `INSERT OR REPLACE INTO service_credentials (instance_id, user_id, token_id, secret_enc, token_url) VALUES (?, ?, ?, ?, ?)`,
        );
        for (const r of rows) {
          const userId = r.user_id!;
          const secretEnc = r[L.secretCol];
          if (!secretEnc) continue;
          const tokenId = L.tokenIdCol ? (r[L.tokenIdCol] ?? null) : null;
          if (r.base_url) {
            let url: string;
            try {
              url = spec.normalizeUrl(r.base_url);
            } catch {
              continue;
            }
            const id = uuid();
            db()
              .prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users, owner_user_id) VALUES (?, ?, ?, ?, 1, 0, ?)')
              .run(id, S, hostOf(url), url, userId);
            ins.run(id, userId, tokenId, secretEnc, r.token_url || url);
          } else if (defaultId) {
            // Bestand ohne Bindung (Admin-Adresse nur aus der Umgebung): an die bisherige Admin-Adresse binden
            ins.run(defaultId, userId, tokenId, secretEnc, r.token_url || defaultUrl);
          }
        }
        db().prepare(`DELETE FROM ${L.table}`).run();
      }
      kv.set(KV, 'instances_migrated', true);
      if (rawUrl.trim()) kv.set(KV, 'env_seeded', process.env[spec.envUrl]?.trim() || rawUrl.trim());
    })();
  }

  /**
   * Vorbelegung per Umgebung (<MODUL>_URL): solange es keine Admin-Instanz gibt, einmal je Wert eine Instanz
   * „Standard“ für alle anlegen – eine von der Administration gelöschte kommt so beim Neustart nicht wieder.
   */
  function seedFromEnv() {
    const env = process.env[spec.envUrl]?.trim();
    if (!env || kv.get<string>(KV, 'env_seeded') === env || adminRows().length) return;
    try {
      const url = spec.normalizeUrl(env);
      db().prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users) VALUES (?, ?, ?, ?, 1, 1)').run(uuid(), S, 'Standard', url);
    } catch {
      /* ungültige Adresse: nichts anlegen */
    }
    kv.set(KV, 'env_seeded', env);
  }

  /* ───────────────────────────── Routen ───────────────────────────── */

  const perm = `${S}.config`;

  function routes(app: FastifyInstance) {
    /* Administration */

    app.get('/admin/config', async (req): Promise<ServiceAdminConfig> => {
      requirePermission(req, perm);
      return { enabled: enabled(), instances: adminRows().map(adminInfo) };
    });

    app.put('/admin/config', async (req): Promise<ServiceAdminConfig> => {
      requirePermission(req, perm);
      const b = parse(z.object({ enabled: z.boolean() }), req.body);
      setEnabled(b.enabled);
      audit.log(`${S}.config_updated`, { req, details: { enabled: b.enabled } });
      return { enabled: enabled(), instances: adminRows().map(adminInfo) };
    });

    app.get('/admin/principals', async (req): Promise<ServicePrincipals> => {
      requirePermission(req, perm);
      const scope = tenantScope(req);
      const users = db()
        .prepare(`SELECT id, name, email FROM users ${scope ? 'WHERE tenant_id = ?' : ''} ORDER BY name COLLATE NOCASE`)
        .all(...(scope ? [scope] : [])) as { id: string; name: string | null; email: string }[];
      const groups = db()
        .prepare(`SELECT id, name FROM user_groups ${scope ? 'WHERE tenant_id = ?' : ''} ORDER BY name COLLATE NOCASE`)
        .all(...(scope ? [scope] : [])) as { id: string; name: string }[];
      return { users: users.map((u) => ({ id: u.id, name: u.name || u.email, email: u.email })), groups };
    });

    app.post('/admin/instances', async (req): Promise<ServiceInstanceAdmin> => {
      requirePermission(req, perm);
      const b = parse(instanceInput, req.body);
      await assertDelegatedTarget(req.user, spec.normalizeUrl(b.baseUrl), undefined);
      const r = createAdmin(b, req.user, tenantScope(req));
      audit.log(`${S}.instance_created`, { req, details: { id: r.id, name: r.name, baseUrl: r.base_url } });
      return adminInfo(r);
    });

    app.put<IdParams>('/admin/instances/:id', async (req): Promise<ServiceInstanceAdmin> => {
      requirePermission(req, perm);
      const b = parse(instanceInput, req.body);
      const old = row(req.params.id);
      if (!old || old.owner_user_id) throw new NotFoundError(`${spec.label}-Instanz`);
      await assertDelegatedTarget(req.user, spec.normalizeUrl(b.baseUrl), old.base_url);
      const r = updateAdmin(req.params.id, b, req.user, tenantScope(req));
      audit.log(`${S}.instance_updated`, {
        req,
        details: { id: r.id, name: r.name, baseUrl: r.base_url, enabled: !!r.enabled, allUsers: !!r.all_users, urlChanged: !sameTarget(old.base_url, r.base_url) },
      });
      return adminInfo(r);
    });

    app.delete<IdParams>('/admin/instances/:id', async (req) => {
      requirePermission(req, perm);
      const old = row(req.params.id);
      if (!old || old.owner_user_id) throw new NotFoundError(`${spec.label}-Instanz`);
      removeInstance(old.id);
      audit.log(`${S}.instance_deleted`, { req, details: { id: old.id, name: old.name, baseUrl: old.base_url } });
      return { ok: true };
    });

    /** Erreichbarkeit prüfen (neue Adresse oder gespeicherte Instanz); mit eigenem Token des Admins auch die Anmeldung */
    app.post('/admin/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<ServiceTestResult> => {
      requirePermission(req, perm);
      const b = parse(z.object({ baseUrl: z.string().max(500).optional(), instanceId: z.string().max(100).optional() }), req.body ?? {});
      const inst = b.instanceId ? row(b.instanceId) : undefined;
      if (b.instanceId && (!inst || inst.owner_user_id)) throw new NotFoundError(`${spec.label}-Instanz`);
      const url = spec.normalizeUrl(b.baseUrl || inst?.base_url || '');
      const savedUrl = inst?.base_url ?? '';
      const key = inst ? delegatedKey(S, inst.id) : `${S}:new`;
      // Von einer delegierten Rolle gesetzte Adresse beim Testen erneut prüfen (DNS kann sich geändert haben)
      await assertDelegatedTarget(req.user, url, inst && !delegatedTarget.restricted(key) ? savedUrl : undefined);
      const limited = delegatedTarget.testRestricted(key, req.user, url, savedUrl);
      // Eigenen Token nur an die Adresse senden, für die er hinterlegt ist
      const c = inst ? cred(inst.id, req.user.id) : undefined;
      if (c && sameOrigin(c.token_url, url)) {
        await spec.verify(spec.makeClient(url, decrypt(c.secret_enc), c.token_id, limited));
        return { ok: true, authenticated: true, message: `Verbindung und eigener ${spec.secretLabel} funktionieren` };
      }
      return { ok: true, authenticated: false, message: await spec.probe(url, limited ? safeFetch : fetch) };
    });

    /* Eigene Konfiguration */

    app.get('/me/config', async (req): Promise<ServiceUserConfig> => userConfig(req.user.id));

    app.put<IdParams>('/me/instances/:id/credentials', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<ServiceUserConfig> => {
      if (!enabled()) throw err.disabled();
      const inst = visibleRows(req.user.id).find((r) => r.id === req.params.id);
      if (!inst) throw new NotFoundError(`${spec.label}-Instanz`);
      const b = parse(credentialInput, req.body);
      await saveCredential(req.user.id, inst, b);
      audit.log(`${S}.credentials_changed`, { req, details: { instance: inst.id, name: inst.name, secretChanged: !!b.secret?.trim() } });
      return userConfig(req.user.id);
    });

    app.delete<IdParams>('/me/instances/:id/credentials', async (req): Promise<ServiceUserConfig> => {
      db().prepare('DELETE FROM service_credentials WHERE instance_id = ? AND user_id = ?').run(req.params.id, req.user.id);
      return userConfig(req.user.id);
    });

    /** Eigene Instanz anlegen (Adresse + Zugangsdaten, nur für den Benutzer sichtbar) */
    app.post('/me/instances', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<ServiceUserConfig> => {
      if (!enabled()) throw err.disabled();
      const b = parse(credentialInput.extend({ name: z.string().trim().max(100).optional(), baseUrl: z.string().max(500) }), req.body);
      const { n } = db().prepare('SELECT COUNT(*) AS n FROM service_instances WHERE service = ? AND owner_user_id = ?').get(S, req.user.id) as { n: number };
      if (n >= SERVICE_MAX_PERSONAL_INSTANCES) throw new BadRequestError(`Höchstens ${SERVICE_MAX_PERSONAL_INSTANCES} eigene Instanzen`);
      const url = spec.normalizeUrl(b.baseUrl);
      const id = uuid();
      const name = b.name || hostOf(url);
      const secret = b.secret?.trim();
      const tokenId = spec.needsTokenId ? b.tokenId?.trim() || null : null;
      if (!secret) throw new BadRequestError(`${spec.secretLabel} fehlt`);
      if (spec.needsTokenId && !tokenId) throw new BadRequestError('Token-ID fehlt');
      // Erst prüfen (eingeschränkt: eigene Adresse), dann anlegen – sonst blieben Instanzen ohne gültige Zugangsdaten zurück
      await spec.verify(spec.makeClient(url, secret, tokenId, true));
      db().transaction(() => {
        db()
          .prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users, owner_user_id) VALUES (?, ?, ?, ?, 1, 0, ?)')
          .run(id, S, name, url, req.user.id);
        writeCred(id, req.user.id, tokenId, secret, url);
      })();
      audit.log(`${S}.personal_instance_created`, { req, details: { id, name, baseUrl: url } });
      return userConfig(req.user.id);
    });

    app.put<IdParams>('/me/instances/:id', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<ServiceUserConfig> => {
      if (!enabled()) throw err.disabled();
      const old = row(req.params.id);
      if (!old || old.owner_user_id !== req.user.id) throw new NotFoundError(`${spec.label}-Instanz`);
      const b = parse(credentialInput.extend({ name: z.string().trim().min(1).max(100), baseUrl: z.string().max(500) }), req.body);
      const url = spec.normalizeUrl(b.baseUrl);
      const changed = !sameOrigin(url, old.base_url);
      if (changed && !b.secret?.trim()) throw new BadRequestError(`Die Adresse wurde geändert – bitte den ${spec.secretLabel} erneut eingeben`);
      const next = { ...old, name: b.name, base_url: url };
      if (changed || b.secret?.trim() || b.tokenId?.trim()) await saveCredential(req.user.id, next, b);
      db().prepare('UPDATE service_instances SET name = ?, base_url = ? WHERE id = ?').run(b.name, url, old.id);
      audit.log(`${S}.personal_instance_updated`, { req, details: { id: old.id, name: b.name, baseUrl: url } });
      return userConfig(req.user.id);
    });

    app.delete<IdParams>('/me/instances/:id', async (req): Promise<ServiceUserConfig> => {
      const old = row(req.params.id);
      if (!old || old.owner_user_id !== req.user.id) throw new NotFoundError(`${spec.label}-Instanz`);
      removeInstance(old.id);
      return userConfig(req.user.id);
    });
  }

  /* ───────────────────────────── Konfigurations-Export ───────────────────────────── */

  const adminSection: ConfigSection = {
    id: `${S}.admin`,
    label: `${spec.label}: Anbindung`,
    scope: 'system',
    order: spec.configOrder,
    export({ emailOf }) {
      const list = adminRows().map(adminInfo);
      const groupName = db().prepare('SELECT name FROM user_groups WHERE id = ?');
      return {
        data: {
          enabled: enabled(),
          instances: list.map((i) => ({
            id: i.id,
            name: i.name,
            baseUrl: i.baseUrl,
            enabled: i.enabled,
            allUsers: i.allUsers,
            users: i.userIds.map(emailOf).filter(Boolean),
            groups: i.groupIds.map((g) => (groupName.get(g) as { name: string } | undefined)?.name).filter(Boolean),
          })),
        },
      };
    },
    import(payload, ctx) {
      const v = parseSection(
        z.object({
          enabled: z.boolean(),
          // Dateien vor den Instanzen: eine Adresse für alle
          baseUrl: z.string().max(2000).optional(),
          instances: z
            .array(
              z.object({
                id: z.string().max(100).optional(),
                name: z.string().min(1).max(100),
                baseUrl: z.string().max(2000),
                enabled: z.boolean().default(true),
                allUsers: z.boolean().default(false),
                users: z.array(z.string().max(254)).max(10_000).default([]),
                groups: z.array(z.string().max(200)).max(1000).default([]),
              }),
            )
            .max(SERVICE_MAX_INSTANCES)
            .optional(),
        }),
        payload.data,
        `${spec.label}: Anbindung`,
      );
      setEnabled(v.enabled);
      const list = v.instances ?? (v.baseUrl?.trim() ? [{ name: 'Standard', baseUrl: v.baseUrl, enabled: true, allUsers: true, users: [], groups: [] }] : []);
      const groupByName = db().prepare('SELECT id FROM user_groups WHERE lower(name) = lower(?)');
      let missing = 0;
      for (const i of list) {
        let url: string;
        try {
          url = spec.normalizeUrl(i.baseUrl);
        } catch {
          ctx.warn(`${spec.label}: Instanz „${i.name}“ übersprungen – Adresse ungültig`);
          continue;
        }
        const userIds = i.users.map((e) => ctx.userIdByEmail(e, { allowGuests: true })).filter((x): x is string => !!x);
        const groupIds = i.groups.map((g) => (groupByName.get(g) as { id: string } | undefined)?.id).filter((x): x is string => !!x);
        missing += i.users.length - userIds.length + i.groups.length - groupIds.length;
        const input = { name: i.name, baseUrl: url, enabled: i.enabled, allUsers: i.allUsers, userIds, groupIds };
        const match =
          (i.id ? adminRows().find((r) => r.id === i.id) : undefined) ?? adminRows().find((r) => sameTarget(r.base_url, url));
        // Import nur durch Super-Admins: Adressen gelten als von ihnen gesetzt
        if (match) updateAdmin(match.id, input, { isAdmin: true }, null);
        else createAdmin(input, { isAdmin: true }, null);
      }
      if (missing) ctx.warn(`${spec.label}: ${missing} Zuweisung(en) übersprungen – Benutzer bzw. Gruppe hier nicht vorhanden`);
    },
  };

  const credentialsSection: ConfigSection = {
    id: `${S}.credentials`,
    label: `${spec.label}: persönlicher Zugang`,
    scope: 'user',
    order: spec.configOrder,
    hasSecrets: true,
    export({ userId }) {
      const rows = db()
        .prepare(
          `SELECT c.*, i.name, i.base_url, i.owner_user_id FROM service_credentials c JOIN service_instances i ON i.id = c.instance_id
           WHERE c.user_id = ? AND i.service = ?`,
        )
        .all(userId, S) as (CredRow & { name: string; base_url: string; owner_user_id: string | null })[];
      if (!rows.length) return undefined;
      return {
        data: rows.map((r) => ({ name: r.name, url: r.base_url, personal: !!r.owner_user_id, token_id: r.token_id, token_url: r.token_url })),
        secrets: rows.map((r) => {
          const s = tryDecrypt(r.secret_enc);
          return s === null ? null : { secret: s };
        }),
      };
    },
    import(payload, ctx) {
      const rows = parseSection(
        z
          .array(
            z.object({
              name: z.string().max(100).nullish(),
              url: z.string().max(2000).nullish(),
              personal: z.boolean().nullish(),
              // Format vor den Instanzen: eigene Adresse (base_url) bzw. Admin-Adresse
              base_url: z.string().max(2000).nullish(),
              token_id: z.string().max(200).nullish(),
              token_url: z.string().max(2000).nullish(),
            }),
          )
          .max(SERVICE_MAX_PERSONAL_INSTANCES + SERVICE_MAX_INSTANCES),
        payload.data,
        `${spec.label}: persönlicher Zugang`,
      );
      const secrets = Array.isArray(payload.secrets) ? (payload.secrets as unknown[]) : [];
      let skipped = 0;
      rows.forEach((r, idx) => {
        const s = secrets[idx] as Record<string, unknown> | null | undefined;
        const secret = s && typeof s === 'object' ? [s.secret, s[spec.legacy.secretCol]].find((x): x is string => typeof x === 'string' && !!x) : undefined;
        if (!secret) {
          skipped++;
          return;
        }
        const personal = r.personal ?? !!r.base_url;
        let url: string;
        try {
          url = spec.normalizeUrl((personal ? (r.url ?? r.base_url) : (r.url ?? r.token_url)) ?? '');
        } catch {
          skipped++;
          return;
        }
        // Geheimnis nur zusammen mit der Adresse übernehmen, für die es exportiert wurde
        if (r.token_url && !sameOrigin(r.token_url, url)) {
          skipped++;
          return;
        }
        let inst: InstanceRow | undefined;
        if (personal) {
          inst = (db().prepare('SELECT * FROM service_instances WHERE service = ? AND owner_user_id = ?').all(S, ctx.userId) as InstanceRow[]).find((i) =>
            sameOrigin(i.base_url, url),
          );
          if (!inst) {
            const { n } = db().prepare('SELECT COUNT(*) AS n FROM service_instances WHERE service = ? AND owner_user_id = ?').get(S, ctx.userId) as { n: number };
            if (n >= SERVICE_MAX_PERSONAL_INSTANCES) {
              skipped++;
              return;
            }
            const id = uuid();
            db()
              .prepare('INSERT INTO service_instances (id, service, name, base_url, enabled, all_users, owner_user_id) VALUES (?, ?, ?, ?, 1, 0, ?)')
              .run(id, S, r.name?.trim() || hostOf(url), url, ctx.userId);
            inst = row(id);
          }
        } else {
          inst = visibleRows(ctx.userId).find((i) => !i.owner_user_id && sameOrigin(i.base_url, url));
          if (!inst) {
            ctx.warn(`${spec.label}: Zugang für ${hostOf(url)} übersprungen – keine passende zugewiesene Instanz`);
            return;
          }
        }
        if (!inst) return;
        writeCred(inst.id, ctx.userId, r.token_id ?? null, secret, inst.base_url);
      });
      if (skipped) ctx.warn(`${spec.label}: ${skipped} Zugang/Zugänge ohne passende Zugangsdaten übersprungen`);
    },
  };

  return {
    spec,
    enabled,
    disabled: err.disabled,
    instanceParam,
    userConfig,
    migrateLegacy,
    routes,
    configSections: [adminSection, credentialsSection] as ConfigSection[],
    /** API-Client für die Instanz der Anfrage (bzw. die Standardinstanz des Benutzers) */
    client(userId: string, instanceId?: string | null): C {
      const { inst, cred: c } = resolve(userId, instanceId);
      return clientFor(inst, c);
    },
    /** Wie client(), zusätzlich mit Angaben zur Instanz */
    open(userId: string, instanceId?: string | null): { instance: ResolvedInstance; client: C } {
      const { inst, cred: c } = resolve(userId, instanceId);
      return { instance: toResolved(inst), client: clientFor(inst, c) };
    },
    /** Alle eingerichteten Instanzen des Benutzers (Zeitstrahl, Wissensquelle) – wirft nicht */
    clients(userId: string): { instance: ResolvedInstance; client: C }[] {
      if (!enabled()) return [];
      const out: { instance: ResolvedInstance; client: C }[] = [];
      for (const r of visibleRows(userId)) {
        const c = cred(r.id, userId);
        if (!usable(c, r)) continue;
        try {
          out.push({ instance: toResolved(r), client: clientFor(r, c!) });
        } catch {
          /* nicht entschlüsselbar → überspringen */
        }
      }
      return out;
    },
    /** Mindestens eine Instanz eingerichtet */
    ready(userId: string): boolean {
      if (!enabled()) return false;
      return visibleRows(userId).some((r) => usable(cred(r.id, userId), r));
    },
  };
}

export type ServiceInstances<C> = ReturnType<typeof serviceInstances<C>>;

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
