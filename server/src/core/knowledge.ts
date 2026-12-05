/**
 * Hilfen für Wissensquellen des KI-Chats (Hook `knowledgeSources`) und den Wochenrückblick
 * (Hook `reviewSources`): Stichwörter zerlegen, Treffer bewerten, Datumsangaben formatieren.
 */

/** Häufige Füllwörter, die bei der Stichwortsuche nichts bringen */
const STOPWORDS = new Set(
  'der die das den dem des ein eine einer eines einem einen und oder aber mit von vom zu zum zur im in am an auf aus bei für fuer über ueber unter nach vor bis ist sind war waren wird werden hat haben wie was wer wo wann warum welche welcher welches nicht kein keine noch schon auch nur mal mir mich mein meine meinen ich du er sie es wir ihr uns euch the and or of to for in on at is are re aw fw wg fwd'.split(
    ' ',
  ),
);

/** Stichwörter einer Suchanfrage (kleingeschrieben, ohne Füllwörter, höchstens 8) */
export function searchTerms(query: string): string[] {
  const out: string[] = [];
  for (const raw of query.toLocaleLowerCase('de').split(/[^\p{L}\p{N}@._-]+/u)) {
    const t = raw.replace(/^[._-]+|[._-]+$/g, '');
    if (t.length < 2 || STOPWORDS.has(t) || out.includes(t)) continue;
    out.push(t);
    if (out.length >= 8) break;
  }
  return out;
}

/** Anzahl der Stichwörter, die im Text vorkommen (0 = kein Treffer) */
export function matchScore(text: string, terms: string[]): number {
  if (!terms.length) return 0;
  const lower = text.toLocaleLowerCase('de');
  return terms.reduce((n, t) => n + (lower.includes(t) ? 1 : 0), 0);
}

/** Text auf `max` Zeichen kürzen (an Wortgrenze, mit „…“) */
export function clip(text: string, max: number): string {
  const flat = text.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.7 ? cut.slice(0, space) : cut).trimEnd()} …`;
}

/** Ausschnitt um den ersten Treffer eines Stichworts */
export function snippet(text: string, terms: string[], max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const lower = flat.toLocaleLowerCase('de');
  const at = Math.min(...terms.map((t) => lower.indexOf(t)).filter((i) => i >= 0), Infinity);
  if (!Number.isFinite(at) || at < max / 3) return clip(flat, max);
  const start = Math.max(0, at - Math.floor(max / 3));
  return `… ${clip(flat.slice(start), max)}`;
}

/** Gültige IANA-Zeitzone, sonst die des Servers */
export function safeTimeZone(tz: string | undefined): string {
  if (tz) {
    try {
      new Intl.DateTimeFormat('de-DE', { timeZone: tz });
      return tz;
    } catch {
      /* ungültig */
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

/** „Mo, 08.12.2026“ – bei reinen Datumsangaben (YYYY-MM-DD) ohne Zeitzonenverschiebung */
export function formatDay(iso: string, timeZone: string): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(dateOnly ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', timeZone: dateOnly ? 'UTC' : timeZone }).format(d);
}

/** „Mo, 08.12.2026, 10:00“ */
export function formatDateTime(iso: string, timeZone: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return formatDay(iso, timeZone);
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone }).format(d);
}

/** „10:00“ */
export function formatTime(iso: string, timeZone: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone }).format(d);
}

/** Liegt der Zeitpunkt (ISO oder YYYY-MM-DD) im Zeitraum [start, end)? */
export function inRange(iso: string | null | undefined, range: { start: string; end: string }): boolean {
  if (!iso) return false;
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00Z` : iso);
  return Number.isFinite(t) && t >= Date.parse(range.start) && t < Date.parse(range.end);
}

/** Link in den Mail-Bereich der Oberfläche (gleiches Format wie web/src/features/mail/links.ts) */
export function messagePath(r: { accountId: string; folderId: string; id: string }): string {
  const b = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
  return `/mail/f/${encodeURIComponent(r.accountId)}/${b(r.folderId)}?m=${[r.accountId, r.folderId, r.id].map(b).join('.')}`;
}

/** Promise mit Zeitlimit – liefert `fallback`, wenn es zu lange dauert */
export function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([p, t]).finally(() => clearTimeout(timer));
}
