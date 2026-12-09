/**
 * Text aus Mail-Anhängen für die Volltextsuche: PDF (pdf.js über unpdf), Word/Excel/PowerPoint
 * (Office Open XML), OpenDocument sowie Text/CSV/HTML. Alles im Tellr-Prozess, ohne externe Dienste.
 *
 * Anhänge sind fremde Dateien: harte Grenzen für Größe, entpackte Datenmenge (Zip-Bomben), Seiten
 * und Laufzeit. Jeder Fehler ergibt einfach keinen Text – die Mail bleibt über Betreff, Text und
 * Anhangnamen auffindbar.
 */
import zlib from 'node:zlib';
import { htmlToText } from '../../core/mime.js';

/** Größere Anhänge werden nicht geladen */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
/** Text je Anhang */
const MAX_TEXT = 50_000;
/** Entpackt je Datei im Archiv bzw. insgesamt (Office-Dokumente sind ZIP-Archive) */
const MAX_ZIP_ENTRY = 20 * 1024 * 1024;
const MAX_ZIP_TOTAL = 40 * 1024 * 1024;
const MAX_PDF_PAGES = 60;
const PDF_TIMEOUT_MS = 20_000;

type Kind = 'pdf' | 'docx' | 'xlsx' | 'pptx' | 'odf' | 'text' | 'html';

/** Lässt sich aus dem Anhang Text gewinnen? (nach Endung, sonst MIME-Typ) */
export function attachmentKind(filename: string, contentType: string): Kind | null {
  const ext = /\.([a-z0-9]+)$/i.exec(filename)?.[1]?.toLowerCase() ?? '';
  const ct = contentType.toLowerCase().split(';')[0]!.trim();
  if (ext === 'pdf' || ct === 'application/pdf') return 'pdf';
  if (['docx', 'docm', 'dotx', 'dotm'].includes(ext) || ct.includes('wordprocessingml')) return 'docx';
  if (['xlsx', 'xlsm', 'xltx'].includes(ext) || ct.includes('spreadsheetml')) return 'xlsx';
  if (['pptx', 'pptm', 'ppsx', 'potx'].includes(ext) || ct.includes('presentationml')) return 'pptx';
  if (['odt', 'ods', 'odp', 'ott'].includes(ext) || ct.startsWith('application/vnd.oasis.opendocument.')) return 'odf';
  if (['htm', 'html'].includes(ext) || ct === 'text/html') return 'html';
  if (['txt', 'csv', 'tsv', 'md', 'log'].includes(ext) || ct === 'text/plain' || ct === 'text/csv') return 'text';
  return null;
}

/** Text des Anhangs (Leerraum zusammengefasst, gekürzt); '' wenn nichts lesbar ist */
export async function extractAttachmentText(att: { filename: string; contentType: string; data: Buffer }): Promise<string> {
  const kind = attachmentKind(att.filename, att.contentType);
  if (!kind || att.data.length > MAX_ATTACHMENT_BYTES) return '';
  let text = '';
  try {
    switch (kind) {
      case 'pdf':
        text = await pdfText(att.data);
        break;
      case 'docx':
        text = officeText(att.data, (n) => /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/.test(n), /<\/w:p>|<w:(?:br|cr)\b[^>]*\/>/g, [
          // Feldbefehle (HYPERLINK "…") und gelöschter Text aus der Änderungsverfolgung gehören nicht dazu
          /<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g,
          /<w:delText\b[^>]*>[\s\S]*?<\/w:delText>/g,
        ]);
        break;
      case 'xlsx':
        // Texte stehen in sharedStrings; Zahlen in den Blättern bringen für die Suche wenig
        text = officeText(att.data, (n) => n === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(n), /<\/si>|<\/is>/g, [
          /<rPh\b[^>]*>[\s\S]*?<\/rPh>/g,
          // In Blättern nur Inline-Texte (<is>) behalten, Zellwerte (<v>, Formeln) verwerfen
          /<v>[^<]*<\/v>|<f\b[^>]*>[^<]*<\/f>|<f\b[^>]*\/>/g,
        ]);
        break;
      case 'pptx':
        text = officeText(att.data, (n) => /^ppt\/(slides|notesSlides)\/(slide|notesSlide)\d+\.xml$/.test(n), /<\/a:p>/g, []);
        break;
      case 'odf':
        text = officeText(att.data, (n) => n === 'content.xml', /<\/text:(?:p|h)>|<text:line-break\/>/g, []);
        break;
      case 'html':
        text = htmlToText(decodeText(att.data));
        break;
      case 'text':
        text = decodeText(att.data);
        break;
    }
  } catch {
    return '';
  }
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

/* ───────────────────────────── PDF ───────────────────────────── */

async function pdfText(data: Buffer): Promise<string> {
  const { getDocumentProxy } = await import('unpdf');
  // Kopie: pdf.js darf den Puffer übernehmen. Keine Schriften laden – es geht nur um Text.
  const pdf = await getDocumentProxy(new Uint8Array(data), { disableFontFace: true, useSystemFonts: false, stopAtErrors: false, verbosity: 0 });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
  }, PDF_TIMEOUT_MS);
  try {
    const parts: string[] = [];
    let length = 0;
    const pages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    for (let i = 1; i <= pages && length < MAX_TEXT && !timedOut; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let t = '';
      for (const item of content.items) {
        if ('str' in item) t += item.str + (item.hasEOL ? '\n' : '');
      }
      page.cleanup();
      parts.push(t);
      length += t.length;
    }
    return parts.join('\n');
  } finally {
    clearTimeout(timer);
    await pdf.loadingTask.destroy().catch(() => undefined);
  }
}

/* ───────────────────────────── Office (ZIP + XML) ───────────────────────────── */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  offset: number;
}

/** Inhaltsverzeichnis eines ZIP-Archivs (ohne ZIP64 – Anhänge sind ohnehin auf 10 MB begrenzt) */
function zipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22, min = Math.max(0, buf.length - 65_557); i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const nameLength = buf.readUInt16LE(p + 28);
    out.push({
      method: buf.readUInt16LE(p + 10),
      compressedSize: buf.readUInt32LE(p + 20),
      offset: buf.readUInt32LE(p + 42),
      name: buf.toString('utf8', p + 46, p + 46 + nameLength),
    });
    p += 46 + nameLength + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

/** Eine Datei aus dem Archiv entpacken; null bei Fehlern oder Überschreiten der Grenze */
function zipRead(buf: Buffer, e: ZipEntry, maxBytes: number): Buffer | null {
  const p = e.offset;
  if (p + 30 > buf.length || buf.readUInt32LE(p) !== 0x04034b50) return null;
  const start = p + 30 + buf.readUInt16LE(p + 26) + buf.readUInt16LE(p + 28);
  const end = start + e.compressedSize;
  if (end > buf.length) return null;
  const data = buf.subarray(start, end);
  if (e.method === 0) return data.length <= maxBytes ? data : null;
  if (e.method !== 8) return null;
  try {
    // maxOutputLength bricht ab, bevor eine Zip-Bombe den Speicher füllt
    return zlib.inflateRawSync(data, { maxOutputLength: maxBytes });
  } catch {
    return null;
  }
}

/** Natürliche Reihenfolge (slide2 vor slide10) */
const byNumber = (a: ZipEntry, b: ZipEntry) => a.name.localeCompare(b.name, 'en', { numeric: true });

function officeText(buf: Buffer, wanted: (name: string) => boolean, breaks: RegExp, drop: RegExp[]): string {
  let budget = MAX_ZIP_TOTAL;
  const parts: string[] = [];
  let length = 0;
  for (const e of zipEntries(buf).filter((x) => wanted(x.name)).sort(byNumber)) {
    if (budget <= 0 || length >= MAX_TEXT) break;
    const raw = zipRead(buf, e, Math.min(MAX_ZIP_ENTRY, budget));
    if (!raw) continue;
    budget -= raw.length;
    let xml = raw.toString('utf8');
    for (const d of drop) xml = xml.replace(d, '');
    const t = xmlText(xml, breaks);
    parts.push(t);
    length += t.length;
  }
  return parts.join('\n');
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function xmlText(xml: string, breaks: RegExp): string {
  return xml
    .replace(breaks, '\n')
    .replace(/<(?:w:tab|text:tab|text:s|a:br)\b[^>]*\/?>/g, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (m, dec: string | undefined, hex: string | undefined, name: string | undefined) => {
      if (name) return ENTITIES[name] ?? m;
      const cp = dec ? Number(dec) : parseInt(hex!, 16);
      return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    });
}

/* ───────────────────────────── Text ───────────────────────────── */

/** UTF-8 (mit/ohne BOM), UTF-16 mit BOM, sonst Windows-1252/Latin-1 */
function decodeText(data: Buffer): string {
  if (data[0] === 0xff && data[1] === 0xfe) return new TextDecoder('utf-16le').decode(data);
  if (data[0] === 0xfe && data[1] === 0xff) return new TextDecoder('utf-16be').decode(data);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    return new TextDecoder('windows-1252').decode(data);
  }
}
