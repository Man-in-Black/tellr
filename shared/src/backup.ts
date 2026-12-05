/**
 * Automatische Server-Sicherung (nur Super-Admins): Datenbank + Datenverzeichnis als verschlüsseltes
 * tar.gz auf ein lokales Verzeichnis, WebDAV oder S3-kompatiblen Speicher.
 */

export type BackupSchedule = 'off' | 'daily' | 'weekly';
export type BackupTargetType = 'local' | 'webdav' | 's3';

export interface BackupWebdavTarget {
  /** Ordner-URL, z. B. https://cloud.example.com/remote.php/dav/files/admin/Sicherungen/tellr */
  url: string;
  username: string;
}

export interface BackupS3Target {
  /** Endpunkt, z. B. https://s3.eu-central-1.amazonaws.com oder http://minio:9000 */
  endpoint: string;
  region: string;
  bucket: string;
  /** Präfix (Unterordner) im Bucket, z. B. tellr/ */
  prefix: string;
  accessKeyId: string;
  /** Pfad-Stil (https://host/bucket/key) statt virtueller Hosts (https://bucket.host/key) – z. B. für MinIO */
  pathStyle: boolean;
}

export interface BackupConfig {
  schedule: BackupSchedule;
  /** Uhrzeit HH:MM (Serverzeit) */
  time: string;
  /** Wochentag bei wöchentlicher Sicherung (0 = Sonntag … 6 = Samstag) */
  weekday: number;
  /** Letzte N Sicherungen am Ziel behalten (0 = alle behalten) */
  keep: number;
  targetType: BackupTargetType;
  webdav: BackupWebdavTarget;
  s3: BackupS3Target;
}

export interface BackupConfigView extends BackupConfig {
  hasPassphrase: boolean;
  hasWebdavPassword: boolean;
  hasS3Secret: boolean;
  /** Verzeichnis des lokalen Ziels (DATA_DIR/backups oder BACKUP_DIR) */
  localDir: string;
  /** Lokales Ziel liegt im Datenverzeichnis (Sicherung auf demselben Datenträger) */
  localDirInDataDir: boolean;
  /** APP_SECRET kommt aus der Umgebung und ist daher NICHT in der Sicherung enthalten */
  appSecretFromEnv: boolean;
  /** Zeitzone des Servers (für den Zeitplan) */
  timezone: string;
  /** Nächster geplanter Lauf (ISO) oder null */
  nextRun: string | null;
}

/** Änderung der Einstellungen – leere Geheimnisse = unverändert lassen */
export interface BackupConfigInput extends BackupConfig {
  passphrase?: string;
  webdavPassword?: string;
  s3SecretKey?: string;
}

export type BackupRunStatus = 'running' | 'ok' | 'failed';

export interface BackupRun {
  id: number;
  startedAt: string;
  finishedAt: string | null;
  status: BackupRunStatus;
  trigger: 'manual' | 'schedule';
  targetType: BackupTargetType;
  fileName: string | null;
  sizeBytes: number | null;
  durationMs: number | null;
  files: number | null;
  error: string | null;
  /** Hinweis bei erfolgreichem Lauf (z. B. Aufräumen alter Sicherungen fehlgeschlagen) */
  warning: string | null;
}

export interface BackupProgress {
  phase: 'database' | 'files' | 'upload' | 'cleanup';
  files: number;
  /** Bereits gelesene Rohdaten (unkomprimiert) */
  bytesRead: number;
  /** Bereits geschriebene verschlüsselte Bytes */
  bytesWritten: number;
  /** Hochgeladene Bytes (bei entfernten Zielen) */
  bytesUploaded: number;
}

export interface BackupStatusView {
  running: boolean;
  progress: BackupProgress | null;
  lastRun: BackupRun | null;
  lastSuccess: BackupRun | null;
  history: BackupRun[];
}

export interface BackupFile {
  name: string;
  sizeBytes: number | null;
  modifiedAt: string | null;
}

export interface BackupTestResult {
  ok: boolean;
  message: string;
}
