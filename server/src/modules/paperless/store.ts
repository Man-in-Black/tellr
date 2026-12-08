/**
 * Paperless-Instanzen (Administration: anlegen + Benutzern/Gruppen zuweisen) und persönliche API-Tokens je Instanz –
 * siehe core/service-instances.ts. Die Tabelle paperless_credentials ist nur noch Quelle der einmaligen Übernahme.
 */
import { AppError } from '../../core/errors.js';
import { serviceInstances } from '../../core/service-instances.js';
import { normalizePaperlessUrl, PaperlessClient } from './client.js';

export const migrations = [
  {
    id: 'paperless-001',
    sql: `
      CREATE TABLE paperless_credentials (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        base_url TEXT,
        token_enc TEXT NOT NULL,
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
    id: 'paperless-002-token-url',
    sql: `
      ALTER TABLE paperless_credentials ADD COLUMN token_url TEXT;
      UPDATE paperless_credentials SET token_url = base_url WHERE base_url IS NOT NULL AND base_url != '';
      UPDATE paperless_credentials SET token_url = (
        SELECT NULLIF(json_extract(value_json, '$.baseUrl'), '') FROM kv WHERE scope = 'paperless' AND key = 'admin'
      ) WHERE token_url IS NULL;
    `,
  },
];

export const paperless = serviceInstances<PaperlessClient>({
  service: 'paperless',
  label: 'Paperless',
  errorPrefix: 'paperless',
  secretLabel: 'API-Token',
  settingsPath: 'Einstellungen → Paperless',
  envUrl: 'PAPERLESS_URL',
  normalizeUrl: normalizePaperlessUrl,
  makeClient: (url, secret, _tokenId, restricted) => new PaperlessClient(url, secret, restricted),
  verify: (c) => c.json('statistics/'),
  /** Ohne Token: 401/403 bedeutet „API erreichbar“. Nicht /api/ selbst abfragen – neuere Versionen leiten dort auf die API-Doku um. */
  async probe(url, doFetch) {
    let res: Response;
    try {
      res = await doFetch(`${url}/api/statistics/`, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new AppError(502, 'paperless_unreachable', `Paperless nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) return 'API erreichbar – zum vollständigen Test einen eigenen Token unter „Einstellungen → Paperless“ hinterlegen';
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') ?? '';
      throw new AppError(400, 'paperless_redirect', `Weiterleitung (${res.status}${loc ? ` nach ${loc}` : ''}) – vorgeschalteter Login (z. B. SSO-Proxy) oder falsche URL?`);
    }
    if (res.status === 404) throw new AppError(400, 'paperless_not_found', 'Unter dieser Adresse wurde keine Paperless-API gefunden (404)');
    throw new AppError(400, 'paperless_unexpected', `Unerwartete Antwort (${res.status}) – ist die URL korrekt?`);
  },
  legacy: { table: 'paperless_credentials', secretCol: 'token_enc' },
  configOrder: 170,
});
