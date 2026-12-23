/**
 * Client für die REST-API von Checkmk (ab 2.1, https://docs.checkmk.com/latest/de/rest_api.html).
 * Basisadresse ist die Site, z. B. https://monitoring.example.com/meinesite – die API liegt unter
 * /check_mk/api/1.0. Anmeldung: `Authorization: Bearer <Benutzer> <Secret>` (Automationsbenutzer bzw. Benutzer
 * mit Automation-Secret). Es gelten die Rechte dieses Benutzers in Checkmk (sichtbare Hosts, Quittieren …).
 */
import { boundedJson } from '../../core/bounded-json.js';
import { AppError, BadRequestError, HttpError } from '../../core/errors.js';
import { safeFetch } from '../../core/safe-fetch.js';

/** Site-Adresse ohne /check_mk/… (so wie sie aus der Adresszeile kopiert wird) */
export function normalizeCheckmkUrl(v: string): string {
  let s = (v ?? '').trim();
  if (!s) throw new BadRequestError('Adresse der Checkmk-Site fehlt');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new BadRequestError('Adresse der Checkmk-Site ist ungültig');
  }
  const path = u.pathname.replace(/\/check_mk(\/.*)?$/i, '').replace(/\/+$/, '');
  if (!path || path === '/') throw new BadRequestError('Bitte die Adresse mit dem Namen der Site angeben, z. B. https://monitoring.example.com/meinesite');
  return `${u.protocol}//${u.host}${path}`;
}

/** Lesbare Fehlermeldung aus einer Checkmk-Antwort ({ title, detail, fields }) */
function checkmkDetail(text: string): string {
  try {
    const p = JSON.parse(text) as Record<string, unknown>;
    const parts = [p.title, p.detail].filter((x): x is string => typeof x === 'string' && !!x);
    if (p.fields && typeof p.fields === 'object') parts.push(JSON.stringify(p.fields).slice(0, 200));
    if (parts.length) return parts.join(' – ');
  } catch {
    /* kein JSON */
  }
  return text.replace(/<[^<>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

type Query = Record<string, string | number | boolean | string[] | undefined | null>;

/** Eigene bzw. delegierte Adressen: reicht für über 10 000 Hosts */
const MAX_JSON_BYTES = 10 * 1024 * 1024;

export class CheckmkClient {
  /** restricted: Adresse stammt vom Benutzer bzw. einer delegierten Rolle → nur erlaubte Ziele, keine Antwortinhalte in Fehlern */
  constructor(
    readonly baseUrl: string,
    private user: string,
    private secret: string,
    private restricted = false,
  ) {}

  private url(path: string, query?: Query) {
    const u = new URL(`${this.baseUrl}/check_mk/api/1.0/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) for (const x of v) u.searchParams.append(k, x);
      else u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  /** Ansicht eines Hosts bzw. Services in der Checkmk-Oberfläche */
  viewUrl(host: string, service?: string | null) {
    const q = new URLSearchParams({ view_name: service ? 'service' : 'host', host });
    if (service) q.set('service', service);
    return `${this.baseUrl}/check_mk/view.py?${q.toString()}`;
  }

  async fetch(path: string, opts: { query?: Query; method?: string; json?: unknown; timeoutMs?: number } = {}): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.user} ${this.secret}`, Accept: 'application/json' };
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    let res: Response;
    try {
      const init = { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' as const, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) };
      res = this.restricted ? await safeFetch(this.url(path, opts.query), { ...init, maxBytes: MAX_JSON_BYTES }) : await fetch(this.url(path, opts.query), init);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'checkmk_unreachable', `Checkmk nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.ok) return res;

    const text = await res.text().catch(() => '');
    const detail = this.restricted ? '' : checkmkDetail(text);
    if (res.status >= 300 && res.status < 400) {
      throw new AppError(400, 'checkmk_redirect', 'Checkmk leitet um – ist die Adresse der Site korrekt (z. B. https://monitoring.example.com/meinesite)?');
    }
    switch (res.status) {
      case 401:
        // Bewusst kein 401 (würde im Frontend als „abgemeldet“ gewertet)
        throw new AppError(400, 'checkmk_auth', 'Checkmk: Benutzername oder Automation-Secret ungültig');
      case 403:
        throw new AppError(403, 'checkmk_forbidden', `Checkmk: keine Berechtigung${detail ? ` – ${detail}` : ''}`);
      case 404:
        throw new AppError(404, 'not_found', `Checkmk: nicht gefunden${detail ? ` – ${detail}` : ''}`);
      case 429:
        throw new AppError(429, 'rate_limited', 'Checkmk: Anfragelimit erreicht – bitte einen Moment warten');
      case 400:
      case 422:
        throw new BadRequestError(`Checkmk: ${detail || 'ungültige Anfrage'}`);
      default:
        throw new HttpError(res.status, `Checkmk-Fehler ${res.status}${detail ? `: ${detail}` : ''}`);
    }
  }

  async json<T>(path: string, query?: Query, timeoutMs?: number): Promise<T> {
    const res = await this.fetch(path, { query, timeoutMs });
    return this.restricted ? boundedJson<T>(res, 'Checkmk') : ((await res.json()) as T);
  }

  /** Aktion ohne Rückgabe (Checkmk antwortet mit 204) */
  async action(path: string, json: unknown): Promise<void> {
    await this.fetch(path, { method: 'POST', json, timeoutMs: 30_000 });
  }
}
