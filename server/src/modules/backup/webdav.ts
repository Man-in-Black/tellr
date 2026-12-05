/** Minimaler WebDAV-Client für Sicherungen (Nextcloud, ownCloud, NAS …): PROPFIND, MKCOL, PUT, DELETE. */
import type { BackupFile } from '@tellr/shared';
import { responseHint, smallRequest, streamUpload, type SmallResponse } from './http.js';

const PROPFIND_BODY =
  '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getlastmodified/></d:prop></d:propfind>';

/** Inhalt eines XML-Elements unabhängig vom Namensraum-Präfix (d:, D:, lp1: …) */
function tag(xml: string, name: string): string | undefined {
  return xml.match(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'i'))?.[1];
}

function allTags(xml: string, name: string): string[] {
  return [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, 'gi'))].map((m) => m[1]!);
}

const xmlUnescape = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&');

export class WebdavClient {
  /** Ordner-URL mit abschließendem Schrägstrich */
  readonly folder: string;

  constructor(
    url: string,
    private readonly username: string,
    private readonly password: string,
  ) {
    const u = new URL(url);
    if (u.username || u.password) throw new Error('Zugangsdaten bitte nicht in die URL schreiben');
    u.search = '';
    u.hash = '';
    if (!u.pathname.endsWith('/')) u.pathname += '/';
    this.folder = u.toString();
  }

  connectHost(): { host: string; port: number } {
    const u = new URL(this.folder);
    return { host: u.hostname, port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
  }

  private auth(): Record<string, string> {
    return { authorization: `Basic ${Buffer.from(`${this.username}:${this.password}`, 'utf8').toString('base64')}` };
  }

  private fileUrl(name: string): string {
    return new URL(encodeURIComponent(name), this.folder).toString();
  }

  private fail(what: string, res: SmallResponse): never {
    const hint = responseHint(res);
    if (res.status === 401) throw new Error(`${what}: Anmeldung abgelehnt (401) – Benutzername/App-Passwort prüfen`);
    if (res.status >= 300 && res.status < 400) {
      throw new Error(`${what}: Weiterleitung (${res.status}${res.headers.get('location') ? ` nach ${res.headers.get('location')}` : ''}) – Adresse prüfen`);
    }
    throw new Error(`${what}: HTTP ${res.status}${hint ? ` – ${hint}` : ''}`);
  }

  /** Ordner anlegen, falls er fehlt (der übergeordnete Ordner muss existieren) */
  async ensureFolder(): Promise<void> {
    const res = await smallRequest(this.connectHost(), this.folder, { method: 'PROPFIND', headers: { ...this.auth(), depth: '0', 'content-type': 'application/xml' }, body: PROPFIND_BODY });
    if (res.status === 207) return;
    if (res.status !== 404) this.fail('Ordner nicht lesbar', res);
    const mk = await smallRequest(this.connectHost(), this.folder, { method: 'MKCOL', headers: this.auth() });
    if (mk.status === 201 || mk.status === 405) return;
    if (mk.status === 409) throw new Error('Ordner konnte nicht angelegt werden: Der übergeordnete Ordner fehlt (409)');
    this.fail('Ordner konnte nicht angelegt werden', mk);
  }

  async list(): Promise<BackupFile[]> {
    const res = await smallRequest(this.connectHost(), this.folder, { method: 'PROPFIND', headers: { ...this.auth(), depth: '1', 'content-type': 'application/xml' }, body: PROPFIND_BODY });
    if (res.status === 404) return [];
    if (res.status !== 207) this.fail('Auflisten fehlgeschlagen', res);
    const folderPath = decodeURIComponent(new URL(this.folder).pathname).replace(/\/+$/, '');
    const out: BackupFile[] = [];
    for (const r of allTags(res.text, 'response')) {
      const href = tag(r, 'href');
      if (!href) continue;
      if (/<(?:[\w-]+:)?collection\s*\/?>/i.test(tag(r, 'resourcetype') ?? '')) continue;
      let p: string;
      try {
        p = decodeURIComponent(new URL(xmlUnescape(href.trim()), this.folder).pathname);
      } catch {
        continue;
      }
      // Nur direkte Einträge des Ordners
      const parent = p.slice(0, p.lastIndexOf('/'));
      if (parent !== folderPath) continue;
      const name = p.slice(p.lastIndexOf('/') + 1);
      if (!name) continue;
      const len = tag(r, 'getcontentlength');
      const mod = tag(r, 'getlastmodified');
      const modDate = mod ? new Date(mod.trim()) : null;
      out.push({
        name,
        sizeBytes: len && /^\d+$/.test(len.trim()) ? Number(len.trim()) : null,
        modifiedAt: modDate && !Number.isNaN(modDate.getTime()) ? modDate.toISOString() : null,
      });
    }
    return out;
  }

  async upload(name: string, file: string, size: number, onBytes?: (n: number) => void): Promise<void> {
    const res = await streamUpload(this.connectHost(), this.fileUrl(name), { ...this.auth(), 'content-type': 'application/octet-stream' }, file, { start: 0, end: size - 1 }, onBytes);
    if (res.status !== 201 && res.status !== 204 && res.status !== 200) this.fail('Hochladen fehlgeschlagen', res);
  }

  async putSmall(name: string, content: string): Promise<void> {
    const res = await smallRequest(this.connectHost(), this.fileUrl(name), { method: 'PUT', headers: { ...this.auth(), 'content-type': 'text/plain' }, body: content });
    if (res.status !== 201 && res.status !== 204 && res.status !== 200) this.fail('Schreiben fehlgeschlagen', res);
  }

  async remove(name: string): Promise<void> {
    const res = await smallRequest(this.connectHost(), this.fileUrl(name), { method: 'DELETE', headers: this.auth() });
    if (res.status !== 204 && res.status !== 200 && res.status !== 404) this.fail(`Löschen von ${name} fehlgeschlagen`, res);
  }
}
