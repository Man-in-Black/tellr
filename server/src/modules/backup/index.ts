/**
 * Automatische Server-Sicherung (nur Super-Admins, Admin → Sicherung):
 *  - Zeitplan (aus/täglich/wöchentlich, Uhrzeit in Serverzeit), „Jetzt sichern“, Status und Verlauf
 *  - Inhalt: Datenbank-Abzug (better-sqlite3 db.backup()) + Datenverzeichnis (Uploads, Chat-Dateien, Schlüssel …)
 *  - Format: tar → gzip → AES-256-GCM in Blöcken, Schlüssel per scrypt aus der Passphrase (siehe format.ts)
 *  - Ziele: lokales Verzeichnis (DATA_DIR/backups bzw. BACKUP_DIR), WebDAV, S3-kompatibel; Aufbewahrung „letzte N“
 *  - Wiederherstellung bewusst nur offline per CLI: server/scripts/restore-backup.mjs
 */
import path from 'node:path';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { BackupConfig, BackupConfigView, BackupFile, BackupStatusView, BackupTestResult } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { byNet } from '../../core/ip.js';
import { AppError, BadRequestError } from '../../core/errors.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { requireAdmin } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { currentProgress, isRunning, startBackup } from './runner.js';
import { backupStore, localDir, migrations, runStore, type BackupSecrets } from './store.js';
import { BACKUP_NAME_RE, buildTarget } from './targets.js';

/** Grenze je Benutzer (nicht je IP) für die Admin-Routen */
const adminLimit = (max: number, key: string) => ({
  rateLimit: { max, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `${key}:${req.user?.id ?? byNet(req)}` },
});

const MIN_PASSPHRASE = 12;

const configSchema = z.object({
  schedule: z.enum(['off', 'daily', 'weekly']),
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Uhrzeit im Format HH:MM'),
  weekday: z.number().int().min(0).max(6),
  keep: z.number().int().min(0).max(1000),
  targetType: z.enum(['local', 'webdav', 's3']),
  webdav: z.object({ url: z.string().trim().max(2000), username: z.string().trim().max(500) }),
  s3: z.object({
    endpoint: z.string().trim().max(2000),
    region: z.string().trim().max(100).regex(/^[a-z0-9-]*$/i, 'Region: nur Buchstaben, Ziffern und Bindestriche'),
    bucket: z
      .string()
      .trim()
      .max(255)
      .regex(/^([a-z0-9][a-z0-9.\-_]{1,253}[a-z0-9])?$/i, 'Ungültiger Bucket-Name'),
    prefix: z
      .string()
      .trim()
      .max(500)
      .refine((p) => !p.split('/').some((s) => s === '..' || s === '.'), 'Präfix darf keine Pfadsegmente „.“/„..“ enthalten'),
    accessKeyId: z.string().trim().max(500),
    pathStyle: z.boolean(),
  }),
  passphrase: z.string().max(1024).optional(),
  webdavPassword: z.string().max(1024).optional(),
  s3SecretKey: z.string().max(1024).optional(),
});
type ConfigInput = z.infer<typeof configSchema>;

/* ───────────── Zeitplan ───────────── */

function parseTime(t: string): [number, number] {
  const [h, m] = t.split(':').map(Number);
  return [h ?? 0, m ?? 0];
}

/** Letzter Termin ≤ now (Serverzeit) oder null bei „aus“ */
export function latestSlot(cfg: BackupConfig, now = new Date()): Date | null {
  if (cfg.schedule === 'off') return null;
  const [h, m] = parseTime(cfg.time);
  const d = new Date(now);
  d.setHours(h, m, 0, 0);
  if (cfg.schedule === 'daily') {
    if (d > now) {
      d.setDate(d.getDate() - 1);
      d.setHours(h, m, 0, 0);
    }
    return d;
  }
  d.setDate(d.getDate() - ((d.getDay() - cfg.weekday + 7) % 7));
  d.setHours(h, m, 0, 0);
  if (d > now) {
    d.setDate(d.getDate() - 7);
    d.setHours(h, m, 0, 0);
  }
  return d;
}

function nextSlot(cfg: BackupConfig, now = new Date()): Date | null {
  const last = latestSlot(cfg, now);
  if (!last) return null;
  const [h, m] = parseTime(cfg.time);
  const d = new Date(last);
  d.setDate(d.getDate() + (cfg.schedule === 'daily' ? 1 : 7));
  d.setHours(h, m, 0, 0);
  return d;
}

/* ───────────── Hilfen ───────────── */

function view(): BackupConfigView {
  const cfg = backupStore.config();
  const secrets = backupStore.secrets();
  const dir = localDir();
  const rel = path.relative(config.dataDir, dir);
  return {
    ...cfg,
    hasPassphrase: !!secrets.passphrase,
    hasWebdavPassword: !!secrets.webdavPassword,
    hasS3Secret: !!secrets.s3SecretKey,
    localDir: dir,
    localDirInDataDir: !rel.startsWith('..') && !path.isAbsolute(rel),
    appSecretFromEnv: !!process.env.APP_SECRET,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || process.env.TZ || 'UTC',
    nextRun: nextSlot(cfg)?.toISOString() ?? null,
  };
}

const origin = (u: string) => {
  try {
    const x = new URL(u.trim());
    return `${x.protocol}//${x.host.toLowerCase()}`;
  } catch {
    return u.trim();
  }
};

/**
 * Geheimnisse für eine neue Konfiguration: neue Werte übernehmen, gespeicherte nur behalten, wenn sich das Ziel
 * (Server bzw. Benutzer/Access Key) nicht geändert hat – gespeicherte Zugangsdaten gehen nie an einen anderen Server.
 */
function mergeSecrets(b: ConfigInput, saved: BackupConfig, savedSecrets: BackupSecrets): BackupSecrets {
  const out: BackupSecrets = { ...savedSecrets };
  if (b.passphrase) out.passphrase = b.passphrase;
  const webdavSame = origin(b.webdav.url) === origin(saved.webdav.url) && b.webdav.username === saved.webdav.username;
  if (b.webdavPassword) out.webdavPassword = b.webdavPassword;
  else if (!webdavSame) delete out.webdavPassword;
  const s3Same = origin(b.s3.endpoint) === origin(saved.s3.endpoint) && b.s3.accessKeyId === saved.s3.accessKeyId && b.s3.bucket === saved.s3.bucket && b.s3.pathStyle === saved.s3.pathStyle;
  if (b.s3SecretKey) out.s3SecretKey = b.s3SecretKey;
  else if (!s3Same) delete out.s3SecretKey;
  return out;
}

function toConfig(b: ConfigInput): BackupConfig {
  return {
    schedule: b.schedule,
    time: b.time,
    weekday: b.weekday,
    keep: b.keep,
    targetType: b.targetType,
    webdav: { url: b.webdav.url, username: b.webdav.username },
    s3: { endpoint: b.s3.endpoint, region: b.s3.region || 'us-east-1', bucket: b.s3.bucket, prefix: b.s3.prefix, accessKeyId: b.s3.accessKeyId, pathStyle: b.s3.pathStyle },
  };
}

function checkPassphrase(p: string | undefined) {
  if (p !== undefined && p !== '' && [...p].length < MIN_PASSPHRASE) throw new BadRequestError(`Die Passphrase muss mindestens ${MIN_PASSPHRASE} Zeichen lang sein`);
}

/** Fehlende Zugangsdaten nach Zielwechsel verständlich melden */
function missingSecretHint(cfg: BackupConfig, secrets: BackupSecrets, saved: BackupConfig) {
  if (cfg.targetType === 'webdav' && !secrets.webdavPassword && saved.webdav.url) {
    throw new BadRequestError('WebDAV: Adresse oder Benutzer geändert – bitte das Passwort erneut eingeben');
  }
  if (cfg.targetType === 's3' && !secrets.s3SecretKey && saved.s3.endpoint) {
    throw new BadRequestError('S3: Endpunkt, Bucket oder Access Key geändert – bitte den Secret Key erneut eingeben');
  }
}

let ctxRef: ModuleContext | null = null;
let timer: NodeJS.Timeout | null = null;

function tick() {
  const ctx = ctxRef;
  if (!ctx || isRunning()) return;
  try {
    const cfg = backupStore.config();
    const slot = latestSlot(cfg);
    if (!slot) return;
    const last = backupStore.lastSlot();
    if (last && new Date(last) >= slot) return;
    // Termin als erledigt merken, bevor der Lauf startet – ein Fehler soll nicht jede Minute neu versucht werden
    backupStore.setLastSlot(slot.toISOString());
    startBackup(ctx, 'schedule', null);
  } catch (err) {
    const message = (err as Error).message;
    ctx.log.error({ err }, 'Geplante Server-Sicherung konnte nicht starten');
    audit.log('backup.run_failed', { actorId: null, details: { trigger: 'schedule', error: message.slice(0, 500) } });
  }
}

export default defineModule({
  id: 'backup',
  name: 'Server-Sicherung',
  description: 'Automatische, verschlüsselte Sicherung von Datenbank und Datenverzeichnis (lokal, WebDAV, S3)',
  migrations,

  routes(app) {
    // Alles nur für Super-Admins – schon vor dem Lesen des Bodys (Routenmuster des Moduls, nicht req.url)
    app.addHook('onRequest', async (req) => requireAdmin(req));

    app.get('/config', async (): Promise<BackupConfigView> => view());

    app.put('/config', { config: adminLimit(20, 'backup-config') }, async (req): Promise<BackupConfigView> => {
      const b = parse(configSchema, req.body);
      checkPassphrase(b.passphrase);
      const saved = backupStore.config();
      const savedSecrets = backupStore.secrets();
      const cfg = toConfig(b);
      const secrets = mergeSecrets(b, saved, savedSecrets);
      if (cfg.schedule !== 'off' && !secrets.passphrase) throw new BadRequestError('Für automatische Sicherungen zuerst eine Passphrase festlegen');
      missingSecretHint(cfg, secrets, saved);
      // Ziel vollständig? (wirft mit verständlicher Meldung)
      buildTarget(cfg, secrets);
      // Zeitplan geändert → der nächste Lauf ist der nächste künftige Termin (nicht sofort nachholen)
      const scheduleChanged = cfg.schedule !== saved.schedule || cfg.time !== saved.time || cfg.weekday !== saved.weekday;
      const lastSlot = scheduleChanged ? (latestSlot(cfg)?.toISOString() ?? null) : backupStore.lastSlot();
      backupStore.save(cfg, secrets, lastSlot);
      audit.log('backup.config_updated', {
        req,
        details: {
          schedule: cfg.schedule,
          time: cfg.time,
          weekday: cfg.weekday,
          keep: cfg.keep,
          targetType: cfg.targetType,
          ...(cfg.targetType === 'webdav' ? { webdavUrl: cfg.webdav.url, webdavUser: cfg.webdav.username } : {}),
          ...(cfg.targetType === 's3' ? { s3Endpoint: cfg.s3.endpoint, s3Bucket: cfg.s3.bucket, s3Prefix: cfg.s3.prefix } : {}),
          webdavPasswordChanged: !!b.webdavPassword,
          s3SecretChanged: !!b.s3SecretKey,
        },
      });
      if (b.passphrase && b.passphrase !== savedSecrets.passphrase) audit.log('backup.passphrase_changed', { req, details: { first: !savedSecrets.passphrase } });
      return view();
    });

    /** Verbindung zum (noch nicht gespeicherten) Ziel testen – gespeicherte Zugangsdaten nur für dasselbe Ziel */
    app.post('/test', { config: adminLimit(10, 'backup-test') }, async (req): Promise<BackupTestResult> => {
      const b = parse(configSchema, req.body);
      const saved = backupStore.config();
      const cfg = toConfig(b);
      const secrets = mergeSecrets(b, saved, backupStore.secrets());
      missingSecretHint(cfg, secrets, saved);
      const target = buildTarget(cfg, secrets);
      try {
        const message = await target.test();
        return { ok: true, message };
      } catch (err) {
        if (err instanceof AppError) throw err;
        return { ok: false, message: (err as Error).message };
      }
    });

    app.post('/run', { config: adminLimit(5, 'backup-run') }, async (req, reply) => {
      startBackup(ctxRef!, 'manual', req.user.id);
      audit.log('backup.run_started', { req });
      reply.code(202);
      return { started: true };
    });

    app.get('/status', async (): Promise<BackupStatusView> => {
      const history = runStore.history(20);
      return { running: isRunning(), progress: currentProgress(), lastRun: history[0] ?? null, lastSuccess: runStore.lastSuccess(), history };
    });

    /** Vorhandene Sicherungen am gespeicherten Ziel */
    app.get('/files', { config: adminLimit(30, 'backup-files') }, async (): Promise<BackupFile[]> => {
      const target = buildTarget(backupStore.config(), backupStore.secrets());
      try {
        const files = await target.list();
        return files.filter((f) => BACKUP_NAME_RE.test(f.name)).sort((a, b) => (a.name < b.name ? 1 : -1));
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(502, 'backup_target_unreachable', `Ziel nicht erreichbar: ${(err as Error).message}`);
      }
    });
  },

  init(ctx) {
    ctxRef = ctx;
    runStore.abortStale();
    timer = setInterval(tick, 60_000);
    timer.unref();
    // Kurz nach dem Start prüfen, ob ein Termin verpasst wurde (Server war aus) – dann einmal nachholen
    setTimeout(tick, 30_000).unref();
  },

  shutdown() {
    if (timer) clearInterval(timer);
    timer = null;
  },
});
