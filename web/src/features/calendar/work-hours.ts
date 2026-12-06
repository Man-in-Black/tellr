/**
 * Arbeitszeiten (aus dem Profil) für die Kalenderansicht: in die Zeitzone des Browsers umrechnen,
 * als „Geschäftszeiten“ hervorheben und den sichtbaren Stundenbereich bestimmen.
 */
import type { BusinessHoursInput } from '@fullcalendar/core';
import type { WeeklyWindow } from '@tellr/shared';

const DAY_MIN = 1440;

/** Lokales Fenster in Minuten seit Mitternacht (Ende höchstens 1440) */
export interface LocalWindow {
  day: number;
  start: number;
  end: number;
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h || 0) * 60 + (m || 0);
};

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** Versatz einer Zeitzone zu UTC in Minuten zum Zeitpunkt `at` */
function offsetMin(tz: string, at: Date): number {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(at);
    const v = (t: string) => Number(parts.find((p) => p.type === t)?.value);
    const asUtc = Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute'));
    return Math.round((asUtc - Math.floor(at.getTime() / 60_000) * 60_000) / 60_000);
  } catch {
    return -at.getTimezoneOffset();
  }
}

/** Fenster aus der Profil-Zeitzone in die lokale Zeit umrechnen (Stand `at`), über Mitternacht geteilt */
export function toLocalWindows(windows: WeeklyWindow[], tz: string | undefined, at: Date): LocalWindow[] {
  const shift = tz ? -at.getTimezoneOffset() - offsetMin(tz, at) : 0;
  const out: LocalWindow[] = [];
  for (const w of windows) {
    let s = toMin(w.start) + shift;
    let e = toMin(w.end) + shift;
    if (e <= s) continue;
    let day = w.day;
    while (s < 0) {
      s += DAY_MIN;
      e += DAY_MIN;
      day = (day + 6) % 7;
    }
    while (s >= DAY_MIN) {
      s -= DAY_MIN;
      e -= DAY_MIN;
      day = (day + 1) % 7;
    }
    out.push({ day, start: s, end: Math.min(e, DAY_MIN) });
    if (e > DAY_MIN) out.push({ day: (day + 1) % 7, start: 0, end: e - DAY_MIN });
  }
  return out;
}

export function businessHoursOf(windows: LocalWindow[]): BusinessHoursInput {
  return windows.map((w) => ({ daysOfWeek: [w.day], startTime: hhmm(w.start), endTime: hhmm(w.end) }));
}

/** Frühester Arbeitsbeginn (Minuten) – zum Hinscrollen */
export const earliestStart = (windows: LocalWindow[]) => (windows.length ? Math.min(...windows.map((w) => w.start)) : null);

/**
 * Sichtbarer Stundenbereich: Arbeitszeit ± Puffer (auf volle Stunden), erweitert um alle Termine mit Uhrzeit
 * im angezeigten Zeitraum. Termine über Mitternacht zeigen den ganzen Tag.
 */
export function visibleHours(
  windows: LocalWindow[],
  before: number,
  after: number,
  events: { start?: unknown; end?: unknown; allDay?: boolean }[],
  range: { start: Date; end: Date } | null,
): { slotMinTime: string; slotMaxTime: string } | null {
  if (!windows.length) return null;
  const pad = (h: number) => Math.min(12, Math.max(0, Number.isFinite(h) ? Math.trunc(h) : 0)) * 60;
  let min = Math.min(...windows.map((w) => w.start)) - pad(before);
  let max = Math.max(...windows.map((w) => w.end)) + pad(after);
  if (range) {
    const rs = range.start.getTime();
    const re = range.end.getTime();
    for (const ev of events) {
      if (ev.allDay || typeof ev.start !== 'string') continue;
      const s = new Date(ev.start);
      const e = typeof ev.end === 'string' ? new Date(ev.end) : new Date(s.getTime() + 30 * 60_000);
      if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime()) || e.getTime() <= rs || s.getTime() >= re) continue;
      const last = new Date(e.getTime() - 1);
      if (s.toDateString() !== last.toDateString()) {
        min = 0;
        max = DAY_MIN;
        break;
      }
      min = Math.min(min, s.getHours() * 60 + s.getMinutes());
      max = Math.max(max, e.toDateString() === s.toDateString() ? e.getHours() * 60 + e.getMinutes() : DAY_MIN);
    }
  }
  min = Math.max(0, Math.floor(min / 60) * 60);
  max = Math.min(DAY_MIN, Math.ceil(max / 60) * 60);
  if (max - min < 60) max = Math.min(DAY_MIN, min + 60);
  return { slotMinTime: `${hhmm(min)}:00`, slotMaxTime: max === DAY_MIN ? '24:00:00' : `${hhmm(max)}:00` };
}
