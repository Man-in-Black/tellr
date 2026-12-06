/** Kachel „Termine heute“ auf der Startseite: heutige Termine der ausgewählten Kalender und der nächste anstehende */
import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { addDays, format, isToday, isTomorrow, startOfDay } from 'date-fns';
import { de } from 'date-fns/locale';
import { CalendarDays, SlidersHorizontal, Video } from 'lucide-react';
import type { CalendarEvent } from '@tellr/shared';
import { Button, IconButton } from '@/components/ui';
import { useAccountMap, useSettings } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { calKeyOf, useCalendars, useEvents } from './api';
import { HomeCalendarPicker } from './HomeCalendarPicker';
import { eventUrl } from './search';
import { eventColor, eventMeeting, parseEventDate, tellrJoinPath } from './utils';

const MAX_ROWS = 6;

function useMinuteTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

function relative(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'jetzt';
  if (min < 60) return `in ${min} Min.`;
  const h = Math.floor(min / 60);
  return `in ${h} Std.${min % 60 ? ` ${min % 60} Min.` : ''}`;
}

export function CalendarHomeWidget() {
  const navigate = useNavigate();
  const accounts = useAccountMap();
  const { data: cals, isLoading: calsLoading } = useCalendars();
  const allCalendars = cals?.calendars ?? [];
  const { settings, isLoading: settingsLoading } = useSettings();
  const [picking, setPicking] = useState(false);
  // Nur die für „Mein Tag“ ausgewählten Kalender (Einstellung homeHiddenCalendars = Ausschlussliste)
  const calendars = useMemo(() => {
    if (settingsLoading) return [];
    const hidden = new Set(settings.homeHiddenCalendars);
    return allCalendars.filter((c) => !hidden.has(calKeyOf(c)));
  }, [allCalendars, settings.homeHiddenCalendars, settingsLoading]);
  const calMap = useMemo(() => new Map(calendars.map((c) => [calKeyOf(c), c])), [calendars]);
  // Heute und die nächsten sieben Tage (für „nächster Termin“, falls heute nichts mehr ansteht)
  const range = useMemo(() => {
    const from = startOfDay(new Date());
    return { start: from.toISOString(), end: addDays(from, 8).toISOString() };
  }, []);
  const { data, isLoading } = useEvents(range, calendars.map((c) => ({ accountId: c.accountId, calendarId: c.id })));
  const now = useMinuteTick();

  const events = useMemo(
    () =>
      (data?.events ?? [])
        // keepPreviousData liefert nach einer Auswahländerung kurz noch Termine abgewählter Kalender
        .filter((e) => calMap.has(`${e.accountId}|${e.calendarId}`))
        .filter((e) => e.status !== 'cancelled' && e.myResponse !== 'declined')
        .sort((a, b) => Number(b.allDay) - Number(a.allDay) || parseEventDate(a.start).getTime() - parseEventDate(b.start).getTime()),
    [data, calMap],
  );
  const today = events.filter((e) => {
    const s = parseEventDate(e.start);
    const end = parseEventDate(e.end);
    return isToday(s) || (s.getTime() < startOfDay(new Date()).getTime() && end.getTime() > startOfDay(new Date()).getTime());
  });
  const next = events.find((e) => !e.allDay && parseEventDate(e.end).getTime() > now);

  if (!calsLoading && !allCalendars.length) return null;

  const color = (e: CalendarEvent) => eventColor(e, calMap.get(`${e.accountId}|${e.calendarId}`), accounts.get(e.accountId));
  const time = (e: CalendarEvent) => (e.allDay ? 'ganztägig' : `${format(parseEventDate(e.start), 'HH:mm')}–${format(parseEventDate(e.end), 'HH:mm')}`);
  const meeting = next ? eventMeeting(next) : null;
  const nextStart = next ? parseEventDate(next.start).getTime() : 0;
  const running = !!next && nextStart <= now;

  const filtered = !settingsLoading && calendars.length < allCalendars.length;

  return (
    <>
      <HomeCard
        title="Termine heute"
        icon={<CalendarDays />}
        count={today.length}
        to="/calendar"
        toLabel="Kalender"
        actions={
          <IconButton
            label={filtered ? `Kalender auswählen (${calendars.length} von ${allCalendars.length})` : 'Kalender auswählen'}
            size="icon-sm"
            className={cn(filtered && 'text-primary')}
            onClick={() => setPicking(true)}
            disabled={calsLoading}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </IconButton>
        }
        loading={calsLoading || settingsLoading || isLoading}
        empty={
          !calendars.length && !settingsLoading
            ? 'Kein Kalender ausgewählt.'
            : !today.length && !next
              ? 'Heute und in den nächsten Tagen keine Termine.'
              : undefined
        }
      >
        {next && (
          <div className="mx-1 mb-2 rounded-xl border border-primary/20 bg-primary-soft/60 p-3">
            <div className="text-[11px] font-semibold uppercase tracking-wide text-primary">
              {running ? 'Läuft gerade' : 'Nächster Termin'} · {running ? `bis ${format(parseEventDate(next.end), 'HH:mm')}` : relative(nextStart - now)}
            </div>
            <button type="button" className="mt-1 block w-full truncate text-left text-sm font-semibold hover:underline" onClick={() => navigate(eventUrl(next))}>
              {next.title || '(Ohne Titel)'}
            </button>
            <div className="mt-0.5 flex items-center gap-2 text-xs text-muted">
              <span>
                {isToday(new Date(nextStart)) ? 'Heute' : isTomorrow(new Date(nextStart)) ? 'Morgen' : format(new Date(nextStart), 'EEEE', { locale: de })}, {time(next)}
              </span>
              {next.location && <span className="min-w-0 truncate">· {next.location}</span>}
            </div>
            {meeting && (
              <Button
                size="sm"
                variant="primary"
                className="mt-2"
                icon={<Video className="h-3.5 w-3.5" />}
                onClick={() => {
                  const path = tellrJoinPath(meeting.url);
                  if (path) navigate(path);
                  else window.open(meeting.url, '_blank', 'noopener,noreferrer');
                }}
              >
                Teilnehmen
              </Button>
            )}
          </div>
        )}
        {today.length === 0 ? (
          <p className="px-2 pb-2 text-sm text-muted">Heute keine Termine.</p>
        ) : (
          <>
            {today.slice(0, MAX_ROWS).map((e) => {
              const past = !e.allDay && parseEventDate(e.end).getTime() < now;
              return (
                <HomeRow
                  key={`${e.accountId}|${e.calendarId}|${e.id}|${e.start}`}
                  leading={<span className="h-8 w-1 rounded-full" style={{ backgroundColor: color(e) }} />}
                  title={<span className={cn(past && 'text-muted')}>{e.title || '(Ohne Titel)'}</span>}
                  subtitle={e.location}
                  trailing={<span className="font-mono tabular-nums">{time(e)}</span>}
                  to={eventUrl(e)}
                />
              );
            })}
            <HomeMore count={today.length - MAX_ROWS} to="/calendar" />
          </>
        )}
      </HomeCard>
      <HomeCalendarPicker open={picking} onClose={() => setPicking(false)} calendars={allCalendars} accounts={accounts} />
    </>
  );
}
