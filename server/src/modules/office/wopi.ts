/**
 * WOPI-Bausteine für den Office-Editor: Einstellungen, Zugriffstokens und die Discovery von Collabora Online.
 *
 * Ablauf: Die Editor-Seite holt sich bei Tellr ein Zugriffstoken und die Editor-Adresse (urlsrc aus der Discovery +
 * WOPISrc = Tellr-Adresse der Datei) und lädt Collabora per Formular-POST in einen iframe. Collabora ruft danach
 * Tellr direkt auf (CheckFileInfo, GetFile, PutFile) und schickt das Token mit. Tellr liest bzw. schreibt die Datei
 * über den Speicher-Anbieter des Kontos, aus dem sie geöffnet wurde.
 */
import crypto from 'node:crypto';
import { config } from '../../config.js';
import { AppError } from '../../core/errors.js';
import { safeFetch, type ConnectTarget } from '../../core/safe-fetch.js';

const trimUrl = (u: string | undefined) => (u ?? '').trim().replace(/(?<!\/)\/+$/, '');

export interface OfficeSettings {
  enabled: boolean;
  /** Adresse von Collabora für Browser */
  url: string;
  /** Adresse von Collabora für Tellr (Discovery) */
  serverUrl: string;
  /** Adresse von Tellr für Collabora (WOPISrc) */
  wopiBase: string;
}

export function officeSettings(): OfficeSettings {
  const o = config.office;
  const url = trimUrl(o.url);
  return {
    enabled: !!o.enabled && !!url,
    url,
    serverUrl: trimUrl(o.internalUrl) || url,
    wopiBase: trimUrl(o.wopiUrl) || config.publicUrl,
  };
}

export const officeAvailable = () => officeSettings().enabled;

export function requireOffice(): OfficeSettings {
  const s = officeSettings();
  if (!s.enabled) throw new AppError(503, 'office_disabled', 'Der Office-Editor ist nicht eingerichtet');
  return s;
}

/* ───────────── Zugriffstokens ───────────── */

/** Gültigkeit eines Tokens – so lange bleibt eine Editor-Sitzung offen (danach neu laden) */
export const TOKEN_TTL_MS = 10 * 60 * 60_000;

const tokenKey = () => crypto.createHmac('sha256', config.appSecret).update('tellr-office-wopi-v1').digest();

interface TokenClaims {
  /** Dokument (office_files.id) */
  f: string;
  /** Benutzer */
  u: string;
  /** Ablauf (ms seit 1970) */
  e: number;
}

/**
 * Token für genau ein Dokument und einen Benutzer, HMAC-signiert (kein Datenbankeintrag nötig). Die Berechtigung
 * selbst (Besitzer oder Freigabe, Konto aktiv) prüft jeder WOPI-Aufruf erneut – ein entzogenes Recht wirkt sofort.
 */
export function issueToken(fileId: string, userId: string): { token: string; expires: number } {
  const expires = Date.now() + TOKEN_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ f: fileId, u: userId, e: expires } satisfies TokenClaims)).toString('base64url');
  const sig = crypto.createHmac('sha256', tokenKey()).update(payload).digest('base64url');
  return { token: `${payload}.${sig}`, expires };
}

/** Prüft Signatur, Ablauf und Dokument; liefert die Benutzer-ID oder null */
export function verifyToken(token: string | undefined, fileId: string): string | null {
  if (!token || token.length > 1000) return null;
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const sig = Buffer.from(token.slice(dot + 1), 'base64url');
  const expected = crypto.createHmac('sha256', tokenKey()).update(payload).digest();
  if (sig.length !== expected.length || !crypto.timingSafeEqual(sig, expected)) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<TokenClaims>;
    if (c.f !== fileId || typeof c.u !== 'string' || typeof c.e !== 'number' || c.e < Date.now()) return null;
    return c.u;
  } catch {
    return null;
  }
}

/* ───────────── Discovery ───────────── */

export interface Discovery {
  /** Dateiendung → Editor-Adresse (urlsrc der Aktion „edit“) */
  edit: Map<string, string>;
  fetchedAt: number;
  /** Für welche Collabora-Adresse sie gilt (ändert sich im Admin-Bereich → neu laden) */
  source: string;
}

const DISCOVERY_TTL_MS = 60 * 60_000;
const DISCOVERY_MAX_BYTES = 2 * 1024 * 1024;
let cached: Discovery | null = null;
let pending: Promise<Discovery> | null = null;

/** Die vom Admin eingetragene Adresse – nur für die eigenen Aufrufe intern erreichbar (nur genau dieser Host und Port) */
function trustedTarget(url: string): ConnectTarget | undefined {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
  } catch {
    return undefined;
  }
}

const decodeXml = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]!);

/**
 * Liest die Aktionen aus dem Discovery-XML. urlsrc enthält bei manchen WOPI-Clients Platzhalter wie <ui=UI_LLCC&> –
 * die fallen weg. Den Ursprung ersetzt Tellr durch die Browser-Adresse: Holt Tellr die Discovery über die interne
 * Adresse (http://collabora:9980), nennt Collabora in urlsrc sonst genau diese – die Browser nicht erreichen.
 */
export function parseDiscovery(xml: string, browserUrl: string): Map<string, string> {
  const edit = new Map<string, string>();
  const origin = new URL(browserUrl).origin;
  for (const m of xml.matchAll(/<action\b([^>]*?)\/?>/g)) {
    const attrs: Record<string, string> = {};
    for (const a of m[1]!.matchAll(/([\w:-]+)="([^"]*)"/g)) attrs[a[1]!] = decodeXml(a[2]!);
    const ext = attrs.ext?.toLowerCase();
    if (attrs.name !== 'edit' || !ext || !/^[a-z0-9]{1,10}$/.test(ext) || !attrs.urlsrc) continue;
    let src: URL;
    try {
      src = new URL(attrs.urlsrc.replace(/<[^>]*>/g, ''));
    } catch {
      continue;
    }
    if (src.protocol !== 'https:' && src.protocol !== 'http:') continue;
    edit.set(ext, `${origin}${src.pathname}${src.search || '?'}`);
  }
  return edit;
}

export async function discovery(force = false): Promise<Discovery> {
  const s = requireOffice();
  const source = `${s.serverUrl}|${s.url}`;
  if (!force && cached && cached.source === source && Date.now() - cached.fetchedAt < DISCOVERY_TTL_MS) return cached;
  if (!force && pending) return pending;
  const run = (async () => {
    const url = `${s.serverUrl}/hosting/discovery`;
    let res: Response;
    try {
      res = await safeFetch(url, { maxBytes: DISCOVERY_MAX_BYTES, deadlineMs: 20_000, redirect: 'error', trustedTarget: trustedTarget(url) });
    } catch (err) {
      throw new AppError(502, 'office_unreachable', `Collabora nicht erreichbar: ${(err as Error).message}`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new AppError(502, 'office_discovery', `Collabora-Discovery fehlgeschlagen (HTTP ${res.status})`);
    }
    const edit = parseDiscovery(await res.text(), s.url);
    if (!edit.size) throw new AppError(502, 'office_discovery', 'Collabora meldet keine bearbeitbaren Dateitypen');
    cached = { edit, fetchedAt: Date.now(), source };
    return cached;
  })();
  pending = run;
  try {
    return await run;
  } finally {
    if (pending === run) pending = null;
  }
}

/** Dateiendung (klein, ohne Punkt) */
export const extOf = (name: string) => (/\.([a-z0-9]{1,10})$/i.exec(name)?.[1] ?? '').toLowerCase();

const MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  xls: 'application/vnd.ms-excel',
  ppt: 'application/vnd.ms-powerpoint',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',
  odg: 'application/vnd.oasis.opendocument.graphics',
  rtf: 'application/rtf',
  txt: 'text/plain',
  csv: 'text/csv',
};

export const mimeOf = (name: string) => MIME[extOf(name)] ?? 'application/octet-stream';

/** Gleicher Zeitpunkt? (Anbieter liefern unterschiedliche Genauigkeit, Collabora schickt den Wert zurück, den es bekam) */
export function sameTime(a: string | undefined, b: string | undefined): boolean {
  if (!a || !b) return true;
  if (a === b) return true;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}
