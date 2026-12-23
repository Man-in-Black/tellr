/**
 * Übersetzt Suchbefehle der Eingabe (Zerlegung: @tellr/shared search-query.ts) in Index-Filter:
 *   from:anna  to:bob@x.de  subject:rechnung  filename:angebot  type:pdf,word  has:attachment
 *   is:unread|read|flagged  in:inbox|sent|drafts|archive|trash|junk|<Ordnername>
 *   after:2026-01-31  before:31.12.2025  on:heute  newer:7d  older:1y  larger:5mb  smaller:100kb
 *   importance:high  "exakte Phrase"  -wort und -befehl:wert schließen aus
 * Deutsche Varianten: von: an: betreff: hat:anhang ist:ungelesen größer:5mb wichtigkeit:hoch …
 */
import { attachmentTypeByName, searchFolderRole, tokenizeSearch, type MessageSummary, type SearchToken } from '@tellr/shared';
import { q } from './meili.js';

/** Suche nur in einem Feld – läuft als eigene Index-Abfrage (siehe SearchIndexer.search) */
export interface ScopedText {
  field: 'subject' | 'attachments';
  text: string;
  negated: boolean;
}

export interface ParsedQuery {
  /** Freitext für die Volltextsuche */
  text: string;
  /** Meilisearch-Filterausdrücke (UND-verknüpft) */
  filters: string[];
  scoped: ScopedText[];
  /** Dieselben Filter für Live-Treffer beim Anbieter, soweit an den Kopfdaten prüfbar */
  checks: ((m: MessageSummary) => boolean)[];
  /** Suchbefehle, die ohne Index nicht prüfbar sind */
  indexOnly: string[];
}

/** Mitternacht (Sekunden) des Kalendertags in der Zeitzone; Tag/Monat dürfen überlaufen */
function midnight(y: number, month: number, day: number, timeZone: string): number {
  const utc = Date.UTC(y, month - 1, day);
  const offset = (at: number) => {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
        .formatToParts(at)
        .map((x) => [x.type, Number(x.value)]),
    ) as Record<string, number>;
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!) - at;
  };
  // Zweiter Schritt: am Tag einer Zeitumstellung gilt um Mitternacht ggf. ein anderer Versatz
  return (utc - offset(utc - offset(utc))) / 1000;
}

/** Zeitraum [start, end) in Sekunden für einen Tag oder ein Jahr */
function parseDate(value: string, timeZone: string): { start: number; end: number } | null {
  const v = value.trim().toLowerCase();
  const day = (y: number, m: number, d: number) =>
    y >= 1970 && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? { start: midnight(y, m, d, timeZone), end: midnight(y, m, d + 1, timeZone) } : null;
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return day(Number(m[1]), Number(m[2]), Number(m[3]));
  m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return day(Number(m[3]), Number(m[2]), Number(m[1]));
  m = v.match(/^(\d{4})$/);
  if (m && Number(m[1]) >= 1970) return { start: midnight(Number(m[1]), 1, 1, timeZone), end: midnight(Number(m[1]) + 1, 1, 1, timeZone) };
  const back = /^(heute|today)$/.test(v) ? 0 : /^(gestern|yesterday)$/.test(v) ? 1 : null;
  if (back === null) return null;
  const [y, mo, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()).split('-').map(Number);
  return day(y!, mo!, d!) && { start: midnight(y!, mo!, d! - back, timeZone), end: midnight(y!, mo!, d! - back + 1, timeZone) };
}

/** „7d“, „2w“, „6m“, „1y“ (deutsch: t, w, m, j) → Sekunden */
function parseAge(v: string): number | null {
  const m = v.trim().match(/^(\d{1,4})(d|t|w|m|y|j)$/i);
  if (!m) return null;
  const days = { d: 1, t: 1, w: 7, m: 30, y: 365, j: 365 }[m[2]!.toLowerCase() as 'd'];
  return Number(m[1]) * days * 86400;
}

/** „5mb“, „500kb“, „1,5 MB“ → Bytes (ohne Einheit: Bytes) */
function parseSize(v: string): number | null {
  const m = v.trim().match(/^(\d{1,9}(?:[.,]\d{1,3})?)\s*(k|kb|m|mb|g|gb|b)?$/i);
  if (!m) return null;
  const unit = { k: 1024, m: 1024 ** 2, g: 1024 ** 3, b: 1 }[(m[2] ?? 'b')[0]!.toLowerCase() as 'k'];
  return Math.round(Number(m[1]!.replace(',', '.')) * unit);
}

/** Zerlegt Text in Suchbegriffe für die Felder fromTerms/toTerms */
export function terms(...values: (string | undefined)[]): string[] {
  const out = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const lower = v.toLowerCase();
    out.add(lower);
    for (const t of lower.split(/[^\p{L}\p{N}]+/u)) if (t.length > 1) out.add(t);
    const at = lower.indexOf('@');
    if (at > 0) out.add(lower.slice(at + 1)); // Domain
  }
  return [...out];
}

interface Condition {
  filter: string;
  /** fehlt = nur mit Index prüfbar */
  check?: (m: MessageSummary) => boolean;
}

/** Name, Adresse oder Domain; mehrere Wörter müssen alle vorkommen */
function person(field: 'fromTerms' | 'toTerms', value: string, of: (m: MessageSummary) => (string | undefined)[]): Condition | null {
  const v = value.trim().toLowerCase();
  if (!v) return null;
  const words = v.split(/[\s,]+/).filter((w) => w.length > 1);
  const all = words.length > 1 ? ` OR (${words.map((w) => `${field} = ${q(w)}`).join(' AND ')})` : '';
  return {
    filter: `(${field} = ${q(v)}${all})`,
    check: (m) => {
      const have = new Set(terms(...of(m)));
      return have.has(v) || (words.length > 1 && words.every((w) => have.has(w)));
    },
  };
}

function condition(t: SearchToken, timeZone: string): Condition | null {
  const value = t.value.trim();
  const v = value.toLowerCase();
  const sent = (m: MessageSummary) => new Date(m.date).getTime() / 1000;
  switch (t.key) {
    case 'from':
      return person('fromTerms', value, (m) => [m.from?.name, m.from?.address]);
    case 'to':
      return person('toTerms', value, (m) => [...(m.to ?? []), ...(m.cc ?? [])].flatMap((a) => [a.name, a.address]));
    case 'has':
      return /^(attachment|attachments|anhang|anhänge|anhaenge)$/.test(v) ? { filter: 'hasAttachments = true', check: (m) => m.hasAttachments } : null;
    case 'type': {
      const types = v.split(',').map(attachmentTypeByName).filter((x) => x !== undefined);
      return types.length ? { filter: `attachmentTypes IN [${types.map(q).join(', ')}]` } : null;
    }
    case 'is':
      if (/^(unread|ungelesen|neu)$/.test(v)) return { filter: 'seen = false', check: (m) => !m.seen };
      if (/^(read|gelesen)$/.test(v)) return { filter: 'seen = true', check: (m) => m.seen };
      if (/^(flagged|starred|markiert|wichtig)$/.test(v)) return { filter: 'flagged = true', check: (m) => m.flagged };
      return null;
    case 'in': {
      const role = searchFolderRole(v);
      if (role) return { filter: `folderRole = ${q(role)}` };
      return v ? { filter: `folderKey = ${q(v)}` } : null;
    }
    case 'importance': {
      const level = /^(high|hoch)$/.test(v) ? 'high' : /^(low|niedrig)$/.test(v) ? 'low' : /^normal$/.test(v) ? 'normal' : null;
      return level && { filter: `importance = ${q(level)}`, check: (m) => m.importance === level };
    }
    case 'after':
    case 'before':
    case 'on': {
      const d = parseDate(value, timeZone);
      if (!d) return null;
      if (t.key === 'after') return { filter: `date >= ${d.start}`, check: (m) => sent(m) >= d.start };
      // „bis 31.12.“ schließt den Tag ein, „vor 2025“ das Jahr nicht
      const end = t.key === 'before' && /^\d{4}$/.test(v) ? d.start : d.end;
      if (t.key === 'before') return { filter: `date < ${end}`, check: (m) => sent(m) < end };
      return { filter: `(date >= ${d.start} AND date < ${end})`, check: (m) => sent(m) >= d.start && sent(m) < end };
    }
    case 'newer':
    case 'older': {
      const age = parseAge(value);
      if (age === null) return null;
      const at = Math.floor(Date.now() / 1000) - age;
      return t.key === 'newer' ? { filter: `date >= ${at}`, check: (m) => sent(m) >= at } : { filter: `date < ${at}`, check: (m) => sent(m) < at };
    }
    case 'larger':
    case 'smaller': {
      const n = parseSize(value);
      if (n === null) return null;
      return t.key === 'larger'
        ? { filter: `size > ${n}`, check: (m) => m.size !== undefined && m.size > n }
        : { filter: `size < ${n}`, check: (m) => m.size !== undefined && m.size < n };
    }
    default:
      return null;
  }
}

export function parseQuery(input: string, timeZone = 'UTC'): ParsedQuery {
  const out: ParsedQuery = { text: '', filters: [], scoped: [], checks: [], indexOnly: [] };
  const text: string[] = [];
  for (const t of tokenizeSearch(input)) {
    if (!t.key) {
      if (t.value.trim()) text.push(t.raw);
      continue;
    }
    if (t.key === 'subject' || t.key === 'filename') {
      const value = t.value.trim();
      if (!value) continue;
      out.scoped.push({ field: t.key === 'subject' ? 'subject' : 'attachments', text: value, negated: t.negated });
      if (t.key === 'filename') out.indexOnly.push(t.raw);
      else {
        const words = value.toLowerCase().split(/\s+/);
        out.checks.push((m) => words.every((w) => (m.subject ?? '').toLowerCase().includes(w)) !== t.negated);
      }
      continue;
    }
    // Unvollständige oder unbekannte Werte (z. B. beim Tippen) schränken nicht ein
    const c = condition(t, timeZone);
    if (!c) continue;
    out.filters.push(t.negated ? `NOT ${c.filter}` : c.filter);
    const { check } = c;
    if (check) out.checks.push((m) => check(m) !== t.negated);
    else out.indexOnly.push(t.raw);
  }
  out.text = text.join(' ');
  return out;
}

/** Entfernt Suchbefehle – für Anbieter ohne Index (Live-Suche). Betreffwörter bleiben als Suchtext erhalten. */
export function plainText(input: string): string {
  return tokenizeSearch(input)
    .filter((t) => !t.negated && (!t.key || t.key === 'subject'))
    .map((t) => t.value.replace(/"/g, '').trim())
    .filter(Boolean)
    .join(' ');
}

/** Filtert Live-Treffer der Anbieter nach denselben Suchbefehlen; `ignored` = ohne Index nicht prüfbar */
export function filterLive(input: string, items: MessageSummary[], timeZone?: string): { items: MessageSummary[]; ignored: string[] } {
  const p = parseQuery(input, timeZone);
  const without = tokenizeSearch(input).filter((t) => !t.key && t.negated && t.value.trim());
  const hit = (m: MessageSummary, word: string) => `${m.subject} ${m.preview ?? ''} ${m.from?.name ?? ''} ${m.from?.address ?? ''}`.toLowerCase().includes(word);
  return {
    items: items.filter((m) => p.checks.every((c) => c(m)) && !without.some((t) => hit(m, t.value.trim().toLowerCase()))),
    ignored: p.indexOnly,
  };
}
