/**
 * Ein Sicherungslauf: konsistenter Abzug der SQLite-Datenbank (Online-Backup-API), dazu die Dateien des
 * Datenverzeichnisses, gestreamt als tar → gzip → verschlüsselt (format.ts) auf das Ziel. Danach werden alte
 * Sicherungen bis auf die letzten N entfernt.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import type { BackupProgress, BackupRun } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { getDb } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import type { ModuleContext } from '../../core/module.js';
import { pushStore } from '../notifications/push.js';
import { createEncryptStream, tarEnd, tarHeader, tarPadding } from './format.js';
import { backupStore, localDir, runStore, tmpDir } from './store.js';
import { BACKUP_NAME_RE, backupFileName, buildTarget, type BackupTarget } from './targets.js';

/* ───────────── Was gesichert wird ───────────── */

const DB_FILE = 'tellr.db';
/** Verzeichnisnamen mit temporären Daten/Caches (überall im Datenverzeichnis) */
const SKIP_DIRS = new Set(['tmp', 'temp', '.tmp', 'cache', '.cache', 'lost+found']);
/** Temporäre Dateien */
const SKIP_FILE = /(\.tmp|\.temp|\.part|\.partial|\.swp|~)$/i;
const SQLITE_EXT = /\.(db|sqlite|sqlite3)$/i;
const SQLITE_SIDE = ['-wal', '-shm', '-journal'];
const READ_CHUNK = 256 * 1024;

const isInside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

async function isSqlite(file: string): Promise<boolean> {
  try {
    const fh = await fs.promises.open(file, 'r');
    try {
      const buf = Buffer.alloc(16);
      await fh.read(buf, 0, 16, 0);
      return buf.toString('latin1') === 'SQLite format 3\0';
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

interface Counters {
  files: number;
  bytesRead: number;
  /** Dateien, die nicht gelesen werden konnten (fehlende Rechte o. Ä.) */
  unreadable: string[];
}

/** Eine Datei als tar-Eintrag – genau die beim Öffnen festgestellte Größe (wächst/schrumpft sie, bleibt das Archiv gültig) */
async function* fileEntry(name: string, file: string, counters: Counters, required = false): AsyncGenerator<Buffer> {
  let fh: fs.promises.FileHandle;
  try {
    fh = await fs.promises.open(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  } catch (err) {
    if (required) throw err;
    // Inzwischen entfernt → egal; nicht lesbar → im Lauf als Hinweis melden
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') counters.unreadable.push(name);
    return;
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) return;
    const size = st.size;
    yield tarHeader({ name, size, mode: st.mode, mtime: st.mtimeMs / 1000, type: 'file' });
    let pos = 0;
    while (pos < size) {
      const len = Math.min(READ_CHUNK, size - pos);
      const buf = Buffer.allocUnsafe(len);
      const { bytesRead } = await fh.read(buf, 0, len, pos);
      if (bytesRead <= 0) {
        // Datei ist geschrumpft → mit Nullen auffüllen
        yield Buffer.alloc(size - pos);
        break;
      }
      pos += bytesRead;
      counters.bytesRead += bytesRead;
      yield bytesRead === len ? buf : buf.subarray(0, bytesRead);
    }
    yield tarPadding(size);
    counters.files++;
  } finally {
    await fh.close();
  }
}

/** Datenverzeichnis rekursiv (ohne Datenbank, Sicherungs-/Arbeitsverzeichnis, temporäre Dateien, Symlinks) */
async function* walk(dir: string, rel: string, ctx: { skip: string[]; tmp: string; counters: Counters; log: ModuleContext['log'] }): AsyncGenerator<Buffer> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch (err) {
    ctx.log.warn({ err, dir }, 'Sicherung: Verzeichnis nicht lesbar');
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const root = rel === 'data';
  // Weitere SQLite-Datenbanken (z. B. von Modulen) ebenfalls konsistent abziehen statt roh zu kopieren
  const sqliteSnapshots = new Map<string, string>();
  const skipNames = new Set<string>(root ? [DB_FILE, ...SQLITE_SIDE.map((s) => DB_FILE + s)] : []);
  for (const e of entries) {
    if (!e.isFile() || !SQLITE_EXT.test(e.name) || skipNames.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (!(await isSqlite(full))) continue;
    const snap = path.join(ctx.tmp, `db-${crypto.randomBytes(6).toString('hex')}.sqlite`);
    try {
      const other = new Database(full, { readonly: true, fileMustExist: true });
      try {
        await other.backup(snap);
      } finally {
        other.close();
      }
      sqliteSnapshots.set(e.name, snap);
      for (const s of SQLITE_SIDE) skipNames.add(e.name + s);
    } catch (err) {
      ctx.log.warn({ err, file: full }, 'Sicherung: Datenbank-Abzug fehlgeschlagen – Datei wird roh kopiert');
    }
  }
  for (const e of entries) {
    if (skipNames.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (ctx.skip.some((s) => isInside(full, s))) continue;
    const name = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name.toLowerCase())) continue;
      try {
        const st = await fs.promises.lstat(full);
        yield tarHeader({ name, size: 0, mode: st.mode, mtime: st.mtimeMs / 1000, type: 'dir' });
      } catch {
        continue;
      }
      yield* walk(full, name, ctx);
    } else if (e.isFile()) {
      if (SKIP_FILE.test(e.name)) continue;
      const snap = sqliteSnapshots.get(e.name);
      if (snap) {
        // Rechte der Originaldatei übernehmen
        try {
          const st = await fs.promises.stat(full);
          await fs.promises.chmod(snap, st.mode & 0o777);
        } catch {
          /* egal */
        }
        yield* fileEntry(name, snap, ctx.counters);
        await fs.promises.rm(snap, { force: true });
      } else {
        yield* fileEntry(name, full, ctx.counters);
      }
    }
    // Symlinks, Sockets, Geräte … werden übersprungen
  }
}

async function* archive(dbSnapshot: string, counters: Counters, log: ModuleContext['log']): AsyncGenerator<Buffer> {
  const manifest = Buffer.from(
    JSON.stringify(
      {
        format: 'tellr-backup',
        formatVersion: 1,
        app: config.appName,
        version: config.version,
        createdAt: new Date().toISOString(),
        host: os.hostname(),
        appSecretIncluded: !process.env.APP_SECRET,
        layout: 'data/ = Inhalt des Datenverzeichnisses (DATA_DIR), data/tellr.db = Datenbank-Abzug',
      },
      null,
      2,
    ),
  );
  const now = Date.now() / 1000;
  yield tarHeader({ name: 'tellr-backup.json', size: manifest.length, mode: 0o644, mtime: now, type: 'file' });
  yield manifest;
  yield tarPadding(manifest.length);
  yield tarHeader({ name: 'data', size: 0, mode: 0o700, mtime: now, type: 'dir' });
  yield* fileEntry(`data/${DB_FILE}`, dbSnapshot, counters, true);
  await fs.promises.rm(dbSnapshot, { force: true });
  const skip = [tmpDir(), localDir()];
  yield* walk(config.dataDir, 'data', { skip, tmp: tmpDir(), counters, log });
  yield tarEnd();
}

/* ───────────── Lauf ───────────── */

let current: { progress: BackupProgress } | null = null;

export function isRunning(): boolean {
  return !!current;
}

export function currentProgress(): BackupProgress | null {
  return current ? { ...current.progress } : null;
}

async function notifyAdmins(ctx: ModuleContext, message: string) {
  if (!ctx.registry.modules.some((m) => m.id === 'notifications')) return;
  const admins = getDb().prepare('SELECT id FROM users WHERE is_admin = 1 AND disabled = 0').all() as { id: string }[];
  for (const a of admins) {
    try {
      if (!pushStore.hasSubscriptions(a.id)) continue;
      await pushStore.send(a.id, { title: 'Server-Sicherung fehlgeschlagen', body: message.slice(0, 300), url: '/admin/server-backup', tag: 'backup-failed', requireInteraction: true });
    } catch (err) {
      ctx.log.debug({ err }, 'Sicherung: Benachrichtigung fehlgeschlagen');
    }
  }
}

/** Startet einen Lauf im Hintergrund. Wirft sofort, wenn schon einer läuft oder die Einstellungen unvollständig sind. */
export function startBackup(ctx: ModuleContext, trigger: BackupRun['trigger'], actorId: string | null): void {
  if (current) throw new AppError(409, 'backup_running', 'Es läuft bereits eine Sicherung');
  const cfg = backupStore.config();
  const secrets = backupStore.secrets();
  if (!secrets.passphrase) throw new AppError(400, 'backup_no_passphrase', 'Zuerst eine Passphrase für die Verschlüsselung festlegen');
  const target = buildTarget(cfg, secrets);
  current = { progress: { phase: 'database', files: 0, bytesRead: 0, bytesWritten: 0, bytesUploaded: 0 } };
  const runId = runStore.start(trigger, cfg.targetType, actorId);
  void execute(ctx, runId, target, cfg.keep, secrets.passphrase, trigger, actorId).finally(() => {
    current = null;
  });
}

async function execute(ctx: ModuleContext, runId: number, target: BackupTarget, keep: number, passphrase: string, trigger: BackupRun['trigger'], actorId: string | null) {
  const started = Date.now();
  const progress = current!.progress;
  const counters: Counters = { files: 0, bytesRead: 0, unreadable: [] };
  const name = backupFileName(new Date(started));
  const tmp = tmpDir();
  let outFile = '';
  let partFile = '';
  try {
    await (async () => {
      await fs.promises.rm(tmp, { recursive: true, force: true });
      await fs.promises.mkdir(tmp, { recursive: true, mode: 0o700 });

      // 1. Datenbank konsistent abziehen (läuft im Betrieb, Schreibzugriffe werden berücksichtigt)
      const dbSnapshot = path.join(tmp, DB_FILE);
      await getDb().backup(dbSnapshot);

      // 2. Archiv erzeugen: lokal direkt ins Zielverzeichnis, sonst als Zwischendatei
      if (target.dir) {
        await fs.promises.mkdir(target.dir, { recursive: true, mode: 0o700 });
        // Reste abgebrochener Läufe (Server-Neustart während des Schreibens) entfernen
        for (const f of await fs.promises.readdir(target.dir)) {
          if (/^\.tellr-backup-.*\.part$/.test(f)) await fs.promises.rm(path.join(target.dir, f), { force: true });
        }
        partFile = path.join(target.dir, `.${name}.part`);
        outFile = path.join(target.dir, name);
      } else {
        partFile = path.join(tmp, name);
        outFile = partFile;
      }
      progress.phase = 'files';
      const hash = crypto.createHash('sha256');
      const meter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          hash.update(chunk);
          progress.bytesWritten += chunk.length;
          progress.files = counters.files;
          progress.bytesRead = counters.bytesRead;
          cb(null, chunk);
        },
      });
      await pipeline(
        Readable.from(archive(dbSnapshot, counters, ctx.log), { objectMode: false, highWaterMark: 1024 * 1024 }),
        zlib.createGzip({ level: 6 }),
        await createEncryptStream(passphrase),
        meter,
        fs.createWriteStream(partFile, { mode: 0o600 }),
      );
      progress.files = counters.files;
      progress.bytesRead = counters.bytesRead;
      const size = progress.bytesWritten;
      const sha256 = hash.digest('hex');

      // 3. Ablegen
      if (target.dir) {
        await fs.promises.rename(partFile, outFile);
        partFile = '';
      } else if (target.upload) {
        progress.phase = 'upload';
        await target.upload(name, partFile, size, sha256, (n) => (progress.bytesUploaded += n));
        await fs.promises.rm(partFile, { force: true });
        partFile = '';
      }

      // 4. Aufräumen: nur von Tellr erzeugte Sicherungen, die neueste (diese) bleibt immer
      progress.phase = 'cleanup';
      const warnings: string[] = [];
      if (counters.unreadable.length) {
        const n = counters.unreadable.length;
        warnings.push(`${n} ${n === 1 ? 'Datei war' : 'Dateien waren'} nicht lesbar und fehlen: ${counters.unreadable.slice(0, 5).join(', ')}${n > 5 ? ' …' : ''}`);
      }
      if (keep > 0) {
        try {
          const files = (await target.list()).filter((f) => BACKUP_NAME_RE.test(f.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
          const old = files.filter((f) => f.name !== name).slice(Math.max(0, keep - 1));
          for (const f of old) await target.remove(f.name);
          if (old.length) audit.log('backup.pruned', { actorId: null, details: { removed: old.map((f) => f.name) } });
        } catch (err) {
          warnings.push(`Alte Sicherungen konnten nicht entfernt werden: ${(err as Error).message}`);
        }
      }

      const warning = warnings.join(' · ') || null;
      const durationMs = Date.now() - started;
      runStore.finish(runId, { status: 'ok', fileName: name, sizeBytes: size, durationMs, files: counters.files, warning });
      audit.log('backup.run_succeeded', { actorId, details: { trigger, target: target.type, file: name, sizeBytes: size, files: counters.files, durationMs, warning } });
      ctx.log.info({ file: name, size, files: counters.files, durationMs }, 'Server-Sicherung erstellt');
    })();
  } catch (err) {
    const message = (err as Error).message || String(err);
    if (partFile) await fs.promises.rm(partFile, { force: true }).catch(() => undefined);
    runStore.finish(runId, { status: 'failed', durationMs: Date.now() - started, files: counters.files, error: message });
    audit.log('backup.run_failed', { actorId, details: { trigger, target: target.type, error: message.slice(0, 500) } });
    ctx.log.error({ err }, 'Server-Sicherung fehlgeschlagen');
    await notifyAdmins(ctx, message);
  } finally {
    await fs.promises.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}
