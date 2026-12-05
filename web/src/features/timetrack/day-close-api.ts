/** Tagesabschluss: Einstellungen, Vorschläge vom Server und Lücken im Arbeitstag */
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_TT_DAY_CLOSE, type CalendarEvent, type TtDayCloseSettings, type TtEntry, type TtSuggestion, type TtSuggestionList } from '@tellr/shared';
import { api } from '@/lib/api';
import { useSettings, useUpdateSettings } from '@/lib/queries';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Persönliche Einstellungen zum Tagesabschluss (UserSettings.modules.timetrack) */
export function useDayCloseSettings(): { settings: TtDayCloseSettings; update: (patch: Partial<TtDayCloseSettings>) => Promise<unknown> } {
  const { settings } = useSettings();
  const mutation = useUpdateSettings();
  const raw = (settings.modules?.timetrack as Partial<TtDayCloseSettings> | undefined) ?? {};
  const current: TtDayCloseSettings = {
    coreStart: typeof raw.coreStart === 'string' && HHMM.test(raw.coreStart) ? raw.coreStart : DEFAULT_TT_DAY_CLOSE.coreStart,
    coreEnd: typeof raw.coreEnd === 'string' && HHMM.test(raw.coreEnd) ? raw.coreEnd : DEFAULT_TT_DAY_CLOSE.coreEnd,
    suggestMails: typeof raw.suggestMails === 'boolean' ? raw.suggestMails : DEFAULT_TT_DAY_CLOSE.suggestMails,
    bookAfterEvent: typeof raw.bookAfterEvent === 'boolean' ? raw.bookAfterEvent : DEFAULT_TT_DAY_CLOSE.bookAfterEvent,
  };
  return {
    settings: current,
    update: (patch) => mutation.mutateAsync({ modules: { ...(settings.modules ?? {}), timetrack: { ...raw, ...current, ...patch } } }),
  };
}

export function useSuggestions(from: string, to: string, optional: string[], enabled: boolean) {
  const opt = [...optional].sort().join(',');
  return useQuery({
    queryKey: ['timetrack', 'suggestions', from, to, opt],
    queryFn: () => api<TtSuggestionList>('/timetrack/suggestions', { query: { from, to, optional: opt || undefined } }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** Vorbelegung für „Als Zeit buchen“ eines Termins (Projekt vom gleichen Termin früher bzw. gleicher Beschreibung) */
export function fetchEventBooking(ev: CalendarEvent) {
  return api<TtSuggestion>('/timetrack/suggestions/event', {
    method: 'POST',
    body: { accountId: ev.accountId, calendarId: ev.calendarId, eventId: ev.id, recurringEventId: ev.recurringEventId ?? null, title: ev.title ?? '', start: ev.start, end: ev.end },
  });
}

export interface Gap {
  from: number;
  to: number;
}

/** Kürzere Lücken (Rundung, Kaffee) nicht melden */
const MIN_GAP_MS = 10 * 60_000;

const atTime = (day: string, hhmm: string) => new Date(`${day}T${hhmm}:00`).getTime();

/**
 * Lücken im Arbeitstag: zwischen erstem und letztem Eintrag bzw. – falls eingestellt – innerhalb der Kernzeit
 * (früherer Beginn bzw. späteres Ende zählt). Heute höchstens bis jetzt.
 */
export function computeGaps(day: string, entries: TtEntry[], s: Pick<TtDayCloseSettings, 'coreStart' | 'coreEnd'>, now = Date.now()): Gap[] {
  const segs = entries
    .map((e) => ({ from: Date.parse(e.begin), to: e.end ? Date.parse(e.end) : now }))
    .filter((x) => Number.isFinite(x.from) && Number.isFinite(x.to) && x.to > x.from)
    .sort((a, b) => a.from - b.from);
  let start = segs.length ? segs[0]!.from : Infinity;
  let end = segs.length ? Math.max(...segs.map((x) => x.to)) : -Infinity;
  if (s.coreStart) start = Math.min(start, atTime(day, s.coreStart));
  if (s.coreEnd) end = Math.max(end, atTime(day, s.coreEnd));
  end = Math.min(end, now);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];
  const gaps: Gap[] = [];
  let cursor = start;
  for (const seg of segs) {
    if (seg.from > cursor && seg.from - cursor >= MIN_GAP_MS) gaps.push({ from: cursor, to: Math.min(seg.from, end) });
    cursor = Math.max(cursor, seg.to);
    if (cursor >= end) break;
  }
  if (end > cursor && end - cursor >= MIN_GAP_MS) gaps.push({ from: cursor, to: end });
  return gaps.filter((g) => g.to - g.from >= MIN_GAP_MS);
}

/** Überschneidet sich ein Vorschlag mit einer Lücke? */
export const fillsGap = (sg: Pick<TtSuggestion, 'begin' | 'end'>, gaps: Gap[]) => {
  const b = Date.parse(sg.begin);
  const e = Date.parse(sg.end);
  return gaps.some((g) => b < g.to && e > g.from);
};
