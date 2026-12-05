/** Einstellungen (kv, Geheimnisse verschlüsselt) und Verlauf (Tabelle backup_runs) der Server-Sicherung. */
import path from 'node:path';
import type { BackupConfig, BackupRun, BackupTargetType } from '@tellr/shared';
import { config } from '../../config.js';
import { decryptJson, encryptJson } from '../../core/crypto.js';
import { getDb, kv } from '../../core/db.js';

export const migrations = [
  {
    id: 'backup-001-runs',
    sql: `
      CREATE TABLE backup_runs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at TEXT NOT NULL,
        finished_at TEXT,
        status TEXT NOT NULL,
        trigger TEXT NOT NULL,
        target_type TEXT NOT NULL,
        file_name TEXT,
        size_bytes INTEGER,
        duration_ms INTEGER,
        files INTEGER,
        error TEXT,
        warning TEXT,
        actor_id TEXT
      );
      CREATE INDEX backup_runs_started ON backup_runs(started_at);
    `,
  },
];

export interface BackupSecrets {
  passphrase?: string;
  webdavPassword?: string;
  s3SecretKey?: string;
}

interface Stored extends BackupConfig {
  secretsEnc?: string | null;
  /** Letzter Zeitplan-Termin, der ausgeführt (oder beim Speichern übersprungen) wurde – ISO */
  lastSlot?: string | null;
}

export const DEFAULT_CONFIG: BackupConfig = {
  schedule: 'off',
  time: '02:30',
  weekday: 0,
  keep: 14,
  targetType: 'local',
  webdav: { url: '', username: '' },
  s3: { endpoint: '', region: 'us-east-1', bucket: '', prefix: 'tellr/', accessKeyId: '', pathStyle: false },
};

/** Verzeichnis des lokalen Ziels: BACKUP_DIR (z. B. gemountetes Volume) oder DATA_DIR/backups */
export function localDir(): string {
  const env = process.env.BACKUP_DIR?.trim();
  return path.resolve(env || path.join(config.dataDir, 'backups'));
}

/** Arbeitsverzeichnis für Datenbank-Abzug und Zwischendatei (im Datenverzeichnis, wird nicht mitgesichert) */
export function tmpDir(): string {
  return path.join(config.dataDir, '.backup-tmp');
}

function stored(): Stored {
  const s = kv.get<Partial<Stored>>('backup', 'config') ?? {};
  return {
    ...DEFAULT_CONFIG,
    ...s,
    webdav: { ...DEFAULT_CONFIG.webdav, ...(s.webdav ?? {}) },
    s3: { ...DEFAULT_CONFIG.s3, ...(s.s3 ?? {}) },
  } as Stored;
}

export const backupStore = {
  config(): BackupConfig {
    const { secretsEnc: _s, lastSlot: _l, ...cfg } = stored();
    return cfg;
  },

  secrets(): BackupSecrets {
    try {
      return decryptJson<BackupSecrets>(stored().secretsEnc);
    } catch {
      return {};
    }
  },

  lastSlot(): string | null {
    return stored().lastSlot ?? null;
  },

  setLastSlot(slot: string | null) {
    kv.set('backup', 'config', { ...stored(), lastSlot: slot });
  },

  save(cfg: BackupConfig, secrets: BackupSecrets, lastSlot: string | null) {
    kv.set('backup', 'config', { ...cfg, secretsEnc: encryptJson(secrets), lastSlot } satisfies Stored);
  },
};

interface RunRow {
  id: number;
  started_at: string;
  finished_at: string | null;
  status: BackupRun['status'];
  trigger: BackupRun['trigger'];
  target_type: BackupTargetType;
  file_name: string | null;
  size_bytes: number | null;
  duration_ms: number | null;
  files: number | null;
  error: string | null;
  warning: string | null;
}

const toRun = (r: RunRow): BackupRun => ({
  id: r.id,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  status: r.status,
  trigger: r.trigger,
  targetType: r.target_type,
  fileName: r.file_name,
  sizeBytes: r.size_bytes,
  durationMs: r.duration_ms,
  files: r.files,
  error: r.error,
  warning: r.warning,
});

/** So viele Läufe bleiben im Verlauf */
const KEEP_RUNS = 100;

export const runStore = {
  start(trigger: BackupRun['trigger'], targetType: BackupTargetType, actorId: string | null): number {
    const r = getDb()
      .prepare(`INSERT INTO backup_runs (started_at, status, trigger, target_type, actor_id) VALUES (?, 'running', ?, ?, ?)`)
      .run(new Date().toISOString(), trigger, targetType, actorId);
    return Number(r.lastInsertRowid);
  },

  finish(id: number, p: { status: 'ok' | 'failed'; fileName?: string | null; sizeBytes?: number | null; durationMs: number; files?: number | null; error?: string | null; warning?: string | null }) {
    getDb()
      .prepare(`UPDATE backup_runs SET finished_at = ?, status = ?, file_name = ?, size_bytes = ?, duration_ms = ?, files = ?, error = ?, warning = ? WHERE id = ?`)
      .run(new Date().toISOString(), p.status, p.fileName ?? null, p.sizeBytes ?? null, p.durationMs, p.files ?? null, p.error?.slice(0, 2000) ?? null, p.warning?.slice(0, 2000) ?? null, id);
    getDb().prepare(`DELETE FROM backup_runs WHERE id NOT IN (SELECT id FROM backup_runs ORDER BY id DESC LIMIT ?)`).run(KEEP_RUNS);
  },

  /** Nach einem Neustart: Läufe, die noch als „läuft“ markiert sind, sind abgebrochen */
  abortStale() {
    getDb()
      .prepare(`UPDATE backup_runs SET status = 'failed', finished_at = ?, error = 'Abgebrochen (Server wurde neu gestartet)' WHERE status = 'running'`)
      .run(new Date().toISOString());
  },

  history(limit = 20): BackupRun[] {
    return (getDb().prepare('SELECT * FROM backup_runs ORDER BY id DESC LIMIT ?').all(limit) as RunRow[]).map(toRun);
  },

  lastSuccess(): BackupRun | null {
    const r = getDb().prepare(`SELECT * FROM backup_runs WHERE status = 'ok' ORDER BY id DESC LIMIT 1`).get() as RunRow | undefined;
    return r ? toRun(r) : null;
  },
};
