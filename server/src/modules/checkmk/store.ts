/**
 * Checkmk-Instanzen (Sites; Administration: anlegen + Benutzern/Gruppen zuweisen) und persönliche Zugänge je Instanz
 * (Benutzername als „Token-ID“ + Automation-Secret) – siehe core/service-instances.ts. CHECKMK_URL legt beim ersten
 * Start eine Instanz „Standard“ für alle an.
 */
import { AppError } from '../../core/errors.js';
import { serviceInstances } from '../../core/service-instances.js';
import { CheckmkClient, normalizeCheckmkUrl } from './client.js';

export const checkmk = serviceInstances<CheckmkClient>({
  service: 'checkmk',
  label: 'Checkmk',
  errorPrefix: 'checkmk',
  secretLabel: 'Automation-Secret',
  settingsPath: 'Einstellungen → Checkmk',
  envUrl: 'CHECKMK_URL',
  needsTokenId: true,
  normalizeUrl: normalizeCheckmkUrl,
  makeClient: (url, secret, tokenId, restricted) => new CheckmkClient(url, tokenId ?? '', secret, restricted),
  verify: (c) => c.json('version'),
  /** Ohne Zugang: 401 bedeutet „API erreichbar“ */
  async probe(url, doFetch) {
    let res: Response;
    try {
      res = await doFetch(`${url}/check_mk/api/1.0/version`, { headers: { Accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      throw new AppError(502, 'checkmk_unreachable', `Checkmk nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) return 'API erreichbar – zum vollständigen Test einen eigenen Zugang unter „Einstellungen → Checkmk“ hinterlegen';
    if (res.ok) return 'API erreichbar';
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location') ?? '';
      throw new AppError(400, 'checkmk_redirect', `Weiterleitung (${res.status}${loc ? ` nach ${loc}` : ''}) – vorgeschalteter Login oder falsche Site?`);
    }
    if (res.status === 404) throw new AppError(400, 'checkmk_not_found', 'Unter dieser Adresse wurde keine Checkmk-Site gefunden (404) – Name der Site in der Adresse?');
    throw new AppError(400, 'checkmk_unexpected', `Unerwartete Antwort (${res.status}) – ist die Adresse korrekt?`);
  },
  // Kein Bestand aus früheren Versionen – die Tabelle gibt es nicht, die Übernahme legt nur CHECKMK_URL als Instanz an
  legacy: { table: 'checkmk_credentials', secretCol: 'secret_enc' },
  configOrder: 176,
});
