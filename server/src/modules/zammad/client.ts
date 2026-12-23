/**
 * Client für die REST-API von Zammad (https://docs.zammad.org/en/latest/api/intro.html).
 * Authentifizierung: `Authorization: Token token=…` (persönlicher Zugriffstoken je Benutzer, in Zammad unter
 * „Profil → Token-Zugriff“, Berechtigung „ticket.agent“ bzw. „ticket.customer“). Fehler kommen als
 * JSON `{ error, error_human }`.
 */
import { config } from '../../config.js';
import { boundedJson } from '../../core/bounded-json.js';
import { AppError, BadRequestError, HttpError } from '../../core/errors.js';
import { safeFetch } from '../../core/safe-fetch.js';
import { filenameFromDisposition } from '../paperless/client.js';

export function normalizeZammadUrl(v: string): string {
  let s = (v ?? '').trim();
  if (!s) throw new BadRequestError('URL von Zammad fehlt');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    // Ohne /api/v1 und ohne Hash-Route (#dashboard …), wie sie aus der Adresszeile kopiert wird
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/api(\/v1)?\/?$/i, '').replace(/(?<!\/)\/+$/, '')}`;
  } catch {
    throw new BadRequestError('URL von Zammad ist ungültig');
  }
}

/** Lesbare Fehlermeldung aus einer Zammad-Antwort */
function zammadDetail(text: string): string {
  try {
    const p = JSON.parse(text) as unknown;
    if (p && typeof p === 'object') {
      const o = p as Record<string, unknown>;
      const msg = o.error_human ?? o.error ?? o.message;
      if (typeof msg === 'string') return msg;
    }
  } catch {
    /* kein JSON */
  }
  return text.replace(/<[^<>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

type Query = Record<string, string | number | boolean | string[] | undefined | null>;

/** Obergrenze für JSON-Antworten einer benutzerdefinierten Adresse (Ticketverläufe können groß werden) */
const MAX_JSON_BYTES = 20 * 1024 * 1024;
const MAX_BINARY_BYTES = () => Math.max(100, config.uploadMaxMb * 2) * 1024 * 1024;

export class ZammadClient {
  /** restricted: URL stammt vom Benutzer (eigene Adresse) → nur erlaubte Ziele, keine Antwortinhalte in Fehlern */
  constructor(
    readonly baseUrl: string,
    private token: string,
    private restricted = false,
  ) {}

  private url(path: string, query?: Query) {
    const u = new URL(`${this.baseUrl}/api/v1/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v === undefined || v === null || v === '') continue;
      if (Array.isArray(v)) for (const x of v) u.searchParams.append(`${k}[]`, x);
      else u.searchParams.set(k, String(v));
    }
    return u.toString();
  }

  /** Ticket in der Zammad-Oberfläche */
  ticketUrl(id: number | string) {
    return `${this.baseUrl}/#ticket/zoom/${id}`;
  }

  async fetch(path: string, opts: { query?: Query; method?: string; json?: unknown; timeoutMs?: number; maxBytes?: number } = {}): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Token token=${this.token}`, Accept: 'application/json, */*' };
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    }
    let res: Response;
    try {
      const init = { method: opts.method ?? (body ? 'POST' : 'GET'), headers, body, redirect: 'manual' as const, signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000) };
      res = this.restricted
        ? await safeFetch(this.url(path, opts.query), { ...init, maxBytes: opts.maxBytes ?? MAX_JSON_BYTES })
        : await fetch(this.url(path, opts.query), init);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'zammad_unreachable', `Zammad nicht erreichbar: ${(err as Error).message}`);
    }
    if (res.ok) return res;

    const text = await res.text().catch(() => '');
    const detail = this.restricted ? '' : zammadDetail(text);
    if (res.status >= 300 && res.status < 400) {
      throw new AppError(400, 'zammad_redirect', 'Zammad leitet auf eine Anmeldeseite um – ist die URL korrekt (ohne /api)?');
    }
    switch (res.status) {
      case 401:
        // Bewusst kein 401 (würde im Frontend als „abgemeldet“ gewertet)
        throw new AppError(400, 'zammad_auth', 'Zammad: Zugriffstoken ungültig oder widerrufen');
      case 403:
        throw new AppError(403, 'zammad_forbidden', `Zammad: keine Berechtigung${detail ? ` – ${detail}` : ''}`);
      case 404:
        throw new AppError(404, 'not_found', `Zammad: nicht gefunden${detail ? ` – ${detail}` : ''}`);
      case 429:
        throw new AppError(429, 'rate_limited', 'Zammad: Anfragelimit erreicht – bitte einen Moment warten');
      case 400:
      case 422:
        throw new BadRequestError(`Zammad: ${detail || 'ungültige Anfrage'}`);
      default:
        throw new HttpError(res.status, `Zammad-Fehler ${res.status}${detail ? `: ${detail}` : ''}`);
    }
  }

  async json<T>(path: string, query?: Query, timeoutMs?: number): Promise<T> {
    const res = await this.fetch(path, { query, timeoutMs });
    return this.restricted ? boundedJson<T>(res, 'Zammad') : ((await res.json()) as T);
  }

  async send<T>(method: 'POST' | 'PUT', path: string, json: unknown, timeoutMs?: number): Promise<T> {
    const res = await this.fetch(path, { method, json, timeoutMs });
    return this.restricted ? boundedJson<T>(res, 'Zammad') : ((await res.json()) as T);
  }

  async binary(path: string, query?: Query): Promise<{ data: Buffer; contentType: string; filename?: string }> {
    const res = await this.fetch(path, { query, timeoutMs: 120_000, maxBytes: MAX_BINARY_BYTES() });
    return {
      data: Buffer.from(await res.arrayBuffer()),
      contentType: res.headers.get('content-type')?.split(';')[0]?.trim() || 'application/octet-stream',
      filename: filenameFromDisposition(res.headers.get('content-disposition')),
    };
  }
}
