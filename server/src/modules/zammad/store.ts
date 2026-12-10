/**
 * Zammad-Instanzen (Administration: anlegen + Benutzern/Gruppen zuweisen) und persönliche Zugriffstokens je Instanz –
 * siehe core/service-instances.ts. ZAMMAD_URL legt beim ersten Start eine Instanz „Standard“ für alle an.
 */
import { AppError } from '../../core/errors.js';
import { serviceInstances } from '../../core/service-instances.js';
import { normalizeZammadUrl, ZammadClient } from './client.js';

export const zammad = serviceInstances<ZammadClient>({
  service: 'zammad',
  label: 'Zammad',
  errorPrefix: 'zammad',
  secretLabel: 'Zugriffstoken',
  settingsPath: 'Einstellungen → Zammad',
  envUrl: 'ZAMMAD_URL',
  normalizeUrl: normalizeZammadUrl,
  makeClient: (url, secret, _tokenId, restricted) => new ZammadClient(url, secret, restricted),
  verify: (c) => c.json('users/me'),
  /** Ohne Token: 401 bedeutet „API erreichbar“ */
  async probe(url, doFetch) {
    let res: Response;
    try {
      res = await doFetch(`${url}/api/v1/users/me`, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new AppError(502, 'zammad_unreachable', `Zammad nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) return 'API erreichbar – zum vollständigen Test einen eigenen Token unter „Einstellungen → Zammad“ hinterlegen';
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') ?? '';
      throw new AppError(400, 'zammad_redirect', `Weiterleitung (${res.status}${loc ? ` nach ${loc}` : ''}) – vorgeschalteter Login (z. B. SSO-Proxy) oder falsche URL?`);
    }
    if (res.status === 404) throw new AppError(400, 'zammad_not_found', 'Unter dieser Adresse wurde keine Zammad-API gefunden (404)');
    throw new AppError(400, 'zammad_unexpected', `Unerwartete Antwort (${res.status}) – ist die URL korrekt?`);
  },
  // Kein Bestand aus früheren Versionen – die Tabelle gibt es nicht, die Übernahme legt nur ZAMMAD_URL als Instanz an
  legacy: { table: 'zammad_credentials', secretCol: 'token_enc' },
  configOrder: 175,
});
