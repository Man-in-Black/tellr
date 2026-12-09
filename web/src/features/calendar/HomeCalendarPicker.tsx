/** Auswahl der Kalender, die die Kachel „Termine heute“ auf „Mein Tag“ berücksichtigt (Benutzereinstellung) */
import type { AccountInfo, CalendarInfo } from '@tellr/shared';
import { useSettings } from '@/lib/queries';
import { CalendarPicker } from './CalendarPicker';

export function HomeCalendarPicker({
  open,
  onClose,
  calendars,
  accounts,
}: {
  open: boolean;
  onClose: () => void;
  calendars: CalendarInfo[];
  accounts: Map<string, AccountInfo>;
}) {
  const { settings } = useSettings();
  return (
    <CalendarPicker
      open={open}
      onClose={onClose}
      calendars={calendars}
      accounts={accounts}
      title="Kalender für „Mein Tag“"
      description="Welche Kalender sollen in „Termine heute“ erscheinen? Neue Kalender sind automatisch dabei."
      emptyHint="Ohne ausgewählten Kalender zeigt die Kachel keine Termine."
      hidden={settings.homeHiddenCalendars}
      toPatch={(next) => ({ homeHiddenCalendars: next })}
    />
  );
}
