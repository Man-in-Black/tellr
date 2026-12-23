/**
 * Tagesabschluss: Vorschläge für Zeiteinträge aus Terminen, gesendeten Mails und weiteren Quellen
 * (Hook `timeSuggestionSources`, z. B. 3CX-Anrufe). Jeder Vorschlag bekommt eine Verknüpfung, an der
 * sich erkennen lässt, ob er schon übernommen wurde, und ein vorgeschlagenes Projekt: vom letzten Eintrag
 * desselben Vorgangs (gleiche Terminserie, gleiche Rufnummer, gleicher Betreff …), sonst vom letzten
 * Eintrag mit gleicher Beschreibung.
 */
import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { TT_EVENT_LINK, type CalendarEvent, type TtLink, type TtSuggestion, type TtSuggestionList } from '@tellr/shared';
import type { TimeSuggestionItem, TimeSuggestionSource } from '../../core/hooks.js';
import type { AccountRecord, ModuleContext } from '../../core/module.js';
import { BadRequestError } from '../../core/errors.js';
import { getDb } from '../../core/db.js';
import { byNet } from '../../core/ip.js';
import { replyPrefixStripper } from '../../core/text.js';
import { parse } from '../../routes/util.js';
import { entries, toIso } from './store.js';

/** Höchstdauer je Quelle – langsame Anbieter halten den Tagesabschluss nicht auf */
const SOURCE_TIMEOUT_MS = 20_000;
/** Höchstzahl Vorschläge je Quelle */
const MAX_PER_SOURCE = 100;
/** Angenommene Schreibdauer einer gesendeten Mail */
const MAIL_MINUTES = 15;

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

/** Gespeicherte Verknüpfung: „Vorgang.Einzelfall“ (beide gehasht, damit lange IDs der Anbieter in 100 Zeichen passen) */
export function storedLink(link: NonNullable<TimeSuggestionItem['link']>): TtLink {
  const url = link.url && /^https?:\/\//i.test(link.url) ? link.url.slice(0, 2000) : null;
  return {
    type: link.type.slice(0, 40),
    id: `${hash(`${link.type}|${link.seriesId ?? link.id}`)}.${hash(`${link.type}|${link.id}`)}`,
    label: link.label.slice(0, 300) || link.type,
    url,
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Zeitüberschreitung nach ${ms / 1000} s`)), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Ergebnis vieler Konten: Teilfehler still übergehen, nur wenn alle scheitern einen Fehler melden */
async function settleAll<T>(list: Promise<T[]>[]): Promise<T[]> {
  const settled = await Promise.allSettled(list);
  const ok = settled.filter((s): s is PromiseFulfilledResult<T[]> => s.status === 'fulfilled');
  if (!ok.length && settled.length) throw (settled[0] as PromiseRejectedResult).reason;
  return ok.flatMap((s) => s.value);
}

/* ═════════════════════════════ Eingebaute Quellen ═════════════════════════════ */

/** Termin → Vorschlag (auch für „Als Zeit buchen“ im Termin) */
export function eventItem(ev: Pick<CalendarEvent, 'accountId' | 'id' | 'recurringEventId' | 'title' | 'start' | 'end'>): TimeSuggestionItem {
  const title = ev.title?.trim() || 'Termin';
  const start = new Date(ev.start);
  const begin = Number.isNaN(start.getTime()) ? ev.start : start.toISOString();
  const key = `${ev.accountId}|${ev.id}|${begin}`;
  return {
    id: key,
    title,
    description: title,
    begin,
    end: Number.isNaN(Date.parse(ev.end)) ? ev.end : new Date(ev.end).toISOString(),
    link: { type: TT_EVENT_LINK, id: key, seriesId: `${ev.accountId}|${ev.recurringEventId || ev.id}`, label: `Termin: ${title}` },
  };
}

function calendarSource(ctx: ModuleContext): TimeSuggestionSource {
  return {
    id: 'calendar',
    label: 'Termine',
    available: (userId) => ctx.accounts.withCapability(userId, 'calendar').length > 0,
    async suggest(userId, range) {
      const events = await settleAll(
        ctx.accounts.withCapability(userId, 'calendar').map(async (acc) => {
          const cal = ctx.accounts.providersFor(acc as AccountRecord).calendar!;
          const out: CalendarEvent[] = [];
          for (const c of await cal.listCalendars()) {
            const list = await cal.listEvents(c.id, { start: range.from, end: range.to });
            out.push(...list.map((e) => ({ ...e, accountId: acc.id })));
          }
          return out;
        }),
      );
      const from = Date.parse(range.from);
      const to = Date.parse(range.to);
      const seen = new Set<string>();
      const items: TimeSuggestionItem[] = [];
      for (const ev of events) {
        if (ev.allDay || ev.status === 'cancelled' || ev.myResponse === 'declined' || ev.busyOnly || ev.showAs === 'free') continue;
        const b = Date.parse(ev.start);
        const e = Date.parse(ev.end);
        if (!Number.isFinite(b) || !Number.isFinite(e) || e <= b || b >= to || e <= from) continue;
        // Derselbe Termin in mehreren Kalendern (z. B. eingeladen und geteilt) nur einmal
        const dup = `${ev.title}|${b}|${e}`;
        if (seen.has(dup)) continue;
        seen.add(dup);
        const item = eventItem(ev);
        item.begin = new Date(Math.max(b, from)).toISOString();
        item.end = new Date(Math.min(e, to)).toISOString();
        if (ev.location) item.hint = ev.location.slice(0, 200);
        items.push(item);
      }
      return items;
    },
  };
}

/** Betreff ohne „Re:“, „AW:“, „Fwd:“ … (gleicher Vorgang = gleicher Betreff) */
const withoutReplyPrefix = replyPrefixStripper(['re', 'aw', 'wg', 'fw', 'fwd', 'antw']);
const baseSubject = (s: string) => withoutReplyPrefix(s).trim().toLowerCase();

function sentMailSource(ctx: ModuleContext): TimeSuggestionSource {
  return {
    id: 'mail',
    label: 'Gesendete Mails',
    optional: true,
    available: (userId) => ctx.accounts.withCapability(userId, 'mail').length > 0,
    async suggest(userId, range) {
      const from = Date.parse(range.from);
      const to = Date.parse(range.to);
      return settleAll(
        ctx.accounts.withCapability(userId, 'mail').map(async (acc) => {
          const m = ctx.accounts.providersFor(acc as AccountRecord).mail!;
          const folderId = await m.getSpecialFolderId('sent');
          if (!folderId) return [];
          const items: TimeSuggestionItem[] = [];
          let cursor: string | undefined;
          // Neueste zuerst: blättern, bis die Mails vor dem Tag liegen (höchstens drei Seiten)
          for (let page = 0; page < 3; page++) {
            const res = await m.listMessages({ folderId, cursor, limit: 100 });
            let older = false;
            for (const msg of res.items) {
              const at = Date.parse(msg.date);
              if (!Number.isFinite(at)) continue;
              if (at < from) older = true;
              if (at < from || at >= to) continue;
              const subject = msg.subject?.trim() || '(kein Betreff)';
              const to0 = msg.to?.[0];
              const toText = to0 ? (to0.name || to0.address) + (msg.to.length > 1 ? ` +${msg.to.length - 1}` : '') : '';
              items.push({
                id: `${acc.id}|${msg.messageIdHeader || msg.id}`,
                title: subject,
                description: subject,
                begin: new Date(Math.max(from, at - MAIL_MINUTES * 60_000)).toISOString(),
                end: new Date(at).toISOString(),
                hint: toText ? `an ${toText}` : undefined,
                // Gleicher Betreff (ohne Re:/AW:) = gleicher Vorgang → Projekt vom letzten Eintrag dazu
                link: { type: 'mail', id: `${acc.id}|${msg.messageIdHeader || msg.id}`, seriesId: msg.subject?.trim() ? `subject|${baseSubject(subject)}` : undefined, label: `E-Mail: ${subject}` },
              });
            }
            if (older || !res.nextCursor) break;
            cursor = res.nextCursor;
          }
          return items;
        }),
      );
    },
  };
}

/** Eingebaute Quellen registrieren (Termine, gesendete Mails) */
export function registerBuiltinSources(ctx: ModuleContext) {
  ctx.hooks.timeSuggestionSources.unshift(calendarSource(ctx), sentMailSource(ctx));
}

/* ═════════════════════════════ Projektvorschlag & Abgleich ═════════════════════════════ */

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

/** Projekt/Tätigkeit des letzten Eintrags zum selben Vorgang bzw. mit gleicher Beschreibung (nur sichtbare Projekte des eigenen Mandanten) */
function lastProject(userId: string, link: TtLink | null, description: string): { projectId: string; activityId: string | null } | null {
  const db = getDb();
  const visible = `JOIN tt_projects p ON p.id = e.project_id JOIN tt_customers c ON c.id = p.customer_id
    LEFT JOIN tt_activities a ON a.id = e.activity_id
    WHERE e.user_id = ? AND p.visible = 1 AND c.visible = 1 AND (a.id IS NULL OR a.visible = 1)
      AND p.tenant_id = (SELECT tenant_id FROM users WHERE id = e.user_id)`;
  if (link) {
    const series = link.id.split('.')[0]!;
    const r = db
      .prepare(
        `SELECT e.project_id, e.activity_id FROM tt_entries e ${visible}
         AND EXISTS (SELECT 1 FROM json_each(e.links_json) j WHERE json_extract(j.value, '$.type') = ? AND json_extract(j.value, '$.id') LIKE ? ESCAPE '\\')
         ORDER BY e.begin_at DESC LIMIT 1`,
      )
      .get(userId, link.type, `${likeEscape(series)}.%`) as { project_id: string; activity_id: string | null } | undefined;
    if (r) return { projectId: r.project_id, activityId: r.activity_id };
  }
  const desc = description.trim();
  if (!desc) return null;
  const r = db
    .prepare(`SELECT e.project_id, e.activity_id FROM tt_entries e ${visible} AND e.description IS NOT NULL AND lower(trim(e.description)) = lower(?) ORDER BY e.begin_at DESC LIMIT 1`)
    .get(userId, desc) as { project_id: string; activity_id: string | null } | undefined;
  return r ? { projectId: r.project_id, activityId: r.activity_id } : null;
}

/** Bereits übernommen? Eintrag im Zeitraum mit derselben Verknüpfung */
function bookedMap(userId: string, from: string, to: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of entries.range(userId, from, to)) for (const l of e.links) map.set(`${l.type}:${l.id}`, e.id);
  return map;
}

function toSuggestion(userId: string, src: { id: string; label: string }, item: TimeSuggestionItem, booked: Map<string, string>): TtSuggestion | null {
  const b = Date.parse(item.begin);
  const e = Date.parse(item.end);
  if (!Number.isFinite(b) || !Number.isFinite(e) || e <= b) return null;
  const link = item.link ? storedLink(item.link) : null;
  const description = item.description.slice(0, 300);
  const proj = lastProject(userId, link, description);
  return {
    source: src.id,
    sourceLabel: src.label,
    id: item.id.slice(0, 500),
    title: item.title.slice(0, 300),
    description,
    begin: new Date(b).toISOString(),
    end: new Date(e).toISOString(),
    duration: Math.round((e - b) / 1000),
    hint: item.hint?.slice(0, 200),
    link,
    projectId: proj?.projectId ?? null,
    activityId: proj?.activityId ?? null,
    bookedEntryId: link ? (booked.get(`${link.type}:${link.id}`) ?? null) : null,
  };
}

/* ═════════════════════════════ Routen ═════════════════════════════ */

const eventSchema = z.object({
  accountId: z.string().min(1).max(200),
  calendarId: z.string().min(1).max(2000),
  eventId: z.string().min(1).max(2000),
  recurringEventId: z.string().max(2000).nullable().optional(),
  title: z.string().max(1000),
  start: z.string().min(1).max(40),
  end: z.string().min(1).max(40),
});

export function suggestionRoutes(app: FastifyInstance, ctx: ModuleContext) {
  /** Vorschläge für einen Zeitraum (ein Tag, höchstens zwei); optional = Liste optionaler Quellen (z. B. mail) */
  // Je Benutzer (nicht je IP – sonst teilen sich alle hinter einem Proxy/NAT die Grenze)
  const limit = { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => `tt-suggest:${req.user?.id ?? byNet(req)}` } };
  app.get('/suggestions', { config: limit }, async (req): Promise<TtSuggestionList> => {
    const q = parse(z.object({ from: z.string().min(1).max(40), to: z.string().min(1).max(40), optional: z.string().max(500).optional() }), req.query);
    const from = toIso(q.from, 'Beginn');
    const to = toIso(q.to, 'Ende');
    if (to <= from || Date.parse(to) - Date.parse(from) > 2 * 86400_000) throw new BadRequestError('Der Zeitraum muss zwischen einer Minute und zwei Tagen liegen');
    const userId = req.user.id;
    const wanted = new Set((q.optional ?? '').split(',').map((s) => s.trim()).filter(Boolean));
    const available = ctx.hooks.timeSuggestionSources.filter((s) => {
      try {
        return s.available(userId);
      } catch {
        return false;
      }
    });
    const run = available.filter((s) => !s.optional || wanted.has(s.id));
    const settled = await Promise.allSettled(run.map((s) => withTimeout(s.suggest(userId, { from, to }), SOURCE_TIMEOUT_MS)));
    const booked = bookedMap(userId, new Date(Date.parse(from) - 86400_000).toISOString(), new Date(Date.parse(to) + 86400_000).toISOString());
    const items: TtSuggestion[] = [];
    const errors: TtSuggestionList['errors'] = [];
    settled.forEach((r, i) => {
      const src = run[i]!;
      if (r.status === 'rejected') {
        ctx.log.debug({ err: r.reason, source: src.id }, 'Zeitvorschläge nicht abrufbar');
        errors.push({ source: src.id, label: src.label, message: r.reason instanceof Error ? r.reason.message : String(r.reason) });
        return;
      }
      for (const item of r.value.slice(0, MAX_PER_SOURCE)) {
        const s = toSuggestion(userId, src, item, booked);
        if (s) items.push(s);
      }
    });
    items.sort((a, b) => a.begin.localeCompare(b.begin) || a.source.localeCompare(b.source));
    return { items, errors, optional: available.filter((s) => s.optional).map((s) => ({ source: s.id, label: s.label })) };
  });

  /** Termin als Zeiteintrag buchen: Vorbelegung (Zeitraum, Beschreibung, Verknüpfung, Projekt) */
  app.post('/suggestions/event', async (req): Promise<TtSuggestion> => {
    const b = parse(eventSchema, req.body);
    const begin = toIso(b.start, 'Beginn');
    const end = toIso(b.end, 'Ende');
    if (end <= begin) throw new BadRequestError('Das Ende muss nach dem Beginn liegen');
    const item = eventItem({ accountId: b.accountId, id: b.eventId, recurringEventId: b.recurringEventId ?? undefined, title: b.title, start: begin, end });
    const booked = bookedMap(req.user.id, new Date(Date.parse(begin) - 86400_000).toISOString(), new Date(Date.parse(end) + 86400_000).toISOString());
    const s = toSuggestion(req.user.id, { id: 'calendar', label: 'Termine' }, item, booked);
    if (!s) throw new BadRequestError('Ungültiger Termin');
    return s;
  });
}
