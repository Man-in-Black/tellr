/**
 * E-Mail → Inhalt einer Notiz: nur was die Mail selbst sagt. Zitierter Verlauf, Signatur, Layout-Tabellen,
 * versteckte Vorschautexte und externe Bilder (Zählpixel) fallen weg; Absätze, Listen, Links, Überschriften,
 * echte Tabellen und eingebettete Bilder bleiben. Weitergeleitetes bleibt erhalten – dort ist es der Inhalt.
 */
import type { MessageDetail } from '@tellr/shared';
import { linkifyText, sanitizeFragment } from '@/features/mail/sanitize';
import { escapeHtml, formatDateTime } from '@/lib/utils';

export interface MailNoteContent {
  /** HTML für den Editor; eingebettete Bilder stehen noch als cid:-Verweis darin */
  html: string;
  /** Zitierter Verlauf wurde weggelassen */
  quoteRemoved: boolean;
}

/** Größere Mails (meist eingebettete Bilder) nicht im Browser umbauen – dann nur der Text */
const MAX_HTML = 5_000_000;
const MAX_TEXT = 100_000;

const FORWARD_SUBJECT = /^\s*(?:wg|fw|fwd|wtr|tr)\s*(?:\[\d+\])?\s*:/i;
const FORWARD_TEXT = /weitergeleitete nachricht|forwarded message|weitergeleiteten nachricht|message transféré/i;
const ORIGINAL = /^\s*-{2,}\s*(?:original message|original appointment|ursprüngliche nachricht|ursprünglicher termin)\s*-{2,}/i;
/** „Am … schrieb …:“ / „On … wrote:“ */
const ATTRIBUTION = /^\s*(?:am|on|le)\s[^]{4,400}(?:schrieb|wrote|écrit)[^]{0,200}:?\s*$/i;
/** Kopf eines Outlook-Zitats: Von/Gesendet/Betreff kurz hintereinander */
const isOutlookHeader = (s: string) => /^\s*(?:von|from)\s*:/i.test(s) && /(?:gesendet|sent|datum|date)\s*:/i.test(s) && /(?:betreff|subject)\s*:/i.test(s);

const clean = (s: string) => s.replace(/[\u200B\u200C\u2060\uFEFF\u034F\u00AD]/g, '');
const hasText = (s: string | null | undefined) => !!clean(s ?? '').trim();

/* ───────────────────────────── Zitat und Signatur (HTML) ───────────────────────────── */

const HARD_QUOTE = '#divRplyFwdMsg, #appendonsend, #mail-editor-reference-message-container';
const SOFT_QUOTE = '.tellr-quote, .gmail_quote, .yahoo_quoted, .protonmail_quote, blockquote';
const SIGNATURE = '[data-signature], .tellr-signature, .gmail_signature, [data-smartmail="gmail_signature"], .moz-signature, #Signature, #ms-outlook-mobile-signature';

function textNodes(root: Node): Text[] {
  const walker = root.ownerDocument!.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: Text[] = [];
  while (walker.nextNode()) out.push(walker.currentNode as Text);
  return out;
}

/** Alles ab diesem Knoten (einschließlich) entfernen */
function cutFrom(body: HTMLElement, node: Node) {
  const range = body.ownerDocument.createRange();
  range.setStartBefore(node);
  range.setEnd(body, body.childNodes.length);
  range.deleteContents();
}

/** Einleitungszeile „Am … schrieb …:“ unmittelbar vor dem Zitat – liefert ihren ersten Knoten */
function attributionBefore(quote: Element): Node | null {
  let text = '';
  let start: Node | null = null;
  for (let n = quote.previousSibling; n && text.length < 700; n = n.previousSibling) {
    const own = n.textContent ?? '';
    if (!hasText(own)) {
      if (text) break; // Leerzeile vor der Einleitung
      continue;
    }
    text = own + text;
    start = n;
    if (ATTRIBUTION.test(text)) return start;
  }
  return null;
}

/** Stelle, ab der nur noch der zitierte Verlauf folgt; null = kein Zitat oder Antworten zwischen den Zitaten */
function quoteStart(body: HTMLElement): Node | null {
  const nodes = textNodes(body);
  const hard = body.querySelector(HARD_QUOTE);
  let first: Node | null = hard;
  for (let i = 0; i < nodes.length; i++) {
    const t = nodes[i]!;
    const v = t.data;
    if (first && !(first.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_PRECEDING)) break;
    if (ORIGINAL.test(v)) {
      first = t;
      break;
    }
    if (!/^\s*(?:von|from)\b/i.test(v)) continue;
    let head = '';
    for (let j = i; j < nodes.length && head.length < 1500; j++) head += nodes[j]!.data;
    if (isOutlookHeader(head.slice(0, 1500))) {
      first = t;
      break;
    }
  }

  // Als Zitat gekennzeichnete Blöcke: nur abschneiden, wenn danach nichts Eigenes mehr kommt
  const quotes = [...body.querySelectorAll(SOFT_QUOTE)].filter(
    (el) => !el.parentElement?.closest(SOFT_QUOTE) && (el.tagName !== 'BLOCKQUOTE' || el.getAttribute('type') === 'cite' || !!attributionBefore(el)),
  );
  const q = quotes[0];
  if (!q || (first && first.compareDocumentPosition(q) & Node.DOCUMENT_POSITION_FOLLOWING)) return first;
  const own = nodes.some(
    (t) => q.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING && !quotes.some((x) => x.contains(t)) && hasText(t.data) && !t.parentElement?.closest(SIGNATURE),
  );
  if (own) return null;
  return attributionBefore(q) ?? q;
}

/** Gehört die Stelle zu einer Weiterleitung? Dann ist das „Zitat“ der eigentliche Inhalt */
function isForwardedAt(body: HTMLElement, start: Node): boolean {
  let before = '';
  let after = '';
  for (const t of textNodes(body)) {
    if (start === t || start.contains(t) || start.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING) after += t.data;
    else before = (before + t.data).slice(-200);
    if (after.length > 200) break;
  }
  return FORWARD_TEXT.test(before) || FORWARD_TEXT.test(after.slice(0, 200));
}

function removeSignature(body: HTMLElement) {
  body.querySelectorAll(SIGNATURE).forEach((el) => el.remove());
  // „-- “ allein auf einer Zeile trennt die Signatur ab
  const mark = textNodes(body).find((t) => /^\s*--\s*$/.test(t.data) && !hasText(t.previousSibling?.textContent));
  if (mark) cutFrom(body, mark);
}

/* ───────────────────────────── Aufräumen: DOM → einfaches Editor-HTML ───────────────────────────── */

const BLOCKS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'CAPTION', 'CENTER', 'DD', 'DIV', 'DL', 'DT', 'FIGCAPTION', 'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT', 'TH', 'THEAD', 'TR', 'UL',
]);
const BLOCK_SELECTOR = [...BLOCKS].join(',').toLowerCase();
const MARKS: Record<string, string> = { B: 'strong', STRONG: 'strong', I: 'em', EM: 'em', U: 'u', S: 's', STRIKE: 's', DEL: 's', CODE: 'code' };
const HREF = /^(?:https?:\/\/|mailto:|tel:)/i;

/** Leerraum und Umbrüche am Rand eines Absatzes entfernen, höchstens eine Leerzeile dazwischen */
const tidy = (s: string) =>
  s
    .replace(/\s*<br>\s*/g, '<br>')
    .replace(/(?:<br>){3,}/g, '<br><br>')
    .replace(/^(?:<br>)+|(?:<br>)+$/g, '')
    .replace(/ {2,}/g, ' ')
    .trim();

/** Unsichtbares, vor allem der Vorschautext („Preheader“) von Newslettern */
const hidden = (el: HTMLElement) => el.hidden || el.style.display === 'none' || el.style.visibility === 'hidden' || /^0(?:px|pt|em)?$/.test(el.style.maxHeight);

function inline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return escapeHtml(clean((node as Text).data).replace(/[\s\u00a0]+/g, ' '));
  if (node.nodeType !== Node.ELEMENT_NODE) return '';
  const el = node as HTMLElement;
  if (hidden(el)) return '';
  const tag = el.tagName;
  if (tag === 'BR') return '<br>';
  if (tag === 'IMG') {
    const src = el.getAttribute('src')?.trim() ?? '';
    // Externe Bilder nie übernehmen: Die Notiz würde sie bei jedem Öffnen vom fremden Server laden
    return /^(?:cid:|data:image\/(?!svg))/i.test(src) ? `<img src="${escapeHtml(src)}" alt="${escapeHtml(el.getAttribute('alt') ?? '')}">` : '';
  }
  const inner = [...el.childNodes].map(inline).join('');
  if (!inner.trim()) return inner ? ' ' : '';
  if (tag === 'A') {
    const href = el.getAttribute('href')?.trim() ?? '';
    return HREF.test(href) && hasText(el.textContent) ? `<a href="${escapeHtml(href)}">${inner.trim()}</a>` : inner;
  }
  const mark = MARKS[tag];
  return mark && inner !== '<br>' ? `<${mark}>${inner}</${mark}>` : inner;
}

const cellsOf = (row: HTMLTableRowElement) => [...row.cells];

/** Echte Tabelle (Werte in Spalten) oder nur Layout? */
function isDataTable(t: HTMLTableElement): boolean {
  if (t.querySelector('table, h1, h2, h3, ul, ol, blockquote')) return false;
  const rows = [...t.rows].map((r) => cellsOf(r).map((c) => clean(c.textContent ?? '').trim()));
  const full = rows.filter((r) => r.filter(Boolean).length >= 2);
  return full.length >= 2 && rows.every((r) => r.length <= 12 && r.every((c) => c.length <= 400));
}

function dataTable(t: HTMLTableElement): string {
  const rows = [...t.rows]
    .filter((r) => hasText(r.textContent))
    .map((r) => {
      const cells = cellsOf(r).map((c) => {
        const tag = c.tagName === 'TH' ? 'th' : 'td';
        const span = c.colSpan > 1 && c.colSpan <= 12 ? ` colspan="${c.colSpan}"` : '';
        return `<${tag}${span}>${blocks(c) || '<p></p>'}</${tag}>`;
      });
      return `<tr>${cells.join('')}</tr>`;
    });
  return `<table><tbody>${rows.join('')}</tbody></table>`;
}

function listItems(el: HTMLElement): string {
  return [...el.children]
    .map((li) => {
      const c = blocks(li as HTMLElement);
      // Listenpunkte brauchen im Editor einen Absatz am Anfang
      return c ? `<li>${c.startsWith('<p>') ? c : `<p></p>${c}`}</li>` : '';
    })
    .join('');
}

function blocks(parent: HTMLElement): string {
  let out = '';
  let buf = '';
  const flush = () => {
    const p = tidy(buf);
    buf = '';
    if (p) out += `<p>${p}</p>`;
  };
  for (const n of parent.childNodes) {
    if (n.nodeType !== Node.ELEMENT_NODE) {
      buf += inline(n);
      continue;
    }
    const el = n as HTMLElement;
    const tag = el.tagName;
    if (hidden(el)) continue;
    if (!BLOCKS.has(tag) && !el.querySelector(BLOCK_SELECTOR)) {
      // Leerzeile (zwei Umbrüche) trennt Absätze
      if (tag === 'BR' && /<br>\s*$/.test(buf)) flush();
      else buf += inline(el);
      continue;
    }
    flush();
    // Schaltfläche in Newslettern: Link um eine kleine Tabelle
    const label = tag === 'A' ? clean(el.textContent ?? '').replace(/\s+/g, ' ').trim() : '';
    const href = label && label.length <= 200 ? (el.getAttribute('href')?.trim() ?? '') : '';
    if (HREF.test(href)) out += `<p><a href="${escapeHtml(href)}">${escapeHtml(label)}</a></p>`;
    else if (/^H[1-6]$/.test(tag)) {
      const h = tidy([...el.childNodes].map(inline).join(''));
      const level = Math.min(Number(tag[1]), 3);
      if (h) out += `<h${level}>${h}</h${level}>`;
    } else if (tag === 'HR') out += '<hr>';
    else if (tag === 'PRE') {
      if (hasText(el.textContent)) out += `<pre><code>${escapeHtml((el.textContent ?? '').replace(/\n$/, ''))}</code></pre>`;
    } else if (tag === 'UL' || tag === 'OL') {
      const items = listItems(el);
      if (items) out += `<${tag.toLowerCase()}>${items}</${tag.toLowerCase()}>`;
    } else if (tag === 'BLOCKQUOTE') {
      const c = blocks(el);
      if (c) out += `<blockquote>${c}</blockquote>`;
    } else if (tag === 'TABLE' && isDataTable(el as HTMLTableElement)) out += dataTable(el as HTMLTableElement);
    else out += blocks(el);
  }
  flush();
  return out;
}

/** Trennlinien am Rand und doppelte entfernen */
const trimRules = (html: string) => html.replace(/(?:<hr>){2,}/g, '<hr>').replace(/^(?:<hr>)+|(?:<hr>)+$/g, '');

function fromHtml(html: string, forward: boolean): MailNoteContent {
  const parse = () => new DOMParser().parseFromString(sanitizeFragment(html), 'text/html').body;
  const body = parse();
  let quoteRemoved = false;
  if (!forward) {
    const start = quoteStart(body);
    if (start && !isForwardedAt(body, start)) {
      cutFrom(body, start);
      quoteRemoved = true;
    }
    removeSignature(body);
  }
  const out = trimRules(blocks(body));
  if (out || forward) return { html: out, quoteRemoved };
  // Nichts Eigenes übrig (nur Zitat oder Signatur): dann lieber alles
  return { html: trimRules(blocks(parse())), quoteRemoved: false };
}

/* ───────────────────────────── Nur-Text-Mails ───────────────────────────── */

function textBlocks(text: string): string {
  const out: string[] = [];
  let para: string[] = [];
  let quote: string[] = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(linkifyText).join('<br>')}</p>`);
    if (quote.length) out.push(`<blockquote>${textBlocks(quote.join('\n'))}</blockquote>`);
    para = [];
    quote = [];
  };
  for (const line of text.split('\n')) {
    if (/^\s*>/.test(line)) {
      if (para.length) flush();
      quote.push(line.replace(/^\s*>\s?/, ''));
    } else {
      if (quote.length) flush();
      if (line.trim()) para.push(line.trimEnd());
      else flush();
    }
  }
  flush();
  return out.join('');
}

/** Zeile, ab der nur noch zitiert wird (-1 = keine) */
function textQuoteStart(lines: string[]): number {
  const head = lines.findIndex((l, i) => ORIGINAL.test(l) || (/^\s*\*?(?:von|from)\s*:/i.test(l) && isOutlookHeader(lines.slice(i, i + 8).join('\n').replace(/\*/g, ''))));
  const first = lines.findIndex((l) => /^\s*>/.test(l));
  if (first < 0 || (head >= 0 && head < first)) return head;
  // Antworten zwischen den Zitaten: alles behalten
  if (lines.slice(first).some((l) => l.trim() && !/^\s*>/.test(l))) return head;
  let start = first;
  for (let i = first - 1; i >= 0 && first - i <= 5; i--) {
    if (ATTRIBUTION.test(lines.slice(i, first).join('\n'))) {
      start = i;
      break;
    }
  }
  return start;
}

function fromText(text: string, forward: boolean): MailNoteContent {
  const all = text.replace(/\r\n?/g, '\n').slice(0, MAX_TEXT).split('\n');
  let lines = all;
  let quoteRemoved = false;
  if (!forward) {
    // Signatur unter dem Zitat zählt nicht als eigener Text, deshalb zuerst
    const sig = lines.findIndex((l) => /^--\s?$/.test(l));
    if (sig >= 0) lines = lines.slice(0, sig);
    const start = textQuoteStart(lines);
    if (start >= 0 && !FORWARD_TEXT.test(lines.slice(Math.max(0, start - 3), start + 2).join('\n'))) {
      lines = lines.slice(0, start);
      quoteRemoved = true;
    } else if (sig >= 0) quoteRemoved = all.slice(sig).some((l) => /^\s*>/.test(l) || ORIGINAL.test(l));
  }
  const html = textBlocks(lines.join('\n'));
  return html ? { html, quoteRemoved } : { html: textBlocks(all.join('\n')), quoteRemoved: false };
}

/* ───────────────────────────── Notiz ───────────────────────────── */

/** Inhalt der Notiz: Absender/Datum, Text der Mail, Namen der Anhänge */
export function mailNoteContent(m: MessageDetail, fromLabel: string): MailNoteContent {
  const plain = m.text || m.preview || '';
  const forward = FORWARD_SUBJECT.test(m.subject ?? '');
  let body: MailNoteContent = { html: '', quoteRemoved: false };
  if (m.html && m.html.length <= MAX_HTML) body = fromHtml(m.html, forward);
  if (!body.html) body = fromText(plain, forward);

  const meta = [fromLabel && `<strong>Von:</strong> ${escapeHtml(fromLabel)}`, m.date && `<strong>Datum:</strong> ${escapeHtml(formatDateTime(m.date))}`].filter(Boolean).join('<br>');
  const files = m.attachments.filter((a) => !a.inline && a.filename).map((a) => escapeHtml(a.filename));
  return {
    html: `${meta ? `<p>${meta}</p><hr>` : ''}${body.html}${files.length ? `<p><strong>${files.length === 1 ? 'Anhang' : 'Anhänge'}:</strong> ${files.join(', ')}</p>` : ''}`,
    quoteRemoved: body.quoteRemoved,
  };
}
