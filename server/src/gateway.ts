/**
 * Gateway für Externe (optional): eigener, kleiner Prozess VOR Tellr, der unter PUBLIC_LINK_URL nur das weiterreicht, was
 * Gäste brauchen (sichere Links, Terminbuchung, Anrufe, Chat) – siehe docker-compose.extern.yml und README „Eigene
 * Adresse für Externe“. Zweite, unabhängige Schranke zusätzlich zur Prüfung in Tellr selbst (core/external-host.ts):
 *
 * - Eigene, feste Freigabeliste (ROUTES). Neue Routen sind gesperrt, bis sie hier stehen; `npm run check:gateway`
 *   (auch in der CI) meldet Abweichungen von Tellr.
 * - Kennt weder Datenbank noch Schlüssel. Deshalb hier NICHTS aus dem übrigen Server importieren – schon config.ts
 *   legt beim Laden Datenverzeichnis und APP_SECRET an.
 * - Tellr bekommt immer Host = PUBLIC_LINK_URL, behandelt also jede Anfrage von hier als extern, egal was der Client schickt.
 *
 * Umgebung: GATEWAY_UPSTREAM (z. B. http://tellr:8080), PUBLIC_LINK_URL, PORT, HOST, GATEWAY_PROXY_HOPS (Vorgabe 1),
 * LOG_LEVEL=silent schaltet das Log ab.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { pathToFileURL } from 'node:url';

/* ───────────── Freigabeliste ───────────── */

/** Methode → Routen. „:name“ steht für genau ein Pfadsegment. HEAD gilt wie GET. */
export const ROUTES: Record<string, string[]> = {
  GET: [
    '/api/app',
    '/api/auth/2fa',
    '/api/auth/me',
    '/api/booking/public/cancel/:token',
    '/api/booking/public/pages/:slug',
    '/api/booking/public/pages/:slug/slots',
    '/api/chat/conversations',
    '/api/chat/conversations/revoked',
    '/api/chat/conversations/:id',
    '/api/chat/conversations/:id/messages',
    '/api/chat/conversations/:id/participants',
    '/api/chat/files/:id',
    '/api/chat/flagged',
    '/api/chat/invites',
    '/api/chat/join/:token',
    '/api/chat/messages/:id/thread',
    '/api/chat/search',
    '/api/chat/status',
    '/api/chat/users',
    '/api/events',
    '/api/meet/c/:callId/state',
    '/api/meet/links/:token',
    // LiveKit-Signalisierung (Tellr: /api/meet/lk/*, leitet selbst nur /rtc… weiter)
    '/api/meet/lk/rtc',
    '/api/meet/lk/rtc/:a',
    '/api/meet/lk/rtc/:a/:b',
    '/api/meet/lobby/:requestId',
    '/api/meet/recordings/:id',
    '/api/meet/recordings/:id/file',
    '/api/notifications/vapid',
    '/api/profile',
    '/api/profile/export',
    '/api/profile/sessions',
    '/api/secrets/public/:id',
    '/api/settings',
    '/api/uploads/:id',
    '/api/uploads/:id/message',
    '/api/uploads/:id/message/attachments/:attId',
    '/api/users/:id/avatar',
  ],
  POST: [
    '/api/auth/2fa/disable',
    '/api/auth/2fa/enable',
    '/api/auth/2fa/recovery-codes',
    '/api/auth/2fa/setup',
    '/api/auth/login',
    '/api/auth/login/2fa',
    '/api/auth/logout',
    '/api/auth/password',
    '/api/booking/public/cancel/:token',
    '/api/booking/public/pages/:slug/book',
    '/api/chat/conversations',
    '/api/chat/conversations/:id/members',
    '/api/chat/conversations/:id/messages',
    '/api/chat/conversations/:id/polls',
    '/api/chat/conversations/:id/read',
    '/api/chat/conversations/:id/typing',
    '/api/chat/invites',
    '/api/chat/join/:token/accept',
    '/api/chat/join/:token/register',
    '/api/chat/messages/:id/poll/close',
    '/api/chat/messages/:id/reactions',
    '/api/chat/messages/:id/thread/read',
    '/api/meet/c/:callId/decline-invite',
    '/api/meet/c/:callId/end',
    '/api/meet/c/:callId/guests/remove',
    '/api/meet/c/:callId/invite',
    '/api/meet/c/:callId/join',
    '/api/meet/c/:callId/leave',
    '/api/meet/c/:callId/recording',
    '/api/meet/calls/:id/decline',
    '/api/meet/calls/:id/join',
    '/api/meet/calls/:id/leave',
    '/api/meet/links/:token/join',
    '/api/meet/links/:token/knock',
    '/api/meet/lobby/:requestId/leave',
    '/api/meet/recordings/:id/transcribe',
    '/api/notifications/poll',
    '/api/notifications/push/subscribe',
    '/api/notifications/push/unsubscribe',
    '/api/notifications/test',
    '/api/profile/avatar',
    '/api/profile/sessions/revoke-others',
    '/api/secrets/public/:id/open',
    '/api/uploads',
  ],
  PUT: [
    '/api/chat/conversations/:id/prefs',
    '/api/chat/messages/:id/flag',
    '/api/chat/messages/:id/poll/vote',
    '/api/chat/messages/:id/thread/follow',
    '/api/chat/status',
    '/api/profile',
    '/api/settings',
  ],
  PATCH: ['/api/chat/conversations/:id', '/api/chat/conversations/:id/members/:userId', '/api/chat/messages/:id'],
  DELETE: [
    '/api/chat/conversations/:id/members/:userId',
    '/api/chat/conversations/revoked/:id',
    '/api/chat/invites/:id',
    '/api/chat/messages/:id',
    '/api/chat/status',
    '/api/meet/c/:callId/recording',
    '/api/meet/recordings/:id',
    '/api/profile/avatar',
    '/api/profile/sessions/:id',
    '/api/uploads/:id',
  ],
};

const compiled = new Map(Object.entries(ROUTES).map(([method, list]) => [method, list.map((r) => r.split('/').slice(1))]));

/** Einziger Pfad mit WebSocket: LiveKit-Signalisierung */
const WS_PATH = /^\/api\/meet\/lk\/rtc(?:\/[A-Za-z0-9_-]+){0,2}$/;

/**
 * Pfad in Segmente zerlegen – null, wenn er mehrdeutig ist (Punkt-Segmente, kodierte Schrägstriche, //, Backslash,
 * Steuerzeichen, kaputte Kodierung). So sieht der Router von Tellr garantiert dasselbe wie diese Prüfung.
 */
function segments(path: string): string[] | null {
  if (!/^\/[\x21-\x7e]*$/.test(path) || /[\\#?;]/.test(path) || path.includes('//')) return null;
  const out: string[] = [];
  for (const raw of path.split('/').slice(1)) {
    let dec: string;
    try {
      dec = decodeURIComponent(raw);
    } catch {
      return null;
    }
    // eslint-disable-next-line no-control-regex
    if (dec === '.' || dec === '..' || /[/\\\x00-\x1f\x7f]/.test(dec)) return null;
    out.push(raw);
  }
  return out;
}

/** Darf die Anfrage zu Tellr? API nur laut Freigabeliste, sonst nur Lesen (Dateien und Seiten der Web-Oberfläche) */
export function allowed(method: string, path: string): boolean {
  const segs = segments(path);
  if (!segs) return false;
  const m = method === 'HEAD' ? 'GET' : method;
  // Kodierung im ersten Segment (/%61pi/…) gibt es regulär nicht
  if (segs[0]!.includes('%')) return false;
  if (segs[0]!.toLowerCase() !== 'api') return m === 'GET';
  return !!compiled.get(m)?.some((r) => r.length === segs.length && r.every((p, i) => (p.startsWith(':') ? segs[i] !== '' : p === segs[i])));
}

/* ───────────── Weiterleitung ───────────── */

export interface GatewayOptions {
  /** Adresse von Tellr im internen Netz */
  upstream: string;
  /** PUBLIC_LINK_URL */
  linkUrl: string;
  /** Anzahl Proxys vor dem Gateway, deren X-Forwarded-For gilt (0 = keiner) */
  hops: number;
  log?: (level: 'info' | 'warn', msg: string, extra?: Record<string, unknown>) => void;
}

/** Nur für die einzelne Verbindung gültige Header (RFC 9110) – werden nicht weitergereicht */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
/** Vom Client behauptete Herkunft bzw. Adresse; authorization: API-Tokens gelten für Externe nicht */
const DROP = /^(x-forwarded-.*|forwarded|x-real-ip|x-client-ip|true-client-ip|cf-connecting-ip(v6)?|x-original-.*|x-rewrite-url|authorization|host|expect)$/;

/** Bis zur Antwort von Tellr (nach dem letzten Byte der Anfrage); laufende Antworten (SSE, Downloads) sind unbegrenzt */
const RESPONSE_TIMEOUT_MS = 120_000;
const WS_CONNECT_TIMEOUT_MS = 15_000;

const ERROR_PAGE =
  '<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Nicht erreichbar</title>' +
  '<body><h1>Gerade nicht erreichbar</h1><p>Bitte versuche es in ein paar Minuten noch einmal.</p></body></html>';

export function createGateway(opts: GatewayOptions): http.Server {
  const upstream = new URL(opts.upstream);
  const link = new URL(opts.linkUrl);
  const lib = upstream.protocol === 'https:' ? https : http;
  // agent: false = je Anfrage eine eigene Verbindung: im internen Netz billig, und keine wiederverwendete kann gerade zugehen
  const target = {
    agent: false,
    protocol: upstream.protocol, 
    hostname: upstream.hostname.replace(/^\[|\]$/g, ''),
    port: upstream.port || (upstream.protocol === 'https:' ? 443 : 80),
  };
  const log = opts.log ?? (() => undefined);

  /** Client-Adresse: so viele Einträge von rechts, wie Proxys davorstehen – alles weiter links kann der Client erfinden */
  const clientIp = (req: http.IncomingMessage): string => {
    const remote = req.socket.remoteAddress ?? '';
    const xff = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const ip = opts.hops > 0 && xff.length ? xff[Math.max(0, xff.length - opts.hops)]! : remote;
    return (net.isIP(ip) ? ip : remote).replace(/^::ffff:(?=\d+\.)/i, '');
  };

  const forwardHeaders = (req: http.IncomingMessage): http.OutgoingHttpHeaders => {
    const named = new Set(String(req.headers.connection ?? '').toLowerCase().split(',').map((s) => s.trim()));
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (v !== undefined && !HOP_BY_HOP.has(k) && !named.has(k) && !DROP.test(k)) headers[k] = v;
    headers.host = link.host;
    headers['x-forwarded-for'] = clientIp(req);
    headers['x-forwarded-proto'] = link.protocol.slice(0, -1);
    return headers;
  };

  const hasBody = (req: http.IncomingMessage) => req.headers['content-length'] !== undefined || req.headers['transfer-encoding'] !== undefined;

  /** Eigene Antwort; ein nicht gelesener Body beendet die Verbindung, statt ihn erst einzulesen */
  const answer = (req: http.IncomingMessage, res: http.ServerResponse, status: number, code: string, message: string) => {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    const html = status >= 500 && String(req.headers.accept ?? '').includes('text/html');
    const body = html ? ERROR_PAGE : JSON.stringify({ error: code, message });
    res.writeHead(status, {
      'Content-Type': html ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(body),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...(html ? { 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" } : {}),
      ...(hasBody(req) ? { Connection: 'close' } : {}),
    });
    res.end(req.method === 'HEAD' ? undefined : body);
  };

  const server = http.createServer({ requestTimeout: 15 * 60_000, headersTimeout: 30_000 }, (req, res) => {
    const url = req.url ?? '/';
    const path = url.split('?')[0]!;
    const method = req.method ?? 'GET';
    // Zustandsprüfung des Containers (HEALTHCHECK im Dockerfile) – nur aus dem Container selbst, nie über einen Proxy
    if (path === '/api/health' && /^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? '') && !req.headers['x-forwarded-for'] && /^127\.0\.0\.1(:\d+)?$/.test(req.headers.host ?? '')) {
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"ok":true,"gateway":true}');
      return;
    }
    if (!allowed(method, path)) return answer(req, res, 404, 'not_found', 'Nicht gefunden');

    const headers = forwardHeaders(req);
    // Ohne Längenangabe (chunked) teilt Node den Body wieder selbst auf; ohne Body nichts ankündigen
    if (req.headers['transfer-encoding'] !== undefined) {
      delete headers['content-length'];
      headers['transfer-encoding'] = 'chunked';
    }
    const up = lib.request({ ...target, method, path: url, headers });
    let timer: NodeJS.Timeout | undefined;
    let answered = false;
    req.once('end', () => {
      if (!up.destroyed && !answered && !res.headersSent) timer = setTimeout(() => up.destroy(new Error('Zeitüberschreitung')), RESPONSE_TIMEOUT_MS);
    });
    up.once('response', (r) => {
      answered = true;
      clearTimeout(timer);
      const out: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(r.headers)) if (v !== undefined && !HOP_BY_HOP.has(k)) out[k] = v;
      // Antwort vor Ende des Uploads (zu groß, abgelehnt): Rest nicht mehr annehmen
      if (!req.complete) out.connection = 'close';
      res.writeHead(r.statusCode ?? 502, out);
      // Kopf sofort senden (SSE beginnt sonst erst mit dem ersten Ereignis)
      res.flushHeaders();
      r.pipe(res);
      r.on('error', () => res.destroy());
    });
    // „on“, nicht „once“: ein zweiter Fehler (z. B. EPIPE beim restlichen Upload) würde sonst den Prozess beenden
    up.on('error', (err) => {
      clearTimeout(timer);
      if (answered || res.headersSent || res.destroyed) return;
      log('warn', 'Tellr nicht erreichbar', { err: err.message, path });
      answer(req, res, 502, 'bad_gateway', 'Gerade nicht erreichbar – bitte später noch einmal versuchen');
    });
    // Client weg → Tellr nicht weiterarbeiten lassen (beendet auch SSE)
    res.once('close', () => {
      clearTimeout(timer);
      if (!res.writableFinished) up.destroy();
    });
    req.pipe(up);
  });

  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    const reject = (status: number, text: string) => {
      if (!socket.destroyed && socket.writable) socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    socket.on('error', () => socket.destroy());
    const url = req.url ?? '';
    if (req.method !== 'GET' || String(req.headers.upgrade).toLowerCase() !== 'websocket' || !WS_PATH.test(url.split('?')[0]!)) return reject(404, 'Not Found');
    const up = lib.request({ ...target, method: 'GET', path: url, headers: { ...forwardHeaders(req), connection: 'Upgrade', upgrade: 'websocket' } });
    const timer = setTimeout(() => up.destroy(new Error('Zeitüberschreitung')), WS_CONNECT_TIMEOUT_MS);
    const writeHead = (r: http.IncomingMessage) => {
      let h = `HTTP/1.1 ${r.statusCode ?? 502} ${r.statusMessage ?? ''}\r\n`;
      for (let i = 0; i < r.rawHeaders.length; i += 2) h += `${r.rawHeaders[i]}: ${r.rawHeaders[i + 1]}\r\n`;
      socket.write(`${h}\r\n`);
    };
    let upgraded = false;
    up.once('upgrade', (r, peer, peerHead) => {
      upgraded = true;
      clearTimeout(timer);
      const close = () => {
        socket.destroy();
        peer.destroy();
      };
      peer.on('error', close);
      if (socket.destroyed) return close();
      socket.once('close', close);
      peer.once('close', close);
      writeHead(r);
      if (peerHead.length) socket.write(peerHead);
      if (head.length) peer.write(head);
      peer.pipe(socket).pipe(peer);
    });
    // Abgelehnt (401, 429 …): Antwort im Klartext zurück und Verbindung schließen
    up.once('response', (r) => {
      clearTimeout(timer);
      r.resume();
      reject(r.statusCode ?? 502, r.statusMessage ?? '');
    });
    up.on('error', (err) => {
      clearTimeout(timer);
      if (socket.destroyed || upgraded) return;
      log('warn', 'WebSocket zu Tellr fehlgeschlagen', { err: err.message });
      reject(502, 'Bad Gateway');
    });
    socket.once('close', () => {
      clearTimeout(timer);
      up.destroy();
    });
    up.end();
  });
  server.on('clientError', (_err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

/* ───────────── Start ───────────── */

/** Adresse ohne Pfad aus der Umgebung – Tippfehler brechen den Start ab */
function origin(name: string): string {
  const v = (process.env[name] ?? '').trim();
  let u: URL | null = null;
  try {
    u = new URL(v);
  } catch {
    /* unten */
  }
  if (!u || !/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.hash || u.username) {
    throw new Error(`${name} fehlt oder ist ungültig – erwartet wird eine Adresse ohne Pfad, z. B. ${name === 'PUBLIC_LINK_URL' ? 'https://link.example.com' : 'http://tellr:8080'}`);
  }
  return u.origin;
}

function start() {
  const hops = Number(process.env.GATEWAY_PROXY_HOPS || '1');
  if (!Number.isInteger(hops) || hops < 0) throw new Error('GATEWAY_PROXY_HOPS ist ungültig – erwartet wird eine Zahl ab 0');
  const silent = process.env.LOG_LEVEL === 'silent';
  const log = (level: 'info' | 'warn', msg: string, extra: Record<string, unknown> = {}) => {
    if (!silent) console.log(JSON.stringify({ level: level === 'warn' ? 40 : 30, time: Date.now(), msg, ...extra }));
  };
  const upstream = origin('GATEWAY_UPSTREAM');
  const linkUrl = origin('PUBLIC_LINK_URL');
  const server = createGateway({ upstream, linkUrl, hops, log });
  server.on('error', (err) => {
    log('warn', 'Gateway beendet', { err: err.message });
    process.exit(1);
  });
  server.listen(Number(process.env.PORT || '8080'), process.env.HOST || '0.0.0.0', () => log('info', `Gateway für ${linkUrl} läuft, Ziel ${upstream}`));
  // Ein einzelner Verbindungsfehler darf nicht alle laufenden Anrufe trennen (wie in index.ts)
  process.on('uncaughtException', (err) => log('warn', 'Unbehandelte Ausnahme', { err: err.stack ?? String(err) }));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      server.close(() => process.exit(0));
      server.closeAllConnections();
      setTimeout(() => process.exit(0), 2_000).unref();
    });
  }
}

// Nur als Programm starten, nicht beim Import durch scripts/check-gateway.ts
if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  try {
    start();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
}
