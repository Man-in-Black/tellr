/**
 * Besprechungsvorbereitung im Termin: für externe Teilnehmer kompakt die letzten Mails, offene Aufgaben,
 * Notizen und weitere Einträge aus dem Kontakt-Zeitstrahl – je Person aufklappbar, geladen erst beim Aufklappen.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ClipboardList, History } from 'lucide-react';
import type { CalendarEvent, TimelineItem } from '@tellr/shared';
import { Avatar, Spinner } from '@/components/ui';
import { useAccounts, useAppInfo, useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { canOpenTimeline, openTimeline, ownMatcher, useTimeline } from './api';
import { TimelineRow, itemDate, useOpenItem } from './items';

const MAX_PEOPLE = 8;

/** Externe Teilnehmer eines Termins (ohne eigene Adressen/Domains, Räume und Ressourcen) */
export function useExternalAttendees(
  event: Pick<CalendarEvent, 'owner'> & { organizer?: { name?: string; address: string } | null; attendees?: { name?: string; address: string; type?: string }[] },
): { address: string; name?: string }[] {
  const { data: accounts } = useAccounts();
  const me = useAppInfo().data?.user?.email;
  return useMemo(() => {
    const own = ownMatcher([...(accounts ?? []).map((a) => a.email), me ?? '']);
    const out: { address: string; name?: string }[] = [];
    const seen = new Set<string>();
    const add = (address: string | undefined, name?: string) => {
      const a = address?.trim().toLowerCase();
      if (!a || !a.includes('@') || seen.has(a) || own(a) || a === event.owner?.toLowerCase()) return;
      seen.add(a);
      out.push({ address: a, name: name && name !== address ? name : undefined });
    };
    if (event.organizer) add(event.organizer.address, event.organizer.name);
    for (const at of event.attendees ?? []) if (at.type !== 'resource') add(at.address, at.name);
    return out;
  }, [accounts, me, event]);
}

/** Lohnt „Vorbereiten“? (Zeitstrahl aktiv, Termin nicht vorbei und nicht abgesagt, externe Teilnehmer) */
export function usePrepAvailable(event: CalendarEvent, now: number): boolean {
  const enabled = useFeature('timeline');
  const externals = useExternalAttendees(event);
  const end = itemDate(event.end).getTime();
  return enabled && !event.busyOnly && event.status !== 'cancelled' && end > now && externals.length > 0;
}

export function MeetingPrep({ event, defaultOpen }: { event: CalendarEvent; defaultOpen?: boolean }) {
  const enabled = useFeature('timeline');
  const externals = useExternalAttendees(event);
  // Bald anstehend (nächste 24 Stunden bzw. läuft gerade): gleich aufgeklappt
  const soon = (() => {
    const start = itemDate(event.start).getTime();
    const end = itemDate(event.end).getTime();
    const now = Date.now();
    return start - now < 24 * 3600_000 && end > now;
  })();
  const [open, setOpen] = useState(!!defaultOpen || soon);
  const ref = useRef<HTMLElement>(null);
  // Aus „Vorbereiten“ geöffnet: Abschnitt in den sichtbaren Bereich holen
  useEffect(() => {
    if (defaultOpen) {
      setOpen(true);
      ref.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }, [defaultOpen, event.id]);
  if (!enabled || event.busyOnly || !externals.length) return null;
  const people = externals.slice(0, MAX_PEOPLE);
  return (
    <section ref={ref} className="rounded-xl border border-border bg-surface-2/40">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold hover:bg-hover">
        <ClipboardList className="h-4 w-4 text-primary" />
        <span className="flex-1">Vorbereitung: Verlauf je Person</span>
        <span className="text-xs font-normal text-muted">
          {externals.length} extern{externals.length === 1 ? '' : 'e'}
        </span>
        {open ? <ChevronDown className="h-4 w-4 text-muted" /> : <ChevronRight className="h-4 w-4 text-muted" />}
      </button>
      {open && (
        <div className="space-y-1 border-t border-border px-1.5 py-1.5">
          {people.map((p, i) => (
            <PrepPerson key={p.address} person={p} eventId={event.id} defaultOpen={i === 0} />
          ))}
          {externals.length > MAX_PEOPLE && <p className="px-2 text-xs text-muted">… und {externals.length - MAX_PEOPLE} weitere</p>}
        </div>
      )}
    </section>
  );
}

/** Verlauf einer Person (letzte Mails, offene Aufgaben, Notizen, Weiteres) – auch rechts im Briefing */
export function PrepPerson({ person, eventId, defaultOpen }: { person: { address: string; name?: string }; eventId: string; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(!!defaultOpen);
  const seed = { emails: [person.address], name: person.name };
  const { data, isLoading } = useTimeline(seed, 'person', { enabled: open, limit: 25 });
  const openItem = useOpenItem();

  const parts = useMemo(() => {
    const items = data?.items ?? [];
    const now = Date.now();
    const past = items.filter((i) => itemDate(i.at).getTime() <= now);
    const mails = past.filter((i) => i.type === 'mail' || i.type === 'archive').slice(0, 3);
    const tasks = items.filter((i) => i.type === 'task' && i.open).slice(0, 4);
    const notes = items.filter((i) => i.type === 'note').slice(0, 3);
    const used = new Set([...mails, ...tasks, ...notes]);
    // Weitere Berührungspunkte (Anrufe, Vorgänge, Dokumente, frühere Termine …), ohne diesen Termin selbst
    const other = past.filter((i) => !used.has(i) && i.type !== 'mail' && i.type !== 'archive' && !(i.type === 'event' && i.id.includes(`|${eventId}|`))).slice(0, 4);
    return [
      { label: 'Letzte Mails', items: mails },
      { label: 'Offene Aufgaben', items: tasks },
      { label: 'Notizen', items: notes },
      { label: 'Weitere Einträge', items: other },
    ].filter((p) => p.items.length);
  }, [data, eventId]);

  return (
    <div className="rounded-md">
      <button type="button" onClick={() => setOpen(!open)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-hover">
        <Avatar name={person.name} email={person.address} size={22} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{person.name || person.address}</span>
          {person.name && <span className="block truncate text-[11px] text-muted">{person.address}</span>}
        </span>
        {open && isLoading && <Spinner className="h-3.5 w-3.5" />}
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted" /> : <ChevronRight className="h-3.5 w-3.5 text-muted" />}
      </button>
      {open && !isLoading && (
        <div className={cn('ml-3 border-l border-border pl-2')}>
          {parts.length === 0 ? (
            <p className="px-2 py-1 text-xs text-muted">Noch keine Mails, Aufgaben oder Notizen zu dieser Person.</p>
          ) : (
            parts.map((p) => (
              <div key={p.label} className="mt-1">
                <div className="px-2 text-[11px] font-semibold uppercase tracking-wide text-muted">{p.label}</div>
                <ul>
                  {p.items.map((i: TimelineItem) => (
                    <TimelineRow key={`${i.source}|${i.id}`} item={i} onOpen={openItem} compact />
                  ))}
                </ul>
              </div>
            ))
          )}
          {canOpenTimeline() && (
            <button type="button" onClick={() => openTimeline(seed)} className="mt-1 inline-flex items-center gap-1 px-2 pb-1 text-xs text-primary hover:underline">
              <History className="h-3 w-3" /> Ganzen Verlauf anzeigen
            </button>
          )}
        </div>
      )}
    </div>
  );
}
