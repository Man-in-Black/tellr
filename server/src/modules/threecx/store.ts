/**
 * Konfiguration der 3CX-Anbindung: Telefonanlagen (Admin-Zugang je Anlage, verschlüsselt), ihre Zuweisung an
 * Benutzer/Gruppen und die Nebenstellen der Benutzer (höchstens eine je Anlage).
 */
import type { ThreeCxInstanceAdmin } from '@tellr/shared';
import { getDb, kv } from '../../core/db.js';
import { decrypt, encrypt, uuid } from '../../core/crypto.js';
import { delegatedTarget } from '../../core/delegated-target.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { instanceAccess } from '../../core/instance-access.js';
import { userMoveHandlers } from '../../core/tenants.js';
import { normalizeThreeCxUrl, ThreeCxClient } from './client.js';

export const migrations = [
  {
    id: 'threecx-001',
    sql: `
      CREATE TABLE threecx_extensions (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        extension TEXT NOT NULL,
        device_id TEXT,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
  {
    id: 'threecx-002',
    sql: `ALTER TABLE threecx_extensions ADD COLUMN notify_calls INTEGER NOT NULL DEFAULT 1;`,
  },
  {
    /* Mehrere Anlagen; Bestand (kv threecx/admin + threecx_extensions) übernimmt migrateLegacy() beim Start */
    id: 'threecx-003-instances',
    sql: `
      CREATE TABLE threecx_instances (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        base_url TEXT NOT NULL,
        client_id TEXT NOT NULL,
        secret_enc TEXT,
        plus_prefix TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        all_users INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE threecx_instance_users (
        instance_id TEXT NOT NULL REFERENCES threecx_instances(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (instance_id, user_id)
      );
      CREATE TABLE threecx_instance_groups (
        instance_id TEXT NOT NULL REFERENCES threecx_instances(id) ON DELETE CASCADE,
        group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
        PRIMARY KEY (instance_id, group_id)
      );
      CREATE TABLE threecx_lines (
        instance_id TEXT NOT NULL REFERENCES threecx_instances(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        extension TEXT NOT NULL,
        device_id TEXT,
        notify_calls INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (instance_id, user_id)
      );
      CREATE INDEX idx_threecx_lines_user ON threecx_lines(user_id);
      CREATE INDEX idx_threecx_instance_users_user ON threecx_instance_users(user_id);
      CREATE INDEX idx_threecx_instance_groups_group ON threecx_instance_groups(group_id);
    `,
  },
];

export const MAX_INSTANCES = 50;

export interface InstanceRow {
  id: string;
  name: string;
  base_url: string;
  client_id: string;
  secret_enc: string | null;
  plus_prefix: string;
  enabled: number;
  all_users: number;
  created_at: string;
}

export interface LineRow {
  instance_id: string;
  user_id: string;
  extension: string;
  device_id: string | null;
  /** 1 = bei eingehenden Anrufen benachrichtigen */
  notify_calls: number;
}

export interface InstanceInput {
  name: string;
  baseUrl: string;
  clientId: string;
  secret?: string;
  plusPrefix: string;
  enabled: boolean;
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
}

const db = () => getDb();
export const delegatedKey = (id: string) => `threecx:${id}`;

/** Zuweisung der Anlagen an Benutzer/Gruppen */
export const access = instanceAccess({ users: 'threecx_instance_users', groups: 'threecx_instance_groups' });

/** Mandantenwechsel: Nebenstellen gehören zur Anlage des bisherigen Mandanten (auch bei abgeschaltetem Modul) */
userMoveHandlers.push((userId) => {
  if (!db().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'threecx_lines'`).get()) return { removed: 0 };
  return { removed: db().prepare('DELETE FROM threecx_lines WHERE user_id = ?').run(userId).changes };
});

/** Gleiche Anlage (Schema, Host, Port)? Ungültige Adressen gelten als verschieden */
export function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(normalizeThreeCxUrl(a)).origin === new URL(normalizeThreeCxUrl(b)).origin;
  } catch {
    return false;
  }
}

const envComplete = () => !!(process.env.THREECX_URL && process.env.THREECX_CLIENT_ID && process.env.THREECX_API_KEY);

/* ───────────────────────────── Modul-Schalter ───────────────────────────── */

export const moduleSwitch = {
  /** Vollständig per Umgebung vorbelegt = aktiv, bis der Admin etwas anderes speichert */
  enabled(): boolean {
    return kv.get<{ enabled?: boolean }>('threecx', 'admin')?.enabled ?? envComplete();
  },
  set(on: boolean) {
    kv.set('threecx', 'admin', { enabled: on });
  },
};

/* ───────────────────────────── Anlagen ───────────────────────────── */

export const pbx = {
  rows(): InstanceRow[] {
    return db().prepare('SELECT * FROM threecx_instances ORDER BY name COLLATE NOCASE, created_at').all() as InstanceRow[];
  },

  row(id: string): InstanceRow | undefined {
    return db().prepare('SELECT * FROM threecx_instances WHERE id = ?').get(id) as InstanceRow | undefined;
  },

  get(id: string): InstanceRow {
    const r = this.row(id);
    if (!r) throw new NotFoundError('3CX-Anlage');
    return r;
  },

  info(r: InstanceRow): ThreeCxInstanceAdmin {
    const { n } = db().prepare('SELECT COUNT(*) AS n FROM threecx_lines WHERE instance_id = ?').get(r.id) as { n: number };
    return {
      id: r.id,
      name: r.name,
      baseUrl: r.base_url,
      clientId: r.client_id,
      secretConfigured: !!r.secret_enc,
      plusPrefix: r.plus_prefix,
      enabled: !!r.enabled,
      allUsers: !!r.all_users,
      ...access.get(r.id),
      lineCount: n,
      createdAt: r.created_at,
    };
  },

  /** Vollständig eingerichtet (Adresse, Client-ID, Schlüssel) und eingeschaltet */
  ready(r: InstanceRow): boolean {
    return !!r.enabled && !!r.base_url && !!r.client_id && !!r.secret_enc;
  },

  /** Nutzbare Anlagen (Modul an, Anlage an und vollständig) */
  active(): InstanceRow[] {
    if (!moduleSwitch.enabled()) return [];
    return this.rows().filter((r) => this.ready(r));
  },

  canUse(r: InstanceRow, userId: string): boolean {
    return access.canUse(r.id, !!r.all_users, userId);
  },

  /** Anlagen, die der Benutzer nutzen darf */
  visibleTo(userId: string): InstanceRow[] {
    return this.active().filter((r) => this.canUse(r, userId));
  },

  cacheKey(r: InstanceRow): string {
    return `${r.base_url}|${r.client_id}`;
  },

  /**
   * Client für die Anlage. Der gespeicherte Schlüssel geht nur an die gespeicherte Adresse: Wer eine andere Adresse
   * prüfen will, muss den Schlüssel mitschicken (sonst ließe er sich an einen fremden Server lenken).
   */
  client(r: InstanceRow | null, override?: { baseUrl?: string; clientId?: string; secret?: string }, opts: { restricted?: boolean } = {}): ThreeCxClient {
    if (override?.baseUrl && !override.secret && (!r || !sameOrigin(override.baseUrl, r.base_url))) {
      throw new AppError(400, 'secret_required', 'Für eine andere Adresse bitte auch den API-Schlüssel angeben – der gespeicherte wird nur an die gespeicherte Adresse geschickt');
    }
    const baseUrl = override?.baseUrl || r?.base_url || '';
    const clientId = override?.clientId || r?.client_id || '';
    const secret = override?.secret || (r?.secret_enc ? decrypt(r.secret_enc) : '');
    if (!baseUrl || !clientId || !secret) throw new AppError(409, 'threecx_not_configured', '3CX-Anbindung ist nicht vollständig eingerichtet');
    return new ThreeCxClient(baseUrl, clientId, secret, opts.restricted ?? (r ? delegatedTarget.restricted(delegatedKey(r.id)) : true));
  },

  create(input: InstanceInput, actor: { isAdmin: boolean }, scope: string | null, id = uuid()): InstanceRow {
    if (this.rows().length >= MAX_INSTANCES) throw new BadRequestError(`Höchstens ${MAX_INSTANCES} Anlagen`);
    const baseUrl = normalizeThreeCxUrl(input.baseUrl);
    const secret = input.secret?.trim();
    if (!secret) throw new AppError(400, 'secret_required', 'Bitte den API-Schlüssel der Anlage angeben');
    db().transaction(() => {
      db()
        .prepare(
          `INSERT INTO threecx_instances (id, name, base_url, client_id, secret_enc, plus_prefix, enabled, all_users)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, input.name.trim() || hostOf(baseUrl), baseUrl, input.clientId.trim(), encrypt(secret), input.plusPrefix, input.enabled ? 1 : 0, input.allUsers ? 1 : 0);
      access.set(id, input.userIds, input.groupIds, scope);
    })();
    delegatedTarget.record(delegatedKey(id), actor, baseUrl, '');
    return this.get(id);
  },

  /**
   * secret leer = unverändert lassen – aber nur für dieselbe Anlage: Der gespeicherte Schlüssel wird nie an eine
   * andere Adresse gebunden, sonst ginge er beim nächsten Token-Abruf an einen fremden Server.
   */
  update(id: string, input: InstanceInput, actor: { isAdmin: boolean }, scope: string | null): InstanceRow {
    const prev = this.get(id);
    const baseUrl = normalizeThreeCxUrl(input.baseUrl);
    const secret = input.secret?.trim();
    if (!secret && prev.secret_enc && !sameOrigin(baseUrl, prev.base_url)) {
      throw new AppError(400, 'secret_required', 'Die Adresse der Anlage wurde geändert – bitte den API-Schlüssel erneut eingeben');
    }
    db().transaction(() => {
      db()
        .prepare('UPDATE threecx_instances SET name = ?, base_url = ?, client_id = ?, secret_enc = ?, plus_prefix = ?, enabled = ?, all_users = ? WHERE id = ?')
        .run(
          input.name.trim() || prev.name,
          baseUrl,
          input.clientId.trim(),
          secret ? encrypt(secret) : prev.secret_enc,
          input.plusPrefix,
          input.enabled ? 1 : 0,
          input.allUsers ? 1 : 0,
          id,
        );
      access.set(id, input.userIds, input.groupIds, scope);
    })();
    delegatedTarget.record(delegatedKey(id), actor, baseUrl, prev.base_url);
    return this.get(id);
  },

  remove(id: string) {
    db().prepare('DELETE FROM threecx_instances WHERE id = ?').run(id);
    delegatedTarget.forget(delegatedKey(id));
  },
};

/* ───────────────────────────── Nebenstellen ───────────────────────────── */

const COLS = 'instance_id, user_id, extension, device_id, notify_calls';

export const lines = {
  get(instanceId: string, userId: string): LineRow | undefined {
    return db().prepare(`SELECT ${COLS} FROM threecx_lines WHERE instance_id = ? AND user_id = ?`).get(instanceId, userId) as LineRow | undefined;
  },

  forInstance(instanceId: string): LineRow[] {
    return db().prepare(`SELECT ${COLS} FROM threecx_lines WHERE instance_id = ?`).all(instanceId) as LineRow[];
  },

  forUser(userId: string): LineRow[] {
    return db().prepare(`SELECT ${COLS} FROM threecx_lines WHERE user_id = ?`).all(userId) as LineRow[];
  },

  /** Nebenstelle setzen (null = Zuordnung entfernen); bei Wechsel das bevorzugte Gerät verwerfen */
  set(instanceId: string, userId: string, extension: string | null) {
    if (!extension) {
      db().prepare('DELETE FROM threecx_lines WHERE instance_id = ? AND user_id = ?').run(instanceId, userId);
      return;
    }
    db()
      .prepare(
        `INSERT INTO threecx_lines (instance_id, user_id, extension) VALUES (?, ?, ?)
         ON CONFLICT(instance_id, user_id) DO UPDATE SET
           device_id = CASE WHEN threecx_lines.extension = excluded.extension THEN threecx_lines.device_id ELSE NULL END,
           extension = excluded.extension,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')`,
      )
      .run(instanceId, userId, extension);
  },

  setNotifyCalls(instanceId: string, userId: string, on: boolean) {
    db().prepare('UPDATE threecx_lines SET notify_calls = ? WHERE instance_id = ? AND user_id = ?').run(on ? 1 : 0, instanceId, userId);
  },

  setDevice(instanceId: string, userId: string, deviceId: string | null) {
    db()
      .prepare(`UPDATE threecx_lines SET device_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE instance_id = ? AND user_id = ?`)
      .run(deviceId, instanceId, userId);
  },
};

export interface UserLine {
  inst: InstanceRow;
  line: LineRow;
}

/**
 * Nutzbare Nebenstellen des Benutzers: Anlage aktiv und ihm zugewiesen. Älteste Anlage zuerst – sie ist die
 * Vorgabe für Anrufe ohne Auswahl, eine neu angelegte Anlage verdrängt so nicht die bisherige.
 */
export function userLines(userId: string): UserLine[] {
  const own = new Map(lines.forUser(userId).map((l) => [l.instance_id, l]));
  return pbx
    .visibleTo(userId)
    .filter((r) => own.has(r.id))
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .map((inst) => ({ inst, line: own.get(inst.id)! }));
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/* ───────────────────────────── Bestand übernehmen ───────────────────────────── */

interface LegacyConfig {
  enabled?: boolean;
  baseUrl?: string;
  clientId?: string;
  secretEnc?: string | null;
  plusPrefix?: string;
}

const envSignature = () => `${process.env.THREECX_URL?.trim()}|${process.env.THREECX_CLIENT_ID?.trim()}`;

/**
 * Einmalig beim Start: bisherige Anlage (kv threecx/admin bzw. THREECX_*) als Anlage „Standard“ für alle anlegen und
 * die Nebenstellen dorthin übernehmen. Danach legt die Umgebung nur noch einmal je Wert eine Anlage an, solange keine
 * existiert (eine gelöschte kommt beim Neustart nicht wieder).
 */
export function migrateLegacy() {
  if (kv.get<boolean>('threecx', 'instances_migrated')) {
    seedFromEnv();
    return;
  }
  db().transaction(() => {
    const stored = kv.get<LegacyConfig>('threecx', 'admin');
    const baseUrl = stored?.baseUrl ?? process.env.THREECX_URL ?? '';
    const clientId = stored?.clientId ?? process.env.THREECX_CLIENT_ID ?? '';
    const secretEnc = stored?.secretEnc ?? (process.env.THREECX_API_KEY ? encrypt(process.env.THREECX_API_KEY) : null);
    let id: string | null = null;
    if (baseUrl.trim()) {
      try {
        const url = normalizeThreeCxUrl(baseUrl);
        id = uuid();
        db()
          .prepare(
            `INSERT INTO threecx_instances (id, name, base_url, client_id, secret_enc, plus_prefix, enabled, all_users)
             VALUES (?, 'Standard', ?, ?, ?, ?, 1, 1)`,
          )
          .run(id, url, clientId, secretEnc, stored?.plusPrefix ?? '');
        if (delegatedTarget.restricted('threecx')) kv.set('delegated-target', delegatedKey(id), true);
      } catch {
        id = null;
      }
    }
    if (id) {
      db()
        .prepare(
          `INSERT OR IGNORE INTO threecx_lines (instance_id, user_id, extension, device_id, notify_calls, updated_at)
           SELECT ?, user_id, extension, device_id, notify_calls, updated_at FROM threecx_extensions`,
        )
        .run(id);
      db().prepare('DELETE FROM threecx_extensions').run();
    }
    // Modul-Schalter behalten, Zugangsdaten liegen jetzt an der Anlage; ohne gespeicherte Einstellung gilt die Umgebung
    if (stored) kv.set('threecx', 'admin', { enabled: stored.enabled ?? envComplete() });
    delegatedTarget.forget('threecx');
    kv.set('threecx', 'instances_migrated', true);
    if (envComplete()) kv.set('threecx', 'env_seeded', envSignature());
  })();
}

function seedFromEnv() {
  if (!envComplete() || kv.get<string>('threecx', 'env_seeded') === envSignature() || pbx.rows().length) return;
  try {
    db()
      .prepare(
        `INSERT INTO threecx_instances (id, name, base_url, client_id, secret_enc, plus_prefix, enabled, all_users)
         VALUES (?, 'Standard', ?, ?, ?, '', 1, 1)`,
      )
      .run(uuid(), normalizeThreeCxUrl(process.env.THREECX_URL!), process.env.THREECX_CLIENT_ID!.trim(), encrypt(process.env.THREECX_API_KEY!));
  } catch {
    /* ungültige Adresse: nichts anlegen */
  }
  kv.set('threecx', 'env_seeded', envSignature());
}
