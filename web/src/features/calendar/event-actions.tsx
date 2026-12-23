/**
 * Aktionen für einen Termin (Bearbeiten, Löschen, Zusagen) inklusive Rückfrage bei
 * Serienterminen – gemeinsam genutzt von der Detailansicht und dem Rechtsklick-Menü.
 */
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { CalendarEvent, EventResponse } from '@tellr/shared';
import { useConfirm } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { deleteEvent, getEvent, invalidateEvents, respondToEvent, withDetails } from './api';
import { deleteFollowing, followingRule, isFirstOccurrence, isOccurrence, isRecurring, useSeriesScope, type SplitContext } from './series';
import { formatEventRange, parseEventDate } from './utils';

interface Opts {
  /** Bereits geladener Serienmaster (spart einen Abruf) */
  series?: CalendarEvent;
  /** Ladeanzeige der aufrufenden Ansicht */
  setBusy?: (b: string | null) => void;
}

export function useEventActions() {
  const qc = useQueryClient();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const { askScope, dialog: scopeDialog } = useSeriesScope();
  const masterOf = async (event: CalendarEvent, series?: CalendarEvent) => series ?? (await getEvent(event.accountId, event.calendarId, event.recurringEventId!));

  /**
   * Bearbeiten – mit der Instanz, dem Serienmaster (ganze Serie) oder, bei „dieser und
   * alle folgenden“, einem Entwurf des neuen Serienteils samt `split`
   */
  const edit = async (listed: CalendarEvent, onEdit: (event: CalendarEvent, split?: SplitContext) => void, opts: Opts = {}) => {
    let event = listed;
    try {
      event = await withDetails(listed);
    } catch (err) {
      toast.error(errorMessage(err));
      return;
    }
    if (!isOccurrence(event)) return onEdit(event);
    const scope = await askScope('edit', event);
    if (!scope) return;
    if (scope === 'occurrence') return onEdit(event);
    opts.setBusy?.('edit');
    try {
      const master = await masterOf(event, opts.series);
      if (scope === 'series' || isFirstOccurrence(master, event)) return onEdit(master);
      // Entwurf des neuen Serienteils: Inhalte der Serie, Zeiten dieses Termins
      const rule = await followingRule(master, event);
      onEdit({ ...master, start: event.start, end: event.end, allDay: event.allDay, recurrence: rule }, { master, occurrence: event });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      opts.setBusy?.(null);
    }
  };

  /** Löschen – liefert true, wenn gelöscht wurde */
  const remove = async (event: CalendarEvent, opts: Opts = {}): Promise<boolean> => {
    let targetId = event.id;
    let done = 'Termin gelöscht';
    let following = false;
    if (isOccurrence(event)) {
      const scope = await askScope('delete', event);
      if (!scope) return false;
      if (scope === 'series') {
        targetId = event.recurringEventId!;
        done = 'Serie gelöscht';
      } else if (scope === 'following') {
        following = true;
        done = 'Dieser und alle folgenden Termine gelöscht';
      } else done = 'Termin gelöscht – die übrige Serie bleibt bestehen';
    } else {
      const msg = isRecurring(event)
        ? `„${event.title || 'Ohne Titel'}“ ist eine Terminserie. Alle Termine der Serie löschen?`
        : `Termin „${event.title || 'Ohne Titel'}“ wirklich löschen?`;
      if (!(await confirm(msg, { danger: true }))) return false;
    }
    opts.setBusy?.('delete');
    try {
      if (following) await deleteFollowing({ master: await masterOf(event, opts.series), occurrence: event });
      else await deleteEvent(event.accountId, event.calendarId, targetId);
      toast.success(done);
      await invalidateEvents(qc);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      opts.setBusy?.(null);
    }
  };

  /**
   * Mehrere Termine nach einer gemeinsamen Rückfrage löschen. Bei Serien nur die ausgewählten
   * Vorkommen. Liefert die gelöschten Termine (leer bei Abbruch).
   */
  const removeMany = async (events: CalendarEvent[]): Promise<CalendarEvent[]> => {
    if (!events.length) return [];
    if (events.length === 1) return (await remove(events[0]!)) ? events : [];
    const sorted = [...events].sort((a, b) => parseEventDate(a.start).getTime() - parseEventDate(b.start).getTime());
    const wholeSeries = (e: CalendarEvent) => isRecurring(e) && !isOccurrence(e);
    const ok = await confirm(
      <div className="space-y-3">
        <p>{events.length} Termine wirklich löschen?</p>
        <ul className="max-h-60 space-y-1.5 overflow-auto rounded-lg border border-border p-2.5">
          {sorted.map((e) => (
            <li key={`${e.accountId}|${e.calendarId}|${e.id}`}>
              <span className="block truncate font-medium">{e.title || '(Ohne Titel)'}</span>
              <span className="block text-xs text-muted">
                {formatEventRange(e)}
                {wholeSeries(e) && <span className="text-danger"> · gesamte Serie</span>}
              </span>
            </li>
          ))}
        </ul>
        {events.some(isOccurrence) && <p className="text-xs text-muted">Bei Serienterminen wird nur der ausgewählte Termin gelöscht, die übrige Serie bleibt bestehen.</p>}
        {events.some((e) => e.attendees?.length) && <p className="text-xs text-muted">Teilnehmende erhalten je nach Anbieter automatisch eine Absage.</p>}
      </div>,
      { danger: true },
    );
    if (!ok) return [];

    const toastId = toast.loading(`${events.length} Termine werden gelöscht …`);
    const done: CalendarEvent[] = [];
    const errors: string[] = [];
    // Je Konto nacheinander: Vorkommen einer CalDAV-Serie liegen im selben Objekt, parallele Änderungen kämen sich in die Quere
    const byAccount = new Map<string, CalendarEvent[]>();
    for (const e of sorted) byAccount.set(e.accountId, [...(byAccount.get(e.accountId) ?? []), e]);
    await Promise.all(
      [...byAccount.values()].map(async (list) => {
        for (const e of list) {
          try {
            await deleteEvent(e.accountId, e.calendarId, e.id);
            done.push(e);
          } catch (err) {
            errors.push(`„${e.title || 'Ohne Titel'}“: ${errorMessage(err)}`);
          }
        }
      }),
    );
    if (errors.length) {
      toast.error(`${errors.length} von ${events.length} Terminen konnten nicht gelöscht werden`, { id: toastId, description: [...errors.slice(0, 3), ...(errors.length > 3 ? ['…'] : [])].join(' · ') });
    } else toast.success(`${done.length} Termine gelöscht`, { id: toastId });
    await invalidateEvents(qc);
    return done;
  };

  /** Einladung beantworten – liefert true bei Erfolg */
  const respond = async (event: CalendarEvent, response: EventResponse, opts: Opts = {}): Promise<boolean> => {
    opts.setBusy?.(response);
    try {
      await respondToEvent(event.accountId, event.calendarId, event.id, response);
      toast.success(response === 'accept' ? 'Zugesagt' : response === 'decline' ? 'Abgesagt' : 'Mit Vorbehalt angenommen');
      await invalidateEvents(qc);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    } finally {
      opts.setBusy?.(null);
    }
  };

  return {
    edit,
    remove,
    removeMany,
    respond,
    dialog: (
      <>
        {confirmDialog}
        {scopeDialog}
      </>
    ),
  };
}
