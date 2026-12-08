/**
 * „Frag Tellr“: Wissensquellen des KI-Chats. Module registrieren ihre Quelle im Hook
 * `knowledgeSources` (Wiki, Notizen, Team-Chat, Tickets …); Kalender und Aufgaben aller Konten
 * stellt das KI-Modul selbst bereit. Dazu der Wochenrückblick (Hook `reviewSources`).
 */
import type { AiKnowledgeSource, AiKnowledgeSourceInfo, AiReviewSourceInfo, CalendarEvent, MessageSummary, Task } from '@tellr/shared';
import type { KnowledgeHit, KnowledgeRange, KnowledgeSource, ReviewSection, ReviewSource } from '../../core/hooks.js';
import { clip, formatDateTime, formatDay, formatTime, inRange, matchScore, messagePath, searchTerms, snippet, withTimeout } from '../../core/knowledge.js';
import type { AccountRecord, ModuleContext } from '../../core/module.js';
import { settleByAccount } from '../../routes/util.js';
import { chatComplete, type AiTarget, type ChatMessage } from './backends.js';

/** Treffer je Quelle (Stichwortsuche) */
export const KNOWLEDGE_HITS = 6;
/** Treffer insgesamt */
const MAX_TOTAL_HITS = 30;
/** Länge eines Treffers im Prompt */
const HIT_CHARS = 1_500;
/** Alle Treffer zusammen im Prompt (kleine lokale Modelle) */
const KNOWLEDGE_BUDGET = 14_000;
/** So lange darf eine einzelne Quelle brauchen */
const SOURCE_TIMEOUT = 20_000;
/** Höchster Zeitraum einer Abfrage (Kalender, Aufgaben) */
const MAX_RANGE_DAYS = 120;
const DAY = 86_400_000;

export type SourcedHit = KnowledgeHit & { source: string; sourceId: string; icon?: string };

/* ───────────────────────────── Auswahl ───────────────────────────── */

export function availableSources(ctx: ModuleContext, userId: string): KnowledgeSource[] {
  return ctx.hooks.knowledgeSources
    .filter((s) => {
      try {
        return s.available(userId);
      } catch {
        return false;
      }
    })
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100) || a.name.localeCompare(b.name, 'de'));
}

export function sourceInfos(ctx: ModuleContext, userId: string): AiKnowledgeSourceInfo[] {
  return availableSources(ctx, userId).map((s) => ({ id: s.id, name: s.name, icon: s.icon, description: s.description, timeBased: s.timeBased, ...(s.internal ? { internal: true } : {}) }));
}

/** Gewünschte Quellen, soweit für den Benutzer verfügbar (unbekannte IDs werden ignoriert) */
export function pickSources(ctx: ModuleContext, userId: string, ids: string[] | undefined): KnowledgeSource[] {
  if (!ids?.length) return [];
  const wanted = new Set(ids);
  return availableSources(ctx, userId).filter((s) => wanted.has(s.id));
}

/* ───────────────────────────── Planung ───────────────────────────── */

export interface KnowledgePlan {
  query: string;
  range?: KnowledgeRange;
  /** Anzeige, z. B. „Projekt Alpha · 08.12.–14.12.“ */
  label: string;
}

/** Entfernt <think>…</think>-Blöcke (Denkausgabe mancher Modelle) in linearer Zeit */
export function removeThinkBlocks(raw: string): string {
  let out = '';
  let pos = 0;
  for (;;) {
    const start = raw.indexOf('<think>', pos);
    if (start < 0) break;
    const end = raw.indexOf('</think>', start + 7);
    if (end < 0) break;
    out += raw.slice(pos, start);
    pos = end + 8;
  }
  return out + raw.slice(pos);
}

/** Erstes JSON-Objekt einer Modellantwort (vom ersten „{“ bis zur letzten „}“, linear) */
export function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = removeThinkBlocks(raw);
  const open = cleaned.indexOf('{');
  const close = cleaned.lastIndexOf('}');
  if (open < 0 || close < open) return null;
  try {
    const v = JSON.parse(cleaned.slice(open, close + 1)) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Heute als YYYY-MM-DD und Wochentag in der Zeitzone des Benutzers */
export function localToday(timeZone: string): { date: string; weekday: string } {
  const now = new Date();
  const date = new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone }).format(now);
  const weekday = new Intl.DateTimeFormat('de-DE', { weekday: 'long', timeZone }).format(now);
  return { date, weekday };
}

/** Versatz der Zeitzone zu UTC in Minuten zu einem Zeitpunkt */
function tzOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

/** Lokaler Tagesbeginn (YYYY-MM-DD in der Zeitzone) als ISO-Zeitpunkt */
export function startOfLocalDay(date: string, timeZone: string): string {
  const guess = new Date(`${date}T00:00:00Z`);
  const offset = tzOffsetMinutes(guess, timeZone);
  return new Date(guess.getTime() - offset * 60_000).toISOString();
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY).toISOString().slice(0, 10);
}

/** Zeitraum aus den Angaben des Modells (from/to inklusive, YYYY-MM-DD), begrenzt auf MAX_RANGE_DAYS */
export function rangeFrom(from: unknown, to: unknown, timeZone: string): KnowledgeRange | undefined {
  const f = typeof from === 'string' && DATE_RE.test(from) ? from : null;
  const t = typeof to === 'string' && DATE_RE.test(to) ? to : null;
  if (!f && !t) return undefined;
  let start = f ?? addDays(t!, -30);
  let end = t ?? addDays(f!, 30);
  if (end < start) [start, end] = [end, start];
  if ((Date.parse(end) - Date.parse(start)) / DAY > MAX_RANGE_DAYS) end = addDays(start, MAX_RANGE_DAYS);
  return { start: startOfLocalDay(start, timeZone), end: startOfLocalDay(addDays(end, 1), timeZone) };
}

function rangeLabel(r: KnowledgeRange, timeZone: string): string {
  const s = formatDay(r.start, timeZone);
  const e = formatDay(new Date(Date.parse(r.end) - 1).toISOString(), timeZone);
  return s === e ? s : `${s} – ${e}`;
}

/**
 * Lässt das Modell Stichwörter (und ggf. einen Zeitraum) für die eingeschalteten Quellen formulieren.
 * null, wenn die Frage kein Wissen aus diesen Quellen braucht.
 */
export async function planKnowledgeSearch(target: AiTarget, history: ChatMessage[], sources: KnowledgeSource[], timeZone: string, signal: AbortSignal): Promise<KnowledgePlan | null> {
  const convo = history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'Benutzer' : 'Assistent'}: ${m.content.slice(0, 1500)}`)
    .join('\n\n');
  const { date, weekday } = localToday(timeZone);
  const timeBased = sources.some((s) => s.timeBased);
  const system = [
    'Du formulierst eine Suchanfrage für die Datenquellen des Benutzers. Eingeschaltet sind:',
    ...sources.map((s) => `- ${s.name}: ${s.description ?? s.name}`),
    `Heute ist ${weekday}, ${date}.`,
    'query: 1 bis 4 aussagekräftige Stichwörter (Fachbegriffe, Namen von Personen, Kunden, Projekten oder Produkten), keine Füllwörter, keine ganzen Sätze.',
    timeBased
      ? 'from/to (optional, JJJJ-MM-TT, inklusive): Zeitraum, wenn die Frage einen nennt oder meint („morgen“, „nächste Woche“, „im März“). Bei Fragen nach Terminen oder Aufgaben in einem Zeitraum darf query leer sein.'
      : '',
    `Antworte ausschließlich mit JSON: {"search": true, "query": "…"${timeBased ? ', "from": "JJJJ-MM-TT", "to": "JJJJ-MM-TT"' : ''}} oder {"search": false}.`,
    'search=false, wenn die letzte Frage nichts aus diesen Quellen braucht (Smalltalk, reine Formulierungshilfe, allgemeines Wissen).',
  ]
    .filter(Boolean)
    .join('\n');
  const raw = await chatComplete(
    target,
    [
      { role: 'system', content: system },
      { role: 'user', content: `Gespräch:\n${convo}\n\nErzeuge die Suchanfrage für die letzte Nachricht des Benutzers.` },
    ],
    { task: 'knowledge-search', temperature: 0, signal, json: true },
  );
  const parsed = parseJsonObject(raw);
  if (!parsed || parsed.search === false) return null;
  const query = typeof parsed.query === 'string' ? parsed.query.trim().slice(0, 200) : '';
  const range = timeBased ? rangeFrom(parsed.from, parsed.to, timeZone) : undefined;
  if (!query && !range && !timeBased) return null;
  const label = [query, range ? rangeLabel(range, timeZone) : ''].filter(Boolean).join(' · ') || 'demnächst';
  return { query, range, label };
}

/* ───────────────────────────── Suche ───────────────────────────── */

/** Eingeschaltete Quellen durchsuchen; Fehler und Zeitüberschreitungen einzelner Quellen werden übersprungen */
export async function searchSources(
  userId: string,
  sources: KnowledgeSource[],
  plan: { query: string; range?: KnowledgeRange },
  timeZone: string,
  signal: AbortSignal,
  /** Nur Konten dieses KI-Servers (siehe KnowledgeSearchOptions.allowedAccounts) */
  allowedAccounts?: ReadonlySet<string>,
): Promise<{ hits: SourcedHit[]; failed: string[] }> {
  const failed: string[] = [];
  const results = await Promise.all(
    sources.map(async (s) => {
      // Stichwortquellen brauchen Stichwörter
      if (!plan.query.trim() && !s.timeBased) return [] as SourcedHit[];
      try {
        const hits = await withTimeout(s.search(userId, plan.query, { limit: KNOWLEDGE_HITS, signal, range: plan.range, timeZone, ...(allowedAccounts ? { allowedAccounts } : {}) }), SOURCE_TIMEOUT, null);
        if (!hits) {
          failed.push(s.name);
          return [];
        }
        return hits.map((h) => ({ ...h, text: clip(h.text ?? '', HIT_CHARS), source: s.name, sourceId: s.id, icon: s.icon }));
      } catch {
        failed.push(s.name);
        return [];
      }
    }),
  );
  // Reihum aus allen Quellen nehmen, damit eine Quelle mit vielen Treffern die anderen nicht verdrängt
  const out: SourcedHit[] = [];
  let used = 0;
  for (let i = 0; out.length < MAX_TOTAL_HITS; i++) {
    let any = false;
    for (const list of results) {
      const h = list[i];
      if (!h) continue;
      any = true;
      const size = h.title.length + h.text.length + (h.location?.length ?? 0) + 40;
      if (used + size > KNOWLEDGE_BUDGET && out.length) return { hits: out, failed };
      out.push(h);
      used += size;
      if (out.length >= MAX_TOTAL_HITS) break;
    }
    if (!any) break;
  }
  return { hits: out, failed };
}

/** Treffer als Textblock; die Nummern schließen an die Mail-Quellen an (offset = Anzahl Mails) */
export function formatKnowledge(hits: SourcedHit[], offset: number, timeZone: string): string {
  return hits
    .map((h, i) =>
      [
        `[${offset + i + 1}] ${h.source}: ${h.title}`,
        h.date ? `Datum: ${formatDateTime(h.date, timeZone)}` : '',
        h.location ? `Angaben: ${h.location}` : '',
        h.text ? `Inhalt: ${h.text}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
}

export function toKnowledgeItems(hits: SourcedHit[], offset: number): AiKnowledgeSource[] {
  return hits.map((h, i) => ({
    n: offset + i + 1,
    title: h.title.slice(0, 500),
    url: h.url,
    location: h.location?.slice(0, 500),
    source: h.source,
    sourceId: h.sourceId,
    icon: h.icon,
    date: h.date,
  }));
}

/* ───────────────────────────── Kalender & Aufgaben (alle Konten) ───────────────────────────── */

function eventPath(e: Pick<CalendarEvent, 'id' | 'accountId' | 'calendarId' | 'start'>): string {
  return `/calendar?${new URLSearchParams({ event: e.id, acc: e.accountId, cal: e.calendarId, date: e.start }).toString()}`;
}

function taskPath(t: Pick<Task, 'id' | 'accountId' | 'listId'>): string {
  return `/tasks?${new URLSearchParams({ acc: t.accountId, list: t.listId, task: t.id }).toString()}`;
}

/** Termine aller eigenen Kalender im Zeitraum (ohne abgesagte) */
async function eventsIn(ctx: ModuleContext, userId: string, range: KnowledgeRange, only?: string[], allowed?: ReadonlySet<string>): Promise<CalendarEvent[]> {
  const accs = ctx.accounts.withCapability(userId, 'calendar').filter((a) => (!only?.length || only.includes(a.id)) && (!allowed || allowed.has(a.id)));
  const { results } = await settleByAccount(accs, async (a) => {
    const cal = ctx.accounts.providersFor(a as AccountRecord).calendar!;
    const calendars = await cal.listCalendars();
    const lists = await Promise.all(calendars.slice(0, 30).map((c) => cal.listEvents(c.id, range).catch(() => [] as CalendarEvent[])));
    return lists.flat().map((e) => ({ ...e, accountId: a.id }));
  });
  const seen = new Set<string>();
  return results
    .flatMap((r) => r.value)
    .filter((e) => e.status !== 'cancelled')
    .filter((e) => {
      // Derselbe Termin in mehreren Kalendern (z. B. eingeladen + geteilt) nur einmal
      const key = `${e.title}|${e.start}|${e.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => a.start.localeCompare(b.start));
}

function eventHit(e: CalendarEvent, terms: string[], timeZone: string): KnowledgeHit {
  const when = e.allDay
    ? formatDay(e.start, timeZone)
    : `${formatDateTime(e.start, timeZone)}–${formatTime(e.end, timeZone)}`;
  const people = (e.attendees ?? [])
    .slice(0, 12)
    .map((a) => a.name || a.address)
    .filter(Boolean)
    .join(', ');
  const text = [
    e.organizer && !e.isOrganizer ? `Organisator: ${e.organizer.name || e.organizer.address}` : '',
    people ? `Teilnehmer: ${people}` : '',
    e.description ? snippet(e.description, terms, 500) : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { title: e.title || '(ohne Titel)', url: eventPath(e), location: [when, e.location].filter(Boolean).join(' · '), date: e.start, text };
}

/** Alle Aufgaben (Konten + Aufgabenquellen wie Tellr-eigene Aufgaben) */
async function allTasks(ctx: ModuleContext, userId: string, showCompleted: boolean, allowed?: ReadonlySet<string>): Promise<(Task & { listName: string })[]> {
  // Aufgabenquellen der Module (Tellr-Aufgaben …) gehören zu keinem Konto; Konten nur, wenn sie zum KI-Server passen
  const accs = ctx.accounts.withCapability(userId, 'tasks').filter((a) => !allowed || allowed.has(a.id)).map((a) => ({ id: a.id, name: a.name, provider: () => ctx.accounts.providersFor(a as AccountRecord).tasks! }));
  const sources = ctx.hooks.taskSources.filter((s) => s.available(userId)).map((s) => ({ id: s.id, name: s.name, provider: () => s.provider(userId) }));
  const { results } = await settleByAccount([...sources, ...accs], async (a) => {
    const p = a.provider();
    const lists = await p.listTaskLists();
    const per = await Promise.all(
      lists.slice(0, 50).map(async (l) => (await p.listTasks(l.id, { showCompleted }).catch(() => [] as Task[])).slice(0, 1000).map((t) => ({ ...t, accountId: a.id, listId: t.listId || l.id, listName: l.name }))),
    );
    return per.flat();
  });
  return results.flatMap((r) => r.value);
}

function taskHit(t: Task & { listName: string }, terms: string[], timeZone: string): KnowledgeHit {
  const info = [
    t.listName,
    t.completed ? `erledigt${t.completedAt ? ` am ${formatDay(t.completedAt, timeZone)}` : ''}` : 'offen',
    t.due ? `fällig ${formatDay(t.due.slice(0, 10), timeZone)}` : '',
    t.importance === 'high' ? 'wichtig' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  return { title: t.title || '(ohne Titel)', url: taskPath(t), location: info, date: t.completedAt ?? t.due ?? undefined, text: t.notes ? snippet(t.notes, terms, 400) : '' };
}

/** Standardzeitraum für Kalenderfragen ohne Zeitangabe */
function defaultRange(terms: string[]): KnowledgeRange {
  const now = Date.now();
  // Mit Stichwörtern: auch kürzlich Vergangenes; ohne: die nächsten Tage
  return terms.length ? { start: new Date(now - 30 * DAY).toISOString(), end: new Date(now + 60 * DAY).toISOString() } : { start: new Date(now - DAY / 2).toISOString(), end: new Date(now + 7 * DAY).toISOString() };
}

export function registerCoreSources(ctx: ModuleContext) {
  ctx.hooks.knowledgeSources.push({
    id: 'calendar',
    name: 'Kalender',
    icon: 'calendar',
    description: 'Termine aus allen Kalendern des Benutzers (Titel, Zeit, Ort, Teilnehmer, Beschreibung)',
    order: 50,
    timeBased: true,
    available: (userId) => ctx.accounts.withCapability(userId, 'calendar').length > 0,
    async search(userId, query, opts) {
      const terms = searchTerms(query);
      const range = opts.range ?? defaultRange(terms);
      let events = await eventsIn(ctx, userId, range, undefined, opts.allowedAccounts);
      if (terms.length) {
        events = events
          .map((e) => ({ e, score: matchScore([e.title, e.location, e.description, e.organizer?.name, ...(e.attendees ?? []).map((a) => `${a.name ?? ''} ${a.address}`)].filter(Boolean).join('\n'), terms) }))
          .filter((x) => x.score > 0)
          .sort((a, b) => b.score - a.score || a.e.start.localeCompare(b.e.start))
          .map((x) => x.e);
      }
      // Reine Zeitraum-Abfrage („Was steht nächste Woche an?“): mehr Termine, chronologisch
      const limit = terms.length ? opts.limit : opts.limit * 4;
      return events
        .slice(0, limit)
        .sort((a, b) => a.start.localeCompare(b.start))
        .map((e) => eventHit(e, terms, opts.timeZone));
    },
  });

  ctx.hooks.knowledgeSources.push({
    id: 'tasks',
    name: 'Aufgaben',
    icon: 'list-checks',
    description: 'Aufgaben aus allen Quellen (Tellr, Microsoft To Do, Google Tasks …) mit Fälligkeit, Status und Notizen',
    order: 40,
    timeBased: true,
    available: (userId) => ctx.accounts.withCapability(userId, 'tasks').length > 0 || ctx.hooks.taskSources.some((s) => s.available(userId)),
    async search(userId, query, opts) {
      const terms = searchTerms(query);
      const tasks = await allTasks(ctx, userId, true, opts.allowedAccounts);
      let picked: (Task & { listName: string })[];
      if (terms.length) {
        picked = tasks
          .map((t) => ({ t, score: matchScore(`${t.title}\n${t.notes ?? ''}\n${t.listName}`, terms) }))
          .filter((x) => x.score > 0 && (!opts.range || inRange(x.t.due, opts.range) || inRange(x.t.completedAt, opts.range) || !x.t.due))
          .sort((a, b) => b.score - a.score || Number(a.t.completed) - Number(b.t.completed))
          .map((x) => x.t)
          .slice(0, opts.limit);
      } else if (opts.range) {
        // Fällig bzw. erledigt im Zeitraum
        picked = tasks
          .filter((t) => (!t.completed && inRange(t.due, opts.range!)) || (t.completed && inRange(t.completedAt, opts.range!)))
          .sort((a, b) => (a.due ?? a.completedAt ?? '').localeCompare(b.due ?? b.completedAt ?? ''))
          .slice(0, opts.limit * 4);
      } else {
        // Offene Aufgaben, fällige zuerst
        picked = tasks
          .filter((t) => !t.completed)
          .sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || Number(b.importance === 'high') - Number(a.importance === 'high'))
          .slice(0, opts.limit * 3);
      }
      return picked.map((t) => taskHit(t, terms, opts.timeZone));
    },
  });

  /* ── Wochenrückblick ── */

  ctx.hooks.reviewSources.push({
    id: 'mail',
    name: 'Wichtige Mails',
    icon: 'mail',
    order: 10,
    accountCapability: 'mail',
    available: (userId) => ctx.accounts.withCapability(userId, 'mail').length > 0,
    collect: (userId, range, opts) => importantMails(ctx, userId, range, opts.limit, opts.accounts, opts.allowedAccounts),
  });

  ctx.hooks.reviewSources.push({
    id: 'tasks',
    name: 'Erledigte Aufgaben',
    icon: 'list-checks',
    order: 20,
    available: (userId) => ctx.accounts.withCapability(userId, 'tasks').length > 0 || ctx.hooks.taskSources.some((s) => s.available(userId)),
    async collect(userId, range, opts) {
      const tasks = await allTasks(ctx, userId, true, opts.allowedAccounts);
      const done = tasks.filter((t) => t.completed && inRange(t.completedAt, range)).sort((a, b) => (a.completedAt ?? '').localeCompare(b.completedAt ?? ''));
      const overdue = tasks.filter((t) => !t.completed && t.due && Date.parse(t.due.length === 10 ? `${t.due}T23:59:59Z` : t.due) < Date.now()).length;
      const openCount = tasks.filter((t) => !t.completed).length;
      return {
        hits: done.slice(0, opts.limit).map((t) => taskHit(t, [], opts.timeZone)),
        total: done.length,
        summary: `${done.length} Aufgaben erledigt; ${openCount} offen, davon ${overdue} überfällig`,
      };
    },
  });

  ctx.hooks.reviewSources.push({
    id: 'calendar',
    name: 'Termine',
    icon: 'calendar',
    order: 30,
    accountCapability: 'calendar',
    available: (userId) => ctx.accounts.withCapability(userId, 'calendar').length > 0,
    async collect(userId, range, opts) {
      const events = await eventsIn(ctx, userId, range, opts.accounts, opts.allowedAccounts);
      const minutes = events.filter((e) => !e.allDay).reduce((n, e) => n + Math.max(0, (Date.parse(e.end) - Date.parse(e.start)) / 60_000), 0);
      return {
        hits: events.slice(0, opts.limit).map((e) => eventHit(e, [], opts.timeZone)),
        total: events.length,
        summary: `${events.length} Termine, zusammen etwa ${Math.round(minutes / 6) / 10} Stunden (ohne ganztägige)`,
      };
    },
  });
}

/**
 * Wichtige Mails der Woche: die neuesten Mails jedes Posteingangs, mit der KI-Triage (Hook messageList)
 * eingeordnet – „hoch“ und nicht erledigt, dazu markierte Mails. Ohne Triage bleiben die markierten.
 */
async function importantMails(ctx: ModuleContext, userId: string, range: KnowledgeRange, limit: number, only?: string[], allowed?: ReadonlySet<string>): Promise<ReviewSection> {
  const accs = ctx.accounts.withCapability(userId, 'mail').filter((a) => (!only?.length || only.includes(a.id)) && (!allowed || allowed.has(a.id)));
  const { results } = await settleByAccount(accs, async (a) => {
    const mail = ctx.accounts.providersFor(a as AccountRecord).mail!;
    const inbox = await mail.getSpecialFolderId('inbox');
    if (!inbox) return [] as MessageSummary[];
    const page = await mail.listMessages({ folderId: inbox, limit: 150 });
    const items = page.items.map((m) => ({ ...m, accountId: m.accountId || a.id, folderId: m.folderId || inbox }));
    return ctx.hooks.runMessageList({ userId, accountId: a.id, folderId: inbox }, items);
  });
  const week = results.flatMap((r) => r.value).filter((m) => inRange(m.date, range));
  const important = week
    .filter((m) => (m.triage?.priority === 'high' && !m.triage.done) || m.flagged)
    .sort((a, b) => b.date.localeCompare(a.date));
  const triaged = week.filter((m) => m.triage).length;
  const hits = important.slice(0, limit).map((m) => ({
    title: m.subject || '(ohne Betreff)',
    url: messagePath(m),
    location: [m.from?.name || m.from?.address, m.triage?.category, m.flagged ? 'markiert' : '', m.seen === false ? 'ungelesen' : ''].filter(Boolean).join(' · '),
    date: m.date,
    text: [m.triage?.reason ? `Einordnung: ${m.triage.reason}` : '', m.preview ? clip(m.preview, 300) : ''].filter(Boolean).join('\n'),
  }));
  return {
    hits,
    total: important.length,
    summary: `${week.length} neue Mails im Posteingang (Stichprobe der neuesten), ${triaged} davon von der KI-Triage eingeordnet, ${important.length} wichtig oder markiert, ${week.filter((m) => m.seen === false).length} noch ungelesen`,
  };
}

/* ───────────────────────────── Wochenrückblick sammeln ───────────────────────────── */

const REVIEW_LIMIT = 12;

/** Für den Benutzer verfügbare Rückblick-Quellen in Anzeigereihenfolge */
function availableReviewSources(ctx: ModuleContext, userId: string): ReviewSource[] {
  return ctx.hooks.reviewSources
    .filter((s) => {
      try {
        return s.available(userId);
      } catch {
        return false;
      }
    })
    .sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

/** Quellen für den Auswahldialog, kontobezogene mit ihren Konten */
export function reviewSourceInfos(ctx: ModuleContext, userId: string): AiReviewSourceInfo[] {
  return availableReviewSources(ctx, userId).map((s) => ({
    id: s.id,
    name: s.name,
    icon: s.icon,
    ...(s.accountCapability
      ? { accounts: ctx.accounts.withCapability(userId, s.accountCapability).map((a) => ({ id: a.id, name: a.name, ...(a.email ? { email: a.email } : {}) })) }
      : {}),
  }));
}

/** Alle Beiträge zum Rückblick sammeln (parallel, mit Zeitlimit) */
export async function collectReview(
  ctx: ModuleContext,
  userId: string,
  range: KnowledgeRange,
  timeZone: string,
  signal: AbortSignal,
  pick: { sources?: string[]; sourceAccounts?: Record<string, string[]>; allowedAccounts?: ReadonlySet<string> } = {},
): Promise<{ sections: { source: ReviewSource; section: ReviewSection }[]; failed: string[] }> {
  const allowed = pick.allowedAccounts;
  const wanted = pick.sources?.length ? new Set(pick.sources) : null;
  const sources = availableReviewSources(ctx, userId).filter((s) => !wanted || wanted.has(s.id));
  const failed: string[] = [];
  const out = await Promise.all(
    sources.map(async (source) => {
      try {
        // Kontenauswahl nur mit eigenen Konten der passenden Fähigkeit (fremde IDs fallen still heraus)
        // Konten anderer KI-Server fallen ebenfalls heraus (allowed)
        const own = source.accountCapability
          ? new Set(ctx.accounts.withCapability(userId, source.accountCapability).map((a) => a.id).filter((id) => !allowed || allowed.has(id)))
          : null;
        if (own && !own.size) return null;
        let accounts = own ? (pick.sourceAccounts?.[source.id] ?? []).filter((id) => own.has(id)) : undefined;
        if (own && pick.sourceAccounts?.[source.id]?.length && !accounts?.length) return null;
        // Keine Auswahl = alle eigenen Konten – mit Einschränkung auf den KI-Server ausdrücklich als Liste
        if (own && !accounts?.length && allowed) accounts = [...own];
        const section = await withTimeout(
          source.collect(userId, range, { signal, timeZone, limit: REVIEW_LIMIT, ...(accounts?.length ? { accounts } : {}), ...(allowed ? { allowedAccounts: allowed } : {}) }),
          SOURCE_TIMEOUT,
          null,
        );
        if (!section) {
          failed.push(source.name);
          return null;
        }
        return { source, section };
      } catch {
        failed.push(source.name);
        return null;
      }
    }),
  );
  return { sections: out.filter((x): x is { source: ReviewSource; section: ReviewSection } => !!x), failed };
}

/** Rückblick als Textblock (nummerierte Einträge je Abschnitt) und als klickbare Quellen */
export function formatReview(
  sections: { source: ReviewSource; section: ReviewSection }[],
  timeZone: string,
): { text: string; items: AiKnowledgeSource[] } {
  const items: AiKnowledgeSource[] = [];
  const blocks: string[] = [];
  for (const { source, section } of sections) {
    const lines: string[] = [`## ${source.name}`];
    if (section.summary) lines.push(section.summary);
    for (const h of section.hits) {
      const n = items.length + 1;
      items.push({ n, title: h.title.slice(0, 500), url: h.url, location: h.location?.slice(0, 500), source: source.name, sourceId: source.id, icon: source.icon, date: h.date });
      lines.push(
        [`[${n}] ${h.title}`, h.location ? `(${h.location})` : '', h.date && !h.location ? formatDateTime(h.date, timeZone) : '', h.text ? `– ${clip(h.text.replace(/\n+/g, ' '), 300)}` : '']
          .filter(Boolean)
          .join(' '),
      );
    }
    if (section.total && section.total > section.hits.length) lines.push(`(… und ${section.total - section.hits.length} weitere)`);
    if (!section.hits.length && !section.summary) lines.push('(keine Einträge)');
    blocks.push(lines.join('\n'));
  }
  return { text: blocks.join('\n\n'), items };
}

export function reviewLabel(range: KnowledgeRange, timeZone: string): string {
  return `Wochenrückblick ${rangeLabel(range, timeZone)}`;
}
