/**
 * Freie Zeitfenster einer Buchungsseite: wöchentliche Verfügbarkeit (in der Zone des Inhabers, über
 * core/availability.ts in konkrete UTC-Zeiträume umgerechnet) minus belegte Zeiten (Kalender + bestehende
 * Buchungen, jeweils mit Puffer), dazu Mindestvorlauf, Buchungshorizont und Höchstzahl je Tag.
 */
import type { CalendarEvent } from '@tellr/shared';
import { expandWorkingHours } from '../../core/availability.js';
import { zonedToUtc } from '../dav/time.js';
import type { PageRecord } from './store.js';

const MIN = 60_000;
const DAY = 86_400_000;

export interface Interval {
  start: number;
  end: number;
}

/** Datum (YYYY-MM-DD) eines Zeitpunkts in einer Zone */
export function localDate(ms: number, tz: string): string {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
  return f.format(new Date(ms));
}

/**
 * Belegte Zeiten aus Kalenderterminen: abgesagte, als „frei“ markierte und abgelehnte Termine zählen nicht;
 * ganztägige nur, wenn sie ausdrücklich als belegt/abwesend markiert sind (Geburtstage, Feiertage … sind meist „frei“).
 */
export function busyFromEvents(events: CalendarEvent[], tz: string): Interval[] {
  const out: Interval[] = [];
  for (const ev of events) {
    if (ev.status === 'cancelled' || ev.showAs === 'free' || ev.myResponse === 'declined') continue;
    if (ev.allDay) {
      if (ev.showAs !== 'busy' && ev.showAs !== 'oof') continue;
      const [y, m, d] = ev.start.slice(0, 10).split('-').map(Number);
      const [y2, m2, d2] = ev.end.slice(0, 10).split('-').map(Number);
      if (!y || !m || !d || !y2 || !m2 || !d2) continue;
      out.push({ start: zonedToUtc(y, m, d, 0, 0, 0, tz).getTime(), end: zonedToUtc(y2, m2, d2, 0, 0, 0, tz).getTime() });
      continue;
    }
    const s = Date.parse(ev.start);
    const e = Date.parse(ev.end);
    if (Number.isFinite(s) && Number.isFinite(e) && e > s) out.push({ start: s, end: e });
  }
  return out;
}

export interface SlotInput {
  page: PageRecord;
  duration: number;
  /** Gesuchter Bereich (UTC ms) */
  range: Interval;
  /** Belegte Zeiten (Kalender und bestehende Buchungen) */
  busy: Interval[];
  /** Beginn bestehender Buchungen dieser Seite (für die Höchstzahl je Tag) */
  pageBookings: number[];
  now: number;
}

/** Freie Startzeiten (UTC ms, aufsteigend) */
export function computeSlots({ page, duration, range, busy, pageBookings, now }: SlotInput): number[] {
  const tz = page.timeZone;
  const earliest = Math.max(range.start, now + page.minNotice * MIN);
  const latest = Math.min(range.end, now + page.maxDaysAhead * DAY);
  if (latest <= earliest) return [];
  const step = (page.slotInterval > 0 ? page.slotInterval : duration) * MIN;
  const dur = duration * MIN;
  const before = page.bufferBefore * MIN;
  const after = page.bufferAfter * MIN;

  // Fenster über ganze Tage ausrechnen (sonst begännen angeschnittene Fenster zu krummen Zeiten) und erst danach filtern
  const wide = { start: new Date(earliest - DAY).toISOString(), end: new Date(latest + DAY).toISOString() };
  const windows: Interval[] = [];
  for (const w of page.windows) {
    for (const r of expandWorkingHours({ days: [w.day], start: w.start, end: w.end, timeZone: tz }, wide, tz)) {
      windows.push({ start: Date.parse(r.start), end: Date.parse(r.end) });
    }
  }
  windows.sort((a, b) => a.start - b.start);

  const blocked = [...busy].sort((a, b) => a.start - b.start);
  const perDay = new Map<string, number>();
  if (page.maxPerDay > 0) for (const s of pageBookings) perDay.set(localDate(s, tz), (perDay.get(localDate(s, tz)) ?? 0) + 1);

  const out = new Set<number>();
  for (const w of windows) {
    for (let s = w.start; s + dur <= w.end; s += step) {
      if (s < earliest || s >= latest) continue;
      const bs = s - before;
      const be = s + dur + after;
      if (blocked.some((b) => b.start < be && b.end > bs)) continue;
      if (page.maxPerDay > 0 && (perDay.get(localDate(s, tz)) ?? 0) >= page.maxPerDay) continue;
      out.add(s);
    }
  }
  return [...out].sort((a, b) => a - b);
}
