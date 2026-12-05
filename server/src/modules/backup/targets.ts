/** Sicherungsziele: lokales Verzeichnis, WebDAV, S3-kompatibel – gemeinsame Schnittstelle für Lauf, Liste und Test. */
import fs from 'node:fs';
import path from 'node:path';
import type { BackupConfig, BackupFile, BackupTargetType } from '@tellr/shared';
import { BadRequestError } from '../../core/errors.js';
import { S3Client } from './s3.js';
import { localDir, type BackupSecrets } from './store.js';
import { WebdavClient } from './webdav.js';

/** Dateinamen, die Tellr selbst erzeugt – nur solche werden beim Aufräumen gelöscht */
export const BACKUP_NAME_RE = /^tellr-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.tar\.gz\.enc$/;
const TEST_NAME = '.tellr-backup-test';

export function backupFileName(d = new Date()): string {
  return `tellr-backup-${d.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/:/g, '-')}.tar.gz.enc`;
}

export interface BackupTarget {
  type: BackupTargetType;
  /** Host/Port, zu dem verbunden wird (entfernte Ziele; die Freigabe interner Adressen gilt je Anfrage, siehe http.ts) */
  connect: { host: string; port: number } | null;
  /** Nur lokal: Verzeichnis, in das direkt geschrieben wird */
  dir?: string;
  list(): Promise<BackupFile[]>;
  remove(name: string): Promise<void>;
  /** Entfernte Ziele: fertige Datei hochladen */
  upload?(name: string, file: string, size: number, sha256: string, onBytes: (n: number) => void): Promise<void>;
  test(): Promise<string>;
}

function assertManagedName(name: string) {
  if (!BACKUP_NAME_RE.test(name) && name !== TEST_NAME) throw new Error(`Ungültiger Dateiname: ${name}`);
}

function httpUrl(value: string, label: string): string {
  let u: URL;
  try {
    u = new URL(value.trim());
  } catch {
    throw new BadRequestError(`${label}: ungültige Adresse`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BadRequestError(`${label}: nur http- und https-Adressen sind erlaubt`);
  if (u.username || u.password) throw new BadRequestError(`${label}: Zugangsdaten bitte nicht in die Adresse schreiben`);
  return u.toString();
}

const countMsg = (files: BackupFile[]) => {
  const n = files.filter((f) => BACKUP_NAME_RE.test(f.name)).length;
  return n === 1 ? '1 Sicherung vorhanden' : `${n} Sicherungen vorhanden`;
};

function localTarget(): BackupTarget {
  const dir = localDir();
  return {
    type: 'local',
    connect: null,
    dir,
    async list() {
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw err;
      }
      const out: BackupFile[] = [];
      for (const e of entries) {
        if (!e.isFile() || e.name.startsWith('.')) continue;
        try {
          const st = await fs.promises.stat(path.join(dir, e.name));
          out.push({ name: e.name, sizeBytes: st.size, modifiedAt: st.mtime.toISOString() });
        } catch {
          /* inzwischen entfernt */
        }
      }
      return out;
    },
    async remove(name) {
      assertManagedName(name);
      await fs.promises.rm(path.join(dir, name), { force: true });
    },
    async test() {
      await fs.promises.mkdir(dir, { recursive: true, mode: 0o700 });
      const probe = path.join(dir, TEST_NAME);
      await fs.promises.writeFile(probe, 'tellr', { mode: 0o600 });
      await fs.promises.rm(probe, { force: true });
      let free = '';
      try {
        const s = await fs.promises.statfs(dir);
        free = `, ${(Number(s.bavail) * Number(s.bsize) / 1024 ** 3).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB frei`;
      } catch {
        /* statfs nicht verfügbar */
      }
      return `Verzeichnis ${dir} ist beschreibbar${free} – ${countMsg(await this.list())}`;
    },
  };
}

function webdavTarget(cfg: BackupConfig, secrets: BackupSecrets): BackupTarget {
  if (!cfg.webdav.url.trim()) throw new BadRequestError('WebDAV: Adresse fehlt');
  if (!cfg.webdav.username.trim()) throw new BadRequestError('WebDAV: Benutzername fehlt');
  if (!secrets.webdavPassword) throw new BadRequestError('WebDAV: Passwort fehlt');
  const client = new WebdavClient(httpUrl(cfg.webdav.url, 'WebDAV'), cfg.webdav.username.trim(), secrets.webdavPassword);
  return {
    type: 'webdav',
    connect: client.connectHost(),
    list: () => client.list(),
    async remove(name) {
      assertManagedName(name);
      await client.remove(name);
    },
    async upload(name, file, size, _sha, onBytes) {
      await client.ensureFolder();
      await client.upload(name, file, size, onBytes);
    },
    async test() {
      await client.ensureFolder();
      await client.putSmall(TEST_NAME, 'tellr');
      await client.remove(TEST_NAME);
      return `WebDAV-Ordner erreichbar und beschreibbar – ${countMsg(await client.list())}`;
    },
  };
}

function s3Target(cfg: BackupConfig, secrets: BackupSecrets): BackupTarget {
  const s3 = cfg.s3;
  if (!s3.endpoint.trim()) throw new BadRequestError('S3: Endpunkt fehlt');
  if (!s3.bucket.trim()) throw new BadRequestError('S3: Bucket fehlt');
  if (!s3.accessKeyId.trim()) throw new BadRequestError('S3: Access Key fehlt');
  if (!secrets.s3SecretKey) throw new BadRequestError('S3: Secret Key fehlt');
  const client = new S3Client({ ...s3, endpoint: httpUrl(s3.endpoint, 'S3'), bucket: s3.bucket.trim(), accessKeyId: s3.accessKeyId.trim() }, secrets.s3SecretKey);
  return {
    type: 's3',
    connect: client.connectHost(),
    list: () => client.list(),
    async remove(name) {
      assertManagedName(name);
      await client.remove(name);
    },
    upload: (name, file, size, sha256, onBytes) => client.upload(name, file, size, sha256, onBytes),
    async test() {
      await client.list(1);
      await client.putSmall(TEST_NAME, 'tellr');
      await client.remove(TEST_NAME);
      return `Bucket erreichbar und beschreibbar – ${countMsg(await client.list())}`;
    },
  };
}

export function buildTarget(cfg: BackupConfig, secrets: BackupSecrets): BackupTarget {
  if (cfg.targetType === 'webdav') return webdavTarget(cfg, secrets);
  if (cfg.targetType === 's3') return s3Target(cfg, secrets);
  return localTarget();
}
