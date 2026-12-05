/**
 * Minimaler S3-Client (AWS Signature Version 4, selbst implementiert mit node:crypto): PUT (einzeln bzw. als
 * Multipart-Upload für große Dateien), ListObjectsV2 und DELETE. Pfad-Stil wählbar (MinIO, Ceph, Garage …).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import type { BackupFile, BackupS3Target } from '@tellr/shared';
import { responseHint, smallRequest, streamUpload, type SmallResponse } from './http.js';

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
/** Ab dieser Größe Multipart-Upload (einzelne PUTs sind bei S3 auf 5 GB begrenzt) */
const MULTIPART_THRESHOLD = 256 * 1024 * 1024;
const MIN_PART_SIZE = 64 * 1024 * 1024;
const MAX_PARTS = 10_000;

const sha256Hex = (data: string | Buffer) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key: Buffer | string, data: string) => crypto.createHmac('sha256', key).update(data, 'utf8').digest();

/** URI-Kodierung nach AWS: alles außer A-Z a-z 0-9 - _ . ~ */
export function awsEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function canonicalQuery(query: Record<string, string>): string {
  return Object.entries(query)
    .map(([k, v]) => [awsEncode(k), awsEncode(v)] as const)
    .sort(([a, av], [b, bv]) => (a < b ? -1 : a > b ? 1 : av < bv ? -1 : av > bv ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`)
    .join('&');
}

/**
 * Signiert eine Anfrage (SigV4) und liefert die zu sendenden Header (inkl. Authorization).
 * path muss bereits AWS-kodiert sein; headers enthält alle zu signierenden Header (Kleinschreibung) außer
 * host, x-amz-date und x-amz-content-sha256, die hier ergänzt werden.
 */
export function signV4(p: {
  method: string;
  host: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  payloadHash: string;
  region: string;
  service?: string;
  accessKeyId: string;
  secretAccessKey: string;
  date?: Date;
}): Record<string, string> {
  const service = p.service ?? 's3';
  const amzDate = (p.date ?? new Date()).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const all: Record<string, string> = { ...p.headers, host: p.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': p.payloadHash };
  const names = Object.keys(all)
    .map((k) => k.toLowerCase())
    .sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v]));
  const canonicalHeaders = names.map((k) => `${k}:${String(lower[k]).trim().replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [p.method, p.path, canonicalQuery(p.query), canonicalHeaders, signedHeaders, p.payloadHash].join('\n');
  const scope = `${day}/${p.region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kDate = hmac(`AWS4${p.secretAccessKey}`, day);
  const kRegion = hmac(kDate, p.region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  const out: Record<string, string> = { ...p.headers, 'x-amz-date': amzDate, 'x-amz-content-sha256': p.payloadHash };
  out.authorization = `AWS4-HMAC-SHA256 Credential=${p.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return out;
}

const xmlUnescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');

const xmlEscape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export class S3Client {
  private readonly endpoint: URL;

  constructor(
    private readonly cfg: BackupS3Target,
    private readonly secretAccessKey: string,
  ) {
    this.endpoint = new URL(cfg.endpoint);
  }

  /** Vollständiger Objektschlüssel aus Präfix + Name */
  key(name: string): string {
    return `${this.prefix()}${name}`;
  }

  prefix(): string {
    const p = this.cfg.prefix.trim().replace(/^\/+/, '');
    return p && !p.endsWith('/') ? `${p}/` : p;
  }

  private target(key: string): { host: string; path: string; base: string } {
    const proto = this.endpoint.protocol;
    const encKey = key.split('/').map(awsEncode).join('/');
    if (this.cfg.pathStyle) {
      const host = this.endpoint.host;
      return { host, path: `/${awsEncode(this.cfg.bucket)}/${encKey}`, base: `${proto}//${host}` };
    }
    const host = `${this.cfg.bucket}.${this.endpoint.host}`;
    return { host, path: `/${encKey}`, base: `${proto}//${host}` };
  }

  /** Host, zu dem verbunden wird (für die Freigabe interner Ziele) */
  connectHost(): { host: string; port: number } {
    const port = Number(this.endpoint.port) || (this.endpoint.protocol === 'https:' ? 443 : 80);
    const host = this.cfg.pathStyle ? this.endpoint.hostname : `${this.cfg.bucket}.${this.endpoint.hostname}`;
    return { host, port };
  }

  private signed(method: string, key: string, query: Record<string, string>, payloadHash: string, headers: Record<string, string> = {}) {
    const t = this.target(key);
    const qs = canonicalQuery(query);
    const signedHeaders = signV4({
      method,
      host: t.host,
      path: t.path,
      query,
      headers,
      payloadHash,
      region: this.cfg.region || 'us-east-1',
      accessKeyId: this.cfg.accessKeyId,
      secretAccessKey: this.secretAccessKey,
    });
    return { url: `${t.base}${t.path}${qs ? `?${qs}` : ''}`, headers: signedHeaders };
  }

  private async send(method: string, key: string, query: Record<string, string>, body?: string): Promise<SmallResponse> {
    const payloadHash = body ? sha256Hex(body) : EMPTY_SHA256;
    const headers: Record<string, string> = body ? { 'content-type': 'application/xml' } : {};
    const r = this.signed(method, key, query, payloadHash, headers);
    return smallRequest(this.connectHost(), r.url, { method, headers: r.headers, body });
  }

  private fail(what: string, res: SmallResponse): never {
    const hint = responseHint(res);
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`${what}: Weiterleitung (${res.status}) – falscher Endpunkt/Region oder Pfad-Stil nötig?${hint ? ` (${hint})` : ''}`);
    }
    throw new Error(`${what}: HTTP ${res.status}${hint ? ` – ${hint}` : ''}`);
  }

  async list(max = Infinity): Promise<BackupFile[]> {
    const out: BackupFile[] = [];
    let token: string | undefined;
    for (let page = 0; page < 100; page++) {
      const query: Record<string, string> = { 'list-type': '2', prefix: this.prefix(), delimiter: '/' };
      if (Number.isFinite(max)) query['max-keys'] = String(Math.min(1000, max));
      if (token) query['continuation-token'] = token;
      const res = await this.send('GET', '', query);
      if (res.status !== 200) this.fail('Auflisten fehlgeschlagen', res);
      for (const m of res.text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const body = m[1]!;
        const key = xmlUnescape(body.match(/<Key>([\s\S]*?)<\/Key>/)?.[1] ?? '');
        if (!key.startsWith(this.prefix())) continue;
        const size = body.match(/<Size>(\d+)<\/Size>/)?.[1];
        const modified = body.match(/<LastModified>([^<]+)<\/LastModified>/)?.[1];
        out.push({ name: key.slice(this.prefix().length), sizeBytes: size ? Number(size) : null, modifiedAt: modified ?? null });
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(res.text);
      token = res.text.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1];
      if (!truncated || !token || out.length >= max) break;
      token = xmlUnescape(token);
    }
    return out;
  }

  async remove(name: string): Promise<void> {
    const res = await this.send('DELETE', this.key(name), {});
    if (res.status !== 204 && res.status !== 200 && res.status !== 404) this.fail(`Löschen von ${name} fehlgeschlagen`, res);
  }

  /** Kleines Objekt schreiben (Verbindungstest) */
  async putSmall(name: string, content: string): Promise<void> {
    const r = this.signed('PUT', this.key(name), {}, sha256Hex(content), { 'content-type': 'text/plain' });
    const res = await smallRequest(this.connectHost(), r.url, { method: 'PUT', headers: r.headers, body: content });
    if (res.status !== 200) this.fail('Schreiben fehlgeschlagen', res);
  }

  /** Datei hochladen – bis 256 MB in einem PUT (mit SHA-256 des Inhalts), darüber als Multipart-Upload */
  async upload(name: string, file: string, size: number, sha256: string, onBytes?: (n: number) => void): Promise<void> {
    const key = this.key(name);
    if (size <= MULTIPART_THRESHOLD) {
      const r = this.signed('PUT', key, {}, sha256, { 'content-type': 'application/octet-stream' });
      const res = await streamUpload(this.connectHost(), r.url, r.headers, file, { start: 0, end: size - 1 }, onBytes);
      if (res.status !== 200) this.fail('Hochladen fehlgeschlagen', res);
      return;
    }
    const partSize = Math.max(MIN_PART_SIZE, Math.ceil(size / (MAX_PARTS - 1)));
    const init = await this.send('POST', key, { uploads: '' });
    if (init.status !== 200) this.fail('Multipart-Upload konnte nicht beginnen', init);
    const uploadId = xmlUnescape(init.text.match(/<UploadId>([^<]+)<\/UploadId>/)?.[1] ?? '');
    if (!uploadId) throw new Error('Multipart-Upload: keine UploadId erhalten');
    const parts: { n: number; etag: string }[] = [];
    try {
      for (let n = 1, start = 0; start < size; n++, start += partSize) {
        const end = Math.min(size, start + partSize) - 1;
        const hash = await hashRange(file, start, end);
        const r = this.signed('PUT', key, { partNumber: String(n), uploadId }, hash);
        const res = await streamUpload(this.connectHost(), r.url, r.headers, file, { start, end }, onBytes);
        if (res.status !== 200) this.fail(`Teil ${n} konnte nicht hochgeladen werden`, res);
        const etag = res.headers.get('etag');
        if (!etag) throw new Error(`Teil ${n}: kein ETag erhalten`);
        parts.push({ n, etag });
      }
      const xml =
        '<CompleteMultipartUpload>' +
        parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${xmlEscape(p.etag)}</ETag></Part>`).join('') +
        '</CompleteMultipartUpload>';
      const done = await this.send('POST', key, { uploadId }, xml);
      // S3 kann 200 mit eingebettetem Fehler liefern
      if (done.status !== 200 || /<Error>/.test(done.text)) this.fail('Multipart-Upload konnte nicht abgeschlossen werden', done);
    } catch (err) {
      await this.send('DELETE', key, { uploadId }).catch(() => undefined);
      throw err;
    }
  }
}

async function hashRange(file: string, start: number, end: number): Promise<string> {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file, { start, end, highWaterMark: 1024 * 1024 })) h.update(c as Buffer);
  return h.digest('hex');
}
