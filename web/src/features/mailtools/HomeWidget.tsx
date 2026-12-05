/**
 * Kachel „Wiedervorlage“ auf der Startseite: fällig gewordene Wiedervorlagen und Mails ohne Antwort
 * (Nachfassen), dazu die nächste geplante Wiedervorlage.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlarmClock, MailWarning } from 'lucide-react';
import { useAccountsWith } from '@/lib/queries';
import { displayAddress } from '@/lib/utils';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { messageUrl } from '@/features/mail/links';
import { fetchFollowUps, fetchSnoozes, formatWhen, toolKeys } from './api';

const MAX_ROWS = 6;

export function MailToolsHomeWidget() {
  const accounts = useAccountsWith('mail');
  const snoozes = useQuery({ queryKey: toolKeys.snoozes, queryFn: fetchSnoozes, refetchInterval: 60_000, enabled: accounts.length > 0 });
  const followups = useQuery({ queryKey: toolKeys.followups, queryFn: fetchFollowUps, refetchInterval: 60_000, enabled: accounts.length > 0 });

  const woken = useMemo(() => (snoozes.data ?? []).filter((s) => s.state === 'woken'), [snoozes.data]);
  const due = useMemo(() => (followups.data ?? []).filter((f) => f.status === 'due'), [followups.data]);
  const next = useMemo(
    () => (snoozes.data ?? []).filter((s) => s.state === 'pending').sort((a, b) => a.until.localeCompare(b.until))[0],
    [snoozes.data],
  );

  if (!accounts.length) return null;
  const count = woken.length + due.length;
  const rows = [
    ...due.map((f) => (
      <HomeRow
        key={`f-${f.id}`}
        leading={<MailWarning className="h-4 w-4 text-warning" aria-label="Keine Antwort" />}
        title={<span className="font-medium">Keine Antwort: {f.to.map((a) => displayAddress(a)).join(', ') || 'Empfänger'}</span>}
        subtitle={f.subject || '(kein Betreff)'}
        to={f.folderId && f.messageId ? messageUrl({ accountId: f.accountId, folderId: f.folderId, id: f.messageId }) : '/mail/snoozed'}
      />
    )),
    ...woken.map((s) => (
      <HomeRow
        key={`s-${s.groupId}`}
        leading={<AlarmClock className="h-4 w-4 text-primary" aria-label="Wiedervorlage" />}
        title={<span className="font-medium">{displayAddress(s.from) || 'Unbekannt'}</span>}
        subtitle={s.subject || '(kein Betreff)'}
        to={messageUrl({ accountId: s.accountId, folderId: s.folderId, id: s.id })}
      />
    )),
  ];

  return (
    <HomeCard
      title="Wiedervorlage"
      icon={<AlarmClock />}
      tone={count ? 'warning' : 'primary'}
      count={count}
      to="/mail/snoozed"
      toLabel="Übersicht"
      loading={snoozes.isLoading || followups.isLoading}
      empty={!count ? (next ? `Nichts fällig – nächste Wiedervorlage ${formatWhen(next.until)}.` : 'Nichts fällig.') : undefined}
    >
      {rows.slice(0, MAX_ROWS)}
      <HomeMore count={rows.length - MAX_ROWS} to="/mail/snoozed" />
    </HomeCard>
  );
}
