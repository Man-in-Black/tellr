/**
 * BookStack-Instanzen (Administration: anlegen + Benutzern/Gruppen zuweisen) und persönliche API-Tokens (ID + Secret)
 * je Instanz – siehe core/service-instances.ts. Die Tabelle bookstack_credentials ist nur noch Quelle der Übernahme.
 */
import { AppError } from '../../core/errors.js';
import { serviceInstances } from '../../core/service-instances.js';
import { BookStackClient, normalizeBookStackUrl } from './client.js';

export const migrations = [
  {
    id: 'bookstack-001',
    sql: `
      CREATE TABLE bookstack_credentials (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        base_url TEXT,
        token_id TEXT NOT NULL,
        secret_enc TEXT NOT NULL,
        token_url TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
    `,
  },
];

export const bookstack = serviceInstances<BookStackClient>({
  service: 'bookstack',
  label: 'BookStack',
  errorPrefix: 'bookstack',
  secretLabel: 'API-Token',
  settingsPath: 'Einstellungen → BookStack',
  envUrl: 'BOOKSTACK_URL',
  needsTokenId: true,
  normalizeUrl: normalizeBookStackUrl,
  makeClient: (url, secret, tokenId, restricted) => new BookStackClient(url, `${tokenId ?? ''}:${secret}`, restricted),
  verify: (c) => c.json('books', { count: 1 }),
  /** Ohne Token: 401/403 bedeutet „API erreichbar“ */
  async probe(url, doFetch) {
    let res: Response;
    try {
      res = await doFetch(`${url}/api/books?count=1`, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new AppError(502, 'bookstack_unreachable', `BookStack nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) return 'API erreichbar – zum vollständigen Test einen eigenen Token unter „Einstellungen → BookStack“ hinterlegen';
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') ?? '';
      throw new AppError(400, 'bookstack_redirect', `Weiterleitung (${res.status}${loc ? ` nach ${loc}` : ''}) – vorgeschalteter Login (z. B. SSO-Proxy) oder falsche URL?`);
    }
    if (res.status === 404) throw new AppError(400, 'bookstack_not_found', 'Unter dieser Adresse wurde keine BookStack-API gefunden (404)');
    throw new AppError(400, 'bookstack_unexpected', `Unerwartete Antwort (${res.status}) – ist die URL korrekt?`);
  },
  legacy: { table: 'bookstack_credentials', secretCol: 'secret_enc', tokenIdCol: 'token_id' },
  configOrder: 175,
});
