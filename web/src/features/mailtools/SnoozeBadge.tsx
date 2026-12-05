/** Kennzeichnung in der Nachrichtenliste: wieder fällig gewordene bzw. (in Suche/Unterhaltung) geplante Wiedervorlage */
import { AlarmClock } from 'lucide-react';
import type { MessageSummary } from '@tellr/shared';
import { formatWhen } from './api';

export function SnoozeBadge({ messages }: { messages: MessageSummary[] }) {
  const s = messages.find((m) => m.snooze?.state === 'woken')?.snooze ?? messages.find((m) => m.snooze)?.snooze;
  if (!s) return null;
  const woken = s.state === 'woken';
  return (
    <span
      className={
        woken
          ? 'inline-flex shrink-0 items-center gap-0.5 rounded bg-warning/15 px-1 text-[11px] font-medium leading-4 text-warning'
          : 'inline-flex shrink-0 items-center gap-0.5 rounded bg-surface-2 px-1 text-[11px] leading-4 text-muted'
      }
      title={woken ? 'Wiedervorlage – wieder fällig' : `Wiedervorgelegt bis ${formatWhen(s.until)}`}
    >
      <AlarmClock className="h-3 w-3" />
      {woken ? 'Wiedervorlage' : formatWhen(s.until)}
    </span>
  );
}
