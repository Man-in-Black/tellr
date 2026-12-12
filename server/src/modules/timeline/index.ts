/**
 * Kontakt-Zeitstrahl: alle Berührungspunkte mit einer Person (Adressen, Nummern) bzw. Firma (Domain)
 * chronologisch – Mails (Suchindex bzw. Suche beim Anbieter, kontoübergreifend), Termine mit diesen
 * Teilnehmern und alles, was andere Module über den Hook `timelineSources` beisteuern (Anrufe,
 * Aufgaben, Notizen, Archiv, Dokumente, Zeiten …).
 *
 * POST /api/timeline/query fragt alle Quellen parallel mit Zeitlimit ab; Fehler einzelner Quellen
 * werden gemeldet, brechen aber nicht ab.
 *
 * Abschalten: TELLR_DISABLED_MODULES=timeline
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CalendarEvent, MessageSummary, TimelineItem, TimelineResult } from '@tellr/shared';
import type { TimelineQuery, TimelineSource } from '../../core/hooks.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { TIMELINE_DEFAULT_TIMEOUT, addressMatches, addressTerms, eventPath, mailPath, resolveSubject, runTimeline } from '../../core/timeline.js';
import { parse } from '../../routes/util.js';

const DAY = 86_400_000;

type Item = Omit<TimelineItem, 'source'>;

const requestSchema = z
  .object({
    mode: z.enum(['person', 'company']).default('person'),
    emails: z.array(z.string().max(320)).max(20).default([]),
    phones: z.array(z.string().max(50)).max(20).default([]),
    name: z.string().max(200).nullish(),
    company: z.string().max(200).nullish(),
    domain: z.string().max(253).nullish(),
    sources: z.array(z.string().max(50)).max(30).optional(),
    from: z.string().max(40).optional(),
    to: z.string().max(40).optional(),
    limit: z.number().int().min(1).max(200).default(60),
    timeoutMs: z.number().int().min(1000).max(15_000).default(TIMELINE_DEFAULT_TIMEOUT),
  })
  .refine((b) => b.emails.length || b.phones.length || b.name?.trim() || b.company?.trim() || b.domain?.trim(), { message: 'Adresse, Nummer, Name oder Firma fehlt' });

/** Je Benutzer höchstens 60 Abfragen pro Minute (jede fragt viele Quellen an) */
const rateLimit = {
  rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => (req.user?.id ? `timeline:${req.user.id}` : byNet(req)) },
};

function isoOr(v: string | undefined, fallback: number): string {
  const t = v ? Date.parse(v) : NaN;
  return new Date(Number.isFinite(t) ? t : fallback).toISOString();
}

const display = (a?: { name?: string; address: string }) => (a ? a.name?.trim() || a.address : '');

/* ───────────────────────────── Quelle: E-Mails ───────────────────────────── */

function mailSource(ctx: ModuleContext): TimelineSource {
  return {
    id: 'mail',
    label: 'E-Mails',
    type: 'mail',
    async fetch(userId, q) {
      const terms = addressTerms(q, 6);
      if (!terms.length) return [];
      const accs = ctx.accounts.withCapability(userId, 'mail');
      if (!accs.length) return [];
      const idx = ctx.hooks.searchIndex;
      const ready = idx ? await idx.readyAccounts(userId).catch(() => new Set<string>()) : new Set<string>();
      const indexedIds = accs.filter((a) => ready.has(a.id)).map((a) => a.id);
      const live = accs.filter((a) => !ready.has(a.id));
      const per = Math.min(q.limit, 50);

      const jobs: Promise<{ live: boolean; items: MessageSummary[] }>[] = [];
      // Suchindex: Absender bzw. Empfänger (inkl. Cc) – Millisekunden, kontoübergreifend
      if (idx && indexedIds.length) {
        for (const t of terms) {
          for (const dir of ['from', 'to']) {
            jobs.push(idx.search(userId, { q: `${dir}:${t}`, accountIds: indexedIds, limit: per, offset: 0 }).then((r) => ({ live: false, items: r.items })));
          }
        }
      }
      // Ohne Index: Suche beim Anbieter, Treffer unten auf passende Adressen gefiltert
      for (const a of live) {
        for (const t of terms.slice(0, 3)) {
          jobs.push(
            (async () => {
              const m = ctx.accounts.providersFor(a).mail!;
              const items = m.search
                ? (await m.search(t, { limit: per })).items
                : await (async () => {
                    const inbox = await m.getSpecialFolderId('inbox');
                    return inbox ? (await m.listMessages({ folderId: inbox, search: t, limit: per })).items : [];
                  })();
              return { live: true, items: items.map((i) => ({ ...i, accountId: i.accountId || a.id })) };
            })(),
          );
        }
      }
      const settled = await Promise.allSettled(jobs);
      const ok = settled.filter((s): s is PromiseFulfilledResult<{ live: boolean; items: MessageSummary[] }> => s.status === 'fulfilled');
      if (!ok.length && settled.length) throw (settled[0] as PromiseRejectedResult).reason;

      const seen = new Set<string>();
      const out: Item[] = [];
      for (const { live: isLive, items } of ok.map((s) => s.value)) {
        for (const m of items) {
          const key = `${m.accountId}|${m.id}`;
          if (seen.has(key) || !m.folderId) continue;
          const fromMatch = addressMatches(m.from?.address, q);
          const toMatch = [...(m.to ?? []), ...(m.cc ?? [])].some((a) => addressMatches(a.address, q));
          if (isLive && !fromMatch && !toMatch) continue;
          seen.add(key);
          const incoming = fromMatch || !toMatch;
          const recipients = (m.to ?? []).map(display).filter(Boolean);
          out.push({
            id: key,
            type: 'mail',
            at: m.date,
            title: m.subject?.trim() || '(Kein Betreff)',
            subtitle: incoming ? `Von ${display(m.from) || 'unbekannt'}` : `An ${recipients.slice(0, 3).join(', ')}${recipients.length > 3 ? ' …' : ''}`,
            direction: incoming ? 'in' : 'out',
            link: mailPath(m.accountId, m.folderId, m.id),
          });
        }
      }
      return out.sort((a, b) => b.at.localeCompare(a.at));
    },
  };
}

/* ───────────────────────────── Quelle: Termine ───────────────────────────── */

const EVENTS_TTL = 5 * 60_000;

/** Festes Fenster, das je Benutzer geladen wird (Kalender sind teurer als Suchen): ein Jahr zurück, ein halbes voraus */
const EVENTS_BACK_MS = 365 * DAY;
const EVENTS_AHEAD_MS = 183 * DAY;

function calendarSource(ctx: ModuleContext): TimelineSource {
  // Termine je Benutzer kurz zwischenspeichern (Anruf-Popup, Besprechungsvorbereitung fragen oft): immer dasselbe
  // feste Fenster, gefiltert wird lokal – je Benutzer höchstens ein Eintrag, egal welche Zeiträume angefragt werden
  const cache = new Map<string, { at: number; data: Promise<CalendarEvent[]> }>();

  const load = (userId: string): Promise<CalendarEvent[]> => {
    const now = Date.now();
    for (const [k, v] of cache) if (now - v.at > EVENTS_TTL) cache.delete(k);
    const hit = cache.get(userId);
    if (hit) return hit.data;
    // Auf Tagesgrenzen gerundet (stabile Abfragen beim Anbieter)
    const start = new Date(Math.floor((now - EVENTS_BACK_MS) / DAY) * DAY).toISOString();
    const end = new Date(Math.ceil((now + EVENTS_AHEAD_MS) / DAY) * DAY).toISOString();
    const key = userId;
    const data = (async () => {
      const accs = ctx.accounts.withCapability(userId, 'calendar');
      const lists = await Promise.allSettled(
        accs.map(async (a) => {
          const cal = ctx.accounts.providersFor(a).calendar!;
          const calendars = await cal.listCalendars();
          const events = await Promise.allSettled(calendars.map((c) => cal.listEvents(c.id, { start, end })));
          return events.flatMap((r) => (r.status === 'fulfilled' ? r.value.map((e) => ({ ...e, accountId: a.id })) : []));
        }),
      );
      const ok = lists.filter((r): r is PromiseFulfilledResult<CalendarEvent[]> => r.status === 'fulfilled');
      if (!ok.length && lists.length) throw (lists[0] as PromiseRejectedResult).reason;
      return ok.flatMap((r) => r.value);
    })();
    cache.set(key, { at: now, data });
    data.catch(() => {
      if (cache.get(key)?.data === data) cache.delete(key);
    });
    return data;
  };

  return {
    id: 'calendar',
    label: 'Termine',
    type: 'event',
    async fetch(userId, q: TimelineQuery) {
      if (!q.emails.length && !q.domain) return [];
      const now = Date.now();
      // Höchstens das geladene Fenster (ein Jahr zurück, ein halbes Jahr voraus)
      const startMs0 = Math.max(Date.parse(q.from), now - EVENTS_BACK_MS);
      const endMs0 = Math.min(Date.parse(q.to), now + EVENTS_AHEAD_MS);
      if (!(startMs0 < endMs0)) return [];
      const events = await load(userId);
      const timeOf = (iso: string, allDay?: boolean) => Date.parse(allDay && iso.length === 10 ? `${iso}T00:00:00` : iso);
      const hits = events.filter((e) => {
        if (e.status === 'cancelled' || e.busyOnly) return false;
        // Überschneidung mit dem angefragten Zeitraum
        if (!(timeOf(e.start, e.allDay) < endMs0 && timeOf(e.end || e.start, e.allDay) >= startMs0)) return false;
        return (e.attendees ?? []).some((a) => addressMatches(a.address, q)) || addressMatches(e.organizer?.address, q);
      });
      // Serien: nur die letzten drei vergangenen und das nächste künftige Vorkommen
      const bySeries = new Map<string, CalendarEvent[]>();
      const single: CalendarEvent[] = [];
      for (const e of hits) {
        if (!e.recurringEventId) single.push(e);
        else {
          const k = `${e.accountId}|${e.calendarId}|${e.recurringEventId}`;
          bySeries.set(k, [...(bySeries.get(k) ?? []), e]);
        }
      }
      const startMs = (e: CalendarEvent) => Date.parse(e.allDay && e.start.length === 10 ? `${e.start}T00:00:00` : e.start);
      for (const list of bySeries.values()) {
        list.sort((a, b) => startMs(a) - startMs(b));
        const past = list.filter((e) => startMs(e) < now);
        const next = list.find((e) => startMs(e) >= now);
        single.push(...past.slice(-3), ...(next ? [next] : []));
      }
      return single
        .map(
          (e): Item => ({
            id: `${e.accountId}|${e.calendarId}|${e.id}|${e.start}`,
            type: 'event',
            at: e.start,
            end: e.end,
            title: e.title || '(Ohne Titel)',
            subtitle:
              [e.location, e.organizer && addressMatches(e.organizer.address, q) ? `Einladung von ${display(e.organizer)}` : null].filter(Boolean).join(' · ') ||
              ((e.attendees?.length ?? 0) > 1 ? `${e.attendees!.length} Teilnehmer` : null),
            badge: e.recurringEventId ? 'Serie' : null,
            link: eventPath(e),
          }),
        )
        .sort((a, b) => b.at.localeCompare(a.at));
    },
  };
}

/* ───────────────────────────── Modul ───────────────────────────── */

export default defineModule({
  id: 'timeline',
  name: 'Kontakt-Zeitstrahl',
  description: 'Verlauf je Person und Firma: Mails, Termine, Anrufe, Aufgaben, Notizen, Dokumente und mehr',
  features: ['timeline'],

  init(ctx) {
    ctx.hooks.timelineSources.unshift(mailSource(ctx), calendarSource(ctx));
  },

  routes(app, ctx) {
    app.post('/query', { config: rateLimit }, async (req): Promise<TimelineResult> => {
      const b = parse(requestSchema, req.body);
      const now = Date.now();
      const from = isoOr(b.from, now - 2 * 365 * DAY);
      const to = isoOr(b.to, now + 365 * DAY);
      const subject = await resolveSubject(ctx, req.user, { mode: b.mode, emails: b.emails, phones: b.phones, name: b.name, company: b.company, domain: b.domain });
      return runTimeline(ctx, req.user.id, subject, { from, to, limit: b.limit, timeoutMs: b.timeoutMs, sources: b.sources });
    });
  },
});
