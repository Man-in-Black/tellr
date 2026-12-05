/**
 * HTTP für die Sicherungsziele (WebDAV, S3) – immer über die SSRF-Prüfung aus core/safe-fetch.ts:
 * kleine Anfragen über safeFetch, das Hochladen großer Dateien gestreamt über dieselben geprüften Agents.
 * Weiterleitungen werden nie verfolgt (Zugangsdaten/Inhalt sollen nur an das konfigurierte Ziel gehen).
 *
 * Das Ziel stellt ein Super-Admin ein – es darf (wie andere vom Admin konfigurierte Dienste) im internen Netz liegen,
 * z. B. ein NAS oder MinIO. Die Freigabe (`trust`) kommt aus dem konfigurierten Ziel (connectHost() des Clients), nicht
 * aus der jeweiligen URL, und gilt nur für diese eine Anfrage (trustedTarget bzw. eigener Agent) – nie für Abrufe
 * anderer Module oder Benutzer.
 */
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { safeFetch, trustedAgentFor, type ConnectTarget } from '../../core/safe-fetch.js';

export interface SmallResponse {
  status: number;
  headers: Headers;
  text: string;
}

/** Kleine Anfrage (PROPFIND, DELETE, Liste …) – Antwort höchstens 5 MB */
export async function smallRequest(
  trust: ConnectTarget,
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string | Buffer; timeoutMs?: number },
): Promise<SmallResponse> {
  const res = await safeFetch(url, {
    trustedTarget: trust,
    method: init.method,
    headers: init.headers,
    body: init.body,
    redirect: 'manual',
    signal: AbortSignal.timeout(init.timeoutMs ?? 60_000),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

/**
 * Datei (bzw. Bereich start…end inklusive) per PUT hochladen, gestreamt mit Content-Length.
 * onBytes meldet den Fortschritt.
 */
export function streamUpload(
  trust: ConnectTarget,
  url: string,
  headers: Record<string, string>,
  file: string,
  range: { start: number; end: number },
  onBytes?: (n: number) => void,
  signal?: AbortSignal,
): Promise<SmallResponse> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error(`Nicht unterstütztes Protokoll: ${u.protocol}`));
    const mod = u.protocol === 'https:' ? https : http;
    const agent = trustedAgentFor(u.protocol, trust);
    const length = range.end >= range.start ? range.end - range.start + 1 : 0;
    let settled = false;
    const done = (err: Error | null, value?: SmallResponse) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(value!);
    };
    const req = mod.request(u, { method: 'PUT', headers: { ...headers, 'content-length': String(length) }, agent, signal });
    // 2 Minuten ohne Fortschritt (in beide Richtungen) → Abbruch
    req.setTimeout(120_000, () => req.destroy(Object.assign(new Error(`Zeitüberschreitung bei ${u.host}`), { code: 'ETIMEDOUT' })));
    req.on('error', (err) => done(err));
    req.on('response', (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        // Nur den Anfang der Antwort behalten (Fehlermeldung) – der Rest wird verworfen
        if (size < 64 * 1024) chunks.push(c);
        size += c.length;
      });
      res.on('error', (err) => done(err));
      res.on('end', () => {
        const h = new Headers();
        for (const [k, v] of Object.entries(res.headers)) {
          try {
            if (Array.isArray(v)) for (const x of v) h.append(k, x);
            else if (v !== undefined) h.set(k, v);
          } catch {
            /* ungültiger Header */
          }
        }
        done(null, { status: res.statusCode ?? 0, headers: h, text: Buffer.concat(chunks).toString('utf8').slice(0, 64 * 1024) });
      });
    });
    if (!length) {
      req.end();
      return;
    }
    const input = fs.createReadStream(file, { start: range.start, end: range.end, highWaterMark: 256 * 1024 });
    req.on('error', () => input.destroy());
    input.on('data', (c) => onBytes?.(c.length));
    input.on('error', (err) => {
      req.destroy(err);
      done(err);
    });
    input.pipe(req);
  });
}

/** Kurzfassung einer Fehlerantwort für Meldungen (XML-Fehlercode von S3, sonst Textanfang) */
export function responseHint(res: SmallResponse): string {
  const code = res.text.match(/<Code>([^<]{1,100})<\/Code>/)?.[1];
  const msg = res.text.match(/<Message>([^<]{1,300})<\/Message>/)?.[1] ?? res.text.match(/<s:message>([^<]{1,300})<\/s:message>/)?.[1];
  if (code || msg) return [code, msg].filter(Boolean).join(': ');
  return '';
}
