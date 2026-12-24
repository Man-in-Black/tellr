/**
 * Kontakt-Zeitstrahl: Bausteine für Quellen (Nummern- und Adressvergleich, Links in Tellr) sowie
 * Auflösen der angefragten Person/Firma über die Kontakte und das parallele Abfragen aller Quellen
 * mit Zeitlimit (Hook `timelineSources`).
 */
import type { Contact, TimelineItem, TimelineMode, TimelineResult, TimelineSourceInfo, TimelineSubject } from '@tellr/shared';
import { AppError } from './errors.js';
import { domainMatchable, domainOf } from './freemail.js';
import type { ContactSource, TimelineQuery, TimelineSource } from './hooks.js';
import type { ModuleContext } from './module.js';
import { within } from './contact-search.js';
import { isEmailAddress as isEmail } from './text.js';

/* ───────────────────────────── Vergleich ───────────────────────────── */

/** So viele Endziffern müssen übereinstimmen („+49 30 1234567“ = „030 1234567“) */
const MATCH_DIGITS = 9;
/** Kürzere Nummern sind Nebenstellen oder Sonderrufnummern */
const MIN_DIGITS = 6;

/** Vergleichsschlüssel einer Rufnummer (letzte Ziffern) oder null, wenn zu kurz */
export function phoneKey(raw: string | null | undefined): string | null {
  const digits = (raw ?? '').replace(/\(0\)/g, '').replace(/\D/g, '');
  if (digits.length < MIN_DIGITS) return null;
  return digits.slice(-MATCH_DIGITS);
}

/** Kleinbuchstaben, ohne Akzente, Rechtsformen und Satzzeichen – für Namens- und Firmenvergleiche */
export function normalizeName(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/\b(gmbh|mbh|ug|ag|kg|ohg|gbr|e\.?\s?v|e\.?\s?k|co|inc|ltd|llc|haftungsbeschrankt)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** Passen zwei Firmennamen zueinander? (gleich oder einer enthält den anderen als ganze Wörter, mindestens 3 Zeichen) */
export function companyMatches(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normalizeName(a);
  const y = normalizeName(b);
  if (x.length < 3 || y.length < 3) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  return short.length >= 4 && ` ${long} `.includes(` ${short} `);
}

/** Erster Teil der Domain als Firmenkennung („acme“ aus „mail.acme.de“ → „acme“), mindestens 4 Zeichen */
export function domainLabel(domain: string | null | undefined): string | null {
  if (!domain) return null;
  const parts = domain.split('.').filter(Boolean);
  const label = parts.length >= 2 ? parts[parts.length - 2]! : parts[0];
  return label && label.length >= 4 ? label : null;
}

/** Gehört die Adresse zur Anfrage (eine der Adressen bzw. – bei einer Firma – deren Domain)? */
export function addressMatches(address: string | null | undefined, q: Pick<TimelineQuery, 'emails' | 'domain'>): boolean {
  const a = (address ?? '').trim().toLowerCase();
  if (!a.includes('@')) return false;
  if (q.emails.includes(a)) return true;
  return !!q.domain && domainOf(a) === q.domain;
}

/** Suchbegriffe für Textsuchen: die Domain bei einer Firma, sonst die Adressen */
export function addressTerms(q: Pick<TimelineQuery, 'mode' | 'emails' | 'domain'>, max = 5): string[] {
  if (q.mode === 'company' && q.domain) return [q.domain];
  return q.emails.slice(0, max);
}

/** LIKE-Muster mit maskierten Platzhaltern (ESCAPE '\\') */
export const likeTerm = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/* ───────────────────────────── Links in Tellr ───────────────────────────── */

const b64url = (s: string) => Buffer.from(s, 'utf8').toString('base64url');

/** Link, der den Ordner öffnet und die Nachricht anzeigt (wie messageUrl im Frontend) */
export function mailPath(accountId: string, folderId: string, messageId: string): string {
  return `/mail/f/${encodeURIComponent(accountId)}/${b64url(folderId)}?m=${[accountId, folderId, messageId].map(b64url).join('.')}`;
}

/** Link auf einen Termin im Kalender (wie eventUrl im Frontend) */
export function eventPath(e: { id: string; accountId: string; calendarId: string; start: string }): string {
  return `/calendar?${new URLSearchParams({ event: e.id, acc: e.accountId, cal: e.calendarId, date: e.start }).toString()}`;
}

/** Datum (YYYY-MM-DD) bzw. Zeitstempel in ISO umwandeln; ungültig → null */
export function toIso(v: string | null | undefined): string | null {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

/* ───────────────────────────── Kontakte ───────────────────────────── */

const INDEX_TTL = 10 * 60_000;
const MAX_CONTACTS_PER_BOOK = 5000;
/** Höchstens so lange auf die Kontakte warten – danach ohne Ergänzung (der Abruf läuft weiter und füllt den Zwischenspeicher) */
const CONTACTS_WAIT_MS = 4000;

interface ContactIndex {
  byEmail: Map<string, Contact[]>;
  byPhone: Map<string, Contact[]>;
  byDomain: Map<string, Contact[]>;
  all: Contact[];
}

interface IndexEntry {
  at: number;
  data: Promise<ContactIndex>;
  /** Zuletzt fertig aufgebauter Stand – wird während des Neuaufbaus weiter geliefert */
  ready: ContactIndex | null;
}

const indexes = new Map<string, IndexEntry>();

async function allContacts(ctx: ModuleContext, userId: string): Promise<Contact[]> {
  const out: Contact[] = [];
  await Promise.all(
    ctx.accounts.withCapability(userId, 'contacts').map(async (a) => {
      try {
        const c = ctx.accounts.providersFor(a).contacts!;
        for (const book of await c.listAddressBooks()) {
          let cursor: string | undefined;
          let n = 0;
          do {
            const page = await c.listContacts(book.id, { cursor, limit: 1000 });
            out.push(...page.items);
            n += page.items.length;
            cursor = page.nextCursor ?? undefined;
          } while (cursor && n < MAX_CONTACTS_PER_BOOK);
        }
      } catch (err) {
        ctx.log.debug({ err, accountId: a.id }, 'Zeitstrahl: Kontakte nicht lesbar');
      }
    }),
  );
  for (const s of ctx.hooks.contactSources) {
    try {
      if (s.available(userId)) out.push(...(await s.listContacts(userId)));
    } catch (err) {
      ctx.log.debug({ err, source: s.id }, 'Zeitstrahl: Kontaktquelle nicht lesbar');
    }
  }
  return out;
}

function buildContactIndex(all: Contact[]): ContactIndex {
  const idx: ContactIndex = { byEmail: new Map(), byPhone: new Map(), byDomain: new Map(), all };
  const add = (m: Map<string, Contact[]>, k: string, c: Contact) => {
    const list = m.get(k);
    if (!list) m.set(k, [c]);
    else if (!list.includes(c)) list.push(c);
  };
  for (const c of all) {
    for (const e of c.emails) {
      const a = e.address.trim().toLowerCase();
      if (!a.includes('@')) continue;
      add(idx.byEmail, a, c);
      add(idx.byDomain, domainOf(a), c);
    }
    for (const p of c.phones) {
      const k = phoneKey(p.number);
      if (k) add(idx.byPhone, k, c);
    }
  }
  return idx;
}

const sourceAvailable = (s: ContactSource, userId: string) => {
  try {
    return s.available(userId);
  } catch {
    return false;
  }
};

/** Kontaktindex des Benutzers; abgelaufen → im Hintergrund neu aufbauen und bis dahin den alten Stand liefern */
function contactIndex(ctx: ModuleContext, userId: string): Promise<ContactIndex> {
  // Je Auswahl verfügbarer Konten und Kontaktquellen ein eigener Stand: Was gilt, kann von der Anfrage abhängen
  const accounts = ctx.accounts.withCapability(userId, 'contacts').map((a) => a.id);
  const key = [userId, ...accounts, ...ctx.hooks.contactSources.filter((s) => sourceAvailable(s, userId)).map((s) => s.id)].join('\u0000');
  let entry = indexes.get(key);
  if (!entry || Date.now() - entry.at >= INDEX_TTL) {
    const data = allContacts(ctx, userId).then(buildContactIndex);
    const next: IndexEntry = { at: Date.now(), data, ready: entry?.ready ?? null };
    entry = next;
    indexes.set(key, next);
    data.then(
      (idx) => {
        next.ready = idx;
      },
      () => {
        if (indexes.get(key) !== next) return;
        // Fehlgeschlagen: alten Stand behalten, beim nächsten Zugriff erneut versuchen
        if (next.ready) next.at = 0;
        else indexes.delete(key);
      },
    );
  }
  return entry.ready ? Promise.resolve(entry.ready) : entry.data;
}

/** Alle Kontakte des Benutzers mit dieser Rufnummer (Konten mit Kontakten und Kontaktquellen) */
export async function contactsByPhone(ctx: ModuleContext, userId: string, number: string | null | undefined): Promise<Contact[]> {
  const k = phoneKey(number);
  if (!k) return [];
  return (await contactIndex(ctx, userId)).byPhone.get(k) ?? [];
}

/**
 * Firmen aus den Kontakten des Benutzers: Domain → Kontakte mit Adressen dieser Domain (ohne Freemailer und ohne die
 * eigene Domain). wait: höchstens so lange auf einen noch nicht aufgebauten Index warten (dann leer).
 */
export async function contactsByCompanyDomain(
  ctx: ModuleContext,
  user: { id: string; email: string },
  opts: { wait?: number } = {},
): Promise<Map<string, Contact[]>> {
  const empty: ContactIndex = { byEmail: new Map(), byPhone: new Map(), byDomain: new Map(), all: [] };
  const idx = await within<ContactIndex>(contactIndex(ctx, user.id), opts.wait ?? CONTACTS_WAIT_MS, empty);
  const out = new Map<string, Contact[]>();
  for (const [d, list] of idx.byDomain) if (domainMatchable(d, user.email)) out.set(d, list);
  return out;
}

/** Kontakte im Hintergrund vorladen (z. B. damit die Anrufererkennung nicht warten muss) */
export function warmContactIndex(ctx: ModuleContext, userId: string) {
  void contactIndex(ctx, userId).catch(() => undefined);
}

/* ───────────────────────────── Anfrage auflösen ───────────────────────────── */

const MAX_EMAILS = 20;
const MAX_PHONES = 20;

const cleanEmail = (v: string) => v.trim().toLowerCase().replace(/^mailto:/, '');

function pushUnique(list: string[], v: string | null | undefined, max: number, key: (s: string) => string | null = (s) => s) {
  if (!v || list.length >= max) return;
  const k = key(v);
  if (k === null) return;
  if (!list.some((x) => key(x) === k)) list.push(v);
}

const contactName = (c: Contact) => c.displayName?.trim() || [c.firstName, c.lastName].filter(Boolean).join(' ').trim() || null;

export interface TimelineInput {
  mode: TimelineMode;
  emails: string[];
  phones: string[];
  name?: string | null;
  company?: string | null;
  /** Firmen-Domain direkt (z. B. von der Firmenseite) – gilt nur, wenn sie zuordenbar ist */
  domain?: string | null;
}

/**
 * Person bzw. Firma der Anfrage über die Kontakte ergänzen: weitere Adressen und Nummern derselben
 * Person, Name und Firma; bei einer Firma alle Kontakte mit derselben Domain bzw. demselben Firmennamen.
 */
export async function resolveSubject(ctx: ModuleContext, user: { id: string; email: string }, input: TimelineInput): Promise<TimelineSubject> {
  const emails: string[] = [];
  const phones: string[] = [];
  for (const e of input.emails) {
    const a = cleanEmail(e);
    if (isEmail(a)) pushUnique(emails, a, MAX_EMAILS);
  }
  for (const p of input.phones) pushUnique(phones, p.trim().slice(0, 50), MAX_PHONES, phoneKey);
  let name = input.name?.trim() || null;
  let company = input.company?.trim() || null;

  const idx = await within<ContactIndex | null>(contactIndex(ctx, user.id), CONTACTS_WAIT_MS, null);

  // Person: Kontakte mit einer der Adressen oder Nummern
  const person: Contact[] = [];
  if (idx) {
    for (const e of emails) for (const c of idx.byEmail.get(e) ?? []) if (!person.includes(c)) person.push(c);
    for (const p of phones) {
      const k = phoneKey(p);
      for (const c of (k && idx.byPhone.get(k)) || []) if (!person.includes(c)) person.push(c);
    }
    for (const c of person.slice(0, 5)) {
      for (const e of c.emails) {
        const a = cleanEmail(e.address);
        if (isEmail(a)) pushUnique(emails, a, MAX_EMAILS);
      }
      for (const p of c.phones) pushUnique(phones, p.number, MAX_PHONES, phoneKey);
      name ??= contactName(c);
      company ??= c.company?.trim() || null;
    }
  }

  const given = input.domain?.trim().toLowerCase().replace(/^@+/, '') || null;
  const domain = (given && domainMatchable(given, user.email) ? given : null) ?? emails.map(domainOf).find((d) => domainMatchable(d, user.email)) ?? null;
  const subject: TimelineSubject = { mode: input.mode, name, company, emails, phones, domain, companyAvailable: !!domain || !!company };
  if (input.mode === 'person') return subject;

  // Firma: Kontakte derselben Domain bzw. desselben Firmennamens
  const companyEmails: string[] = [];
  const companyPhones: string[] = [];
  if (domain) for (const e of emails) if (domainOf(e) === domain) pushUnique(companyEmails, e, MAX_EMAILS * 2);
  if (!domain) for (const e of emails) pushUnique(companyEmails, e, MAX_EMAILS * 2);
  for (const p of phones) pushUnique(companyPhones, p, MAX_PHONES * 2, phoneKey);
  if (idx) {
    const members = new Set<Contact>(domain ? (idx.byDomain.get(domain) ?? []) : []);
    if (company) for (const c of idx.all) if (c.company && companyMatches(c.company, company)) members.add(c);
    for (const c of members) {
      for (const e of c.emails) {
        const a = cleanEmail(e.address);
        // Mit Firmen-Domain nur deren Adressen (keine privaten Freemail-Adressen); ohne Domain alle Adressen der über den Firmennamen gefundenen Kontakte
        if (isEmail(a) && (!domain || domainOf(a) === domain)) pushUnique(companyEmails, a, MAX_EMAILS * 2);
      }
      for (const p of c.phones) pushUnique(companyPhones, p.number, MAX_PHONES * 2, phoneKey);
      company ??= c.company?.trim() || null;
    }
  }
  return { ...subject, company, emails: companyEmails, phones: companyPhones, companyAvailable: !!domain || !!company };
}

/* ───────────────────────────── Quellen abfragen ───────────────────────────── */

export const TIMELINE_DEFAULT_TIMEOUT = 8000;

/** Fehlermeldung für die Oberfläche: eigene Meldungen der Module ja, interne Details nein */
function sourceError(err: unknown): string {
  if (err instanceof AppError) return err.message;
  return 'Quelle nicht erreichbar';
}

/**
 * Alle (bzw. die gewünschten) Quellen parallel abfragen, jede mit Zeitlimit. Fehler oder
 * Zeitüberschreitung einer Quelle landen in `sources`, die übrigen Einträge kommen trotzdem.
 */
export async function runTimeline(
  ctx: ModuleContext,
  userId: string,
  subject: TimelineSubject,
  opts: { from: string; to: string; limit: number; timeoutMs: number; sources?: string[] },
): Promise<TimelineResult> {
  const wanted = opts.sources?.length ? new Set(opts.sources) : null;
  const sources = ctx.hooks.timelineSources.filter((s) => {
    if (wanted && !wanted.has(s.id)) return false;
    try {
      return !s.available || s.available(userId);
    } catch {
      return false;
    }
  });
  const ask = async (s: TimelineSource): Promise<{ info: TimelineSourceInfo; items: TimelineItem[] }> => {
    const started = Date.now();
    const controller = new AbortController();
    const query: TimelineQuery = {
      mode: subject.mode,
      emails: subject.emails,
      phones: subject.phones,
      domain: subject.mode === 'company' ? subject.domain : null,
      companyDomain: subject.domain,
      name: subject.name,
      company: subject.company,
      from: opts.from,
      to: opts.to,
      limit: opts.limit,
      signal: controller.signal,
    };
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<'timeout'>((res) => {
      timer = setTimeout(() => res('timeout'), opts.timeoutMs);
    });
    const info: TimelineSourceInfo = { id: s.id, label: s.label, type: s.type, ok: true, count: 0, ms: 0 };
    try {
      const r = await Promise.race([s.fetch(userId, query), timeout]);
      if (r === 'timeout') {
        controller.abort();
        return { info: { ...info, ok: false, timedOut: true, error: 'Zeitlimit überschritten', ms: Date.now() - started }, items: [] };
      }
      const items = r
        .filter((i) => i && typeof i.at === 'string' && i.at)
        .slice(0, opts.limit)
        .map((i) => ({ ...i, source: s.id, link: safeLink(i.link) }));
      return { info: { ...info, count: items.length, ms: Date.now() - started }, items };
    } catch (err) {
      controller.abort();
      ctx.log.debug({ err, source: s.id }, 'Zeitstrahl: Quelle fehlgeschlagen');
      return { info: { ...info, ok: false, error: sourceError(err), ms: Date.now() - started }, items: [] };
    } finally {
      clearTimeout(timer);
    }
  };
  const results = await Promise.all(sources.map(ask));
  const items = results.flatMap((r) => r.items).sort((a, b) => sortKey(b.at).localeCompare(sortKey(a.at)));
  return { subject, items, sources: results.map((r) => r.info) };
}

/** Ganztägige Daten (YYYY-MM-DD) wie Mitternacht UTC einsortieren */
const sortKey = (at: string) => (at.length === 10 ? `${at}T00:00:00.000Z` : at);

/** Nur Pfade in Tellr oder http(s)-Adressen als Ziel zulassen */
function safeLink(link: string | null | undefined): string | null {
  if (!link) return null;
  if (link.startsWith('/') && !link.startsWith('//')) return link;
  return /^https?:\/\//i.test(link) ? link : null;
}
