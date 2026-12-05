/**
 * „Termin anlegen“ aus einer Terminabstimmung: öffnet den vorhandenen Termin-Dialog mit Titel,
 * Zeitraum des gewählten Vorschlags und den Mitgliedern der Unterhaltung als Teilnehmende.
 */
import { useMemo } from 'react';
import { addMinutes } from 'date-fns';
import type { ChatUser, EmailAddress } from '@tellr/shared';
import { Modal, Spinner } from '@/components/ui';
import { useAccountMap } from '@/lib/queries';
import { calKeyOf, useCalendars } from '@/features/calendar/api';
import { EventEditor } from '@/features/calendar/EventEditor';

export default function PollEventDialog({
  title,
  start,
  durationMin,
  attendeeIds,
  users,
  onClose,
}: {
  title: string;
  start: Date;
  durationMin: number;
  attendeeIds: string[];
  users: Map<string, ChatUser>;
  onClose: () => void;
}) {
  const accountMap = useAccountMap();
  const { data, isLoading } = useCalendars();
  const calendars = useMemo(() => data?.calendars ?? [], [data]);
  const defaultKey = useMemo(() => {
    const w = calendars.filter((c) => !c.readOnly);
    const pick = w.find((c) => c.isDefault) ?? w[0];
    return pick ? calKeyOf(pick) : '';
  }, [calendars]);

  const attendees = useMemo<EmailAddress[]>(() => {
    const seen = new Set<string>();
    const out: EmailAddress[] = [];
    for (const id of attendeeIds) {
      const u = users.get(id);
      const address = u?.email?.trim();
      if (!u || u.disabled || u.foreign || !address || seen.has(address.toLowerCase())) continue;
      seen.add(address.toLowerCase());
      out.push({ name: u.name, address });
    }
    return out;
  }, [attendeeIds, users]);

  if (isLoading) {
    return (
      <Modal open onClose={onClose} title="Neuer Termin">
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      </Modal>
    );
  }
  if (!calendars.some((c) => !c.readOnly)) {
    return (
      <Modal open onClose={onClose} title="Neuer Termin">
        <p className="text-sm text-muted">Es ist kein beschreibbarer Kalender verbunden. Verbinde ein Konto mit Kalender in den Kontoeinstellungen.</p>
      </Modal>
    );
  }
  return (
    <EventEditor
      init={{ calendarKey: defaultKey, start, end: addMinutes(start, durationMin), draft: { title, attendees } }}
      calendars={calendars}
      accountMap={accountMap}
      defaultCalendarKey={defaultKey}
      onClose={onClose}
    />
  );
}
