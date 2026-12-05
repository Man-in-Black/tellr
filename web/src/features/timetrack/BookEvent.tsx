/**
 * Termin → Zeiteintrag: Knopf „Als Zeit buchen“ im Termin-Detail (Erweiterungspunkt `eventActions`) und
 * – auf Wunsch (Einstellungen → Zeiterfassung → Tagesabschluss) – die Frage „Zeit buchen?“ kurz nach
 * dem Ende eines Termins. Dauer, Beschreibung und Verknüpfung sind vorbelegt; das Projekt kommt vom
 * gleichen Termin früher bzw. gleicher Beschreibung, sonst bleibt es zum Wählen leer.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { addDays, startOfDay } from 'date-fns';
import { Timer } from 'lucide-react';
import type { CalendarEvent, TtSuggestion } from '@tellr/shared';
import { Button } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import type { EventExtensionProps } from '@/modules/types';
import { useCalendars, useEvents } from '@/features/calendar/api';
import { EntryEditor } from './components';
import { fetchEventBooking } from './day-close-api';

/** Dialog „Termin als Zeit buchen“ mit Vorbelegung vom Server */
export function BookEventDialog({ suggestion, onClose }: { suggestion: TtSuggestion; onClose: () => void }) {
  return (
    <EntryEditor
      entry={null}
      title={suggestion.bookedEntryId ? 'Termin erneut als Zeit buchen' : 'Termin als Zeit buchen'}
      defaultRange={{ begin: new Date(suggestion.begin), duration: Math.max(60, suggestion.duration) }}
      defaults={{ description: suggestion.description, projectId: suggestion.projectId, activityId: suggestion.activityId, links: suggestion.link ? [suggestion.link] : [] }}
      onSaved={() => toast.success('Zeit gebucht')}
      onClose={onClose}
    />
  );
}

const bookable = (ev: CalendarEvent) => !ev.allDay && !ev.busyOnly && ev.status !== 'cancelled' && Date.parse(ev.end) > Date.parse(ev.start);

/** Knopf im Termin-Detail */
export function BookEventTimeButton({ event }: EventExtensionProps) {
  const [busy, setBusy] = useState(false);
  const [suggestion, setSuggestion] = useState<TtSuggestion | null>(null);
  if (!bookable(event)) return null;
  const open = async () => {
    setBusy(true);
    try {
      const s = await fetchEventBooking(event);
      if (s.bookedEntryId) toast.info('Dieser Termin ist bereits als Zeit gebucht');
      setSuggestion(s);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button size="sm" icon={<Timer className="h-4 w-4" />} loading={busy} onClick={() => void open()}>
        Als Zeit buchen
      </Button>
      {suggestion && <BookEventDialog suggestion={suggestion} onClose={() => setSuggestion(null)} />}
    </>
  );
}

/* ═════════════════════════════ „Zeit buchen?“ nach Terminende ═════════════════════════════ */

const PROMPTED_KEY = 'tellr.timetrack.bookPrompted';
/** So lange nach dem Ende wird noch gefragt */
const ASK_WINDOW_MS = 20 * 60_000;

const eventKey = (ev: CalendarEvent) => `${ev.accountId}|${ev.id}|${ev.start}`;

function loadPrompted(): Record<string, number> {
  try {
    const v = JSON.parse(localStorage.getItem(PROMPTED_KEY) ?? '{}') as Record<string, number>;
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

function markPrompted(key: string) {
  const all = loadPrompted();
  const cutoff = Date.now() - 2 * 86400_000;
  for (const [k, t] of Object.entries(all)) if (t < cutoff) delete all[k];
  all[key] = Date.now();
  try {
    localStorage.setItem(PROMPTED_KEY, JSON.stringify(all));
  } catch {
    /* egal */
  }
}

/** Prüft minütlich die heutigen Termine (nur mit Einstellung „Zeit buchen?“, siehe module.tsx) */
export function EventEndWatcher() {
  const { data: cals } = useCalendars();
  const calendars = cals?.calendars ?? [];
  const [day, setDay] = useState(() => startOfDay(new Date()).getTime());
  const range = useMemo(() => ({ start: new Date(day).toISOString(), end: addDays(new Date(day), 1).toISOString() }), [day]);
  const { data, refetch } = useEvents(range, calendars.map((c) => ({ accountId: c.accountId, calendarId: c.id })));
  const [now, setNow] = useState(() => Date.now());
  const [booking, setBooking] = useState<TtSuggestion | null>(null);
  const checking = useRef(new Set<string>());

  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now());
      const d = startOfDay(new Date()).getTime();
      setDay((cur) => (cur === d ? cur : d));
    }, 60_000);
    // Termine regelmäßig neu laden (verschoben, neu eingeladen …)
    const r = setInterval(() => void refetch(), 10 * 60_000);
    return () => {
      clearInterval(t);
      clearInterval(r);
    };
  }, [refetch]);

  useEffect(() => {
    const prompted = loadPrompted();
    for (const ev of data?.events ?? []) {
      if (!bookable(ev) || ev.myResponse === 'declined' || ev.showAs === 'free') continue;
      const end = Date.parse(ev.end);
      if (end > now || now - end > ASK_WINDOW_MS) continue;
      const key = eventKey(ev);
      if (prompted[key] || checking.current.has(key)) continue;
      checking.current.add(key);
      void fetchEventBooking(ev)
        .then((s) => {
          markPrompted(key);
          if (s.bookedEntryId) return;
          const title = ev.title || 'Termin';
          toast(`„${title}“ ist zu Ende`, {
            description: 'Zeit buchen?',
            duration: 60_000,
            action: { label: 'Zeit buchen', onClick: () => setBooking(s) },
          });
          if (typeof document !== 'undefined' && document.hidden && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
            try {
              const n = new Notification('Zeit buchen?', { body: `„${title}“ ist zu Ende`, tag: `tt-book-${key}` });
              n.onclick = () => {
                window.focus();
                setBooking(s);
                n.close();
              };
            } catch {
              /* manche Browser erlauben Notification() nur im Service Worker */
            }
          }
        })
        .catch(() => undefined)
        .finally(() => checking.current.delete(key));
    }
  }, [data, now]);

  return booking ? <BookEventDialog suggestion={booking} onClose={() => setBooking(null)} /> : null;
}
