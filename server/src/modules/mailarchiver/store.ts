/**
 * Mail-Archiver-Instanzen (Administration: anlegen + Benutzern/Gruppen zuweisen) und persönliche API-Schlüssel je
 * Instanz – siehe core/service-instances.ts. Die Tabelle mailarchiver_credentials ist nur noch Quelle der Übernahme.
 */
import { AppError } from '../../core/errors.js';
import { serviceInstances } from '../../core/service-instances.js';
import { ArchiverClient, normalizeArchiverUrl } from './client.js';

export const migrations = [
  {
    id: 'mailarchiver-001',
    sql: `
      CREATE TABLE mailarchiver_credentials (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        base_url TEXT,
        api_key_enc TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
  {
    /*
     * Gespeicherte Zugangsdaten an die Adresse binden, für die sie eingegeben wurden (token_url). Ohne Bindung
     * würde ein gespeicherter Schlüssel nach einer Änderung der Admin-URL an den neuen Server geschickt.
     * Bestand: eigene Adresse übernehmen, sonst trägt init() einmalig die aktuelle Admin-URL ein.
     */
    id: 'mailarchiver-002-token-url',
    sql: `
      ALTER TABLE mailarchiver_credentials ADD COLUMN token_url TEXT;
      UPDATE mailarchiver_credentials SET token_url = base_url WHERE base_url IS NOT NULL AND base_url != '';
      UPDATE mailarchiver_credentials SET token_url = (
        SELECT NULLIF(json_extract(value_json, '$.baseUrl'), '') FROM kv WHERE scope = 'mailarchiver' AND key = 'admin'
      ) WHERE token_url IS NULL;
    `,
  },
];

export const archiver = serviceInstances<ArchiverClient>({
  service: 'mailarchiver',
  label: 'Mail-Archiver',
  errorPrefix: 'archiver',
  secretLabel: 'API-Schlüssel',
  settingsPath: 'Einstellungen → Mail-Archiv',
  envUrl: 'MAILARCHIVER_URL',
  normalizeUrl: normalizeArchiverUrl,
  hint: (s) => `${s.slice(0, 6)}…${s.slice(-4)}`,
  makeClient: (url, secret, _tokenId, restricted) => new ArchiverClient(url, secret, restricted),
  verify: (c) => c.json('stats'),
  /** Ohne Schlüssel: 401 bedeutet „API erreichbar und aktiv“ */
  async probe(url, doFetch) {
    let res: Response;
    try {
      res = await doFetch(`${url}/api/v1/accounts`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new AppError(502, 'archiver_unreachable', `Mail-Archiver nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.status === 401) return 'API erreichbar – zum vollständigen Test einen eigenen Schlüssel unter „Einstellungen → Mail-Archiv“ hinterlegen';
    if (res.status >= 300 && res.status < 400) throw new AppError(400, 'archiver_redirect', `Weiterleitung (${res.status}) – vorgeschalteter Login oder falsche URL?`);
    if (res.status === 404) throw new AppError(400, 'archiver_api_disabled', 'API nicht gefunden – im Mail-Archiver Api__Enabled=true setzen');
    throw new AppError(400, 'archiver_unexpected', `Unerwartete Antwort (${res.status}) – ist die URL korrekt?`);
  },
  legacy: { table: 'mailarchiver_credentials', secretCol: 'api_key_enc' },
  configOrder: 130,
});
