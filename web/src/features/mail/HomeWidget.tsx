/**
 * Kachel „Wichtige Mails“ auf der Startseite: ungelesene Mails im gemeinsamen Posteingang, die markiert
 * sind, als wichtig gesendet wurden oder – mit KI-Triage – hohe Priorität haben.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Flag, Mail, Sparkles } from 'lucide-react';
import type { MessageSummary } from '@tellr/shared';
import { useAccountsWith, useFeature } from '@/lib/queries';
import { displayAddress, formatListDate } from '@/lib/utils';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { fetchListPage } from './api';
import { messageUrl } from './links';

const MAX_ROWS = 6;

export function MailHomeWidget() {
  const accounts = useAccountsWith('mail');
  const triage = useFeature('triage');
  const { data, isLoading } = useQuery({
    queryKey: ['mail', 'home', 'important'],
    queryFn: () => fetchListPage({ kind: 'unified', role: 'inbox', unreadOnly: true }),
    enabled: accounts.length > 0,
    refetchInterval: 90_000,
    staleTime: 30_000,
  });

  const items = useMemo(
    () =>
      (data?.items ?? []).filter(
        (m: MessageSummary) => !m.seen && (m.flagged || m.importance === 'high' || (triage && m.triage?.priority === 'high' && !m.triage.done)),
      ),
    [data, triage],
  );

  if (!accounts.length) return null;

  return (
    <HomeCard
      title="Wichtige Mails"
      icon={<Mail />}
      tone={items.length ? 'warning' : 'primary'}
      count={items.length}
      to="/mail"
      toLabel="Posteingang"
      loading={isLoading}
      empty={!items.length ? (triage ? 'Keine ungelesenen Mails mit hoher Priorität oder Markierung.' : 'Keine ungelesenen markierten Mails.') : undefined}
    >
      {items.slice(0, MAX_ROWS).map((m) => (
        <HomeRow
          key={`${m.accountId}|${m.folderId}|${m.id}`}
          leading={
            m.flagged ? (
              <Flag className="h-4 w-4 fill-current text-danger" aria-label="Markiert" />
            ) : (
              <Sparkles className="h-4 w-4 text-warning" aria-label={m.triage ? `KI-Triage: ${m.triage.category}` : 'Wichtig'} />
            )
          }
          title={<span className="font-medium">{displayAddress(m.from) || 'Unbekannt'}</span>}
          subtitle={m.subject || '(kein Betreff)'}
          trailing={formatListDate(m.date)}
          to={messageUrl({ accountId: m.accountId, folderId: m.folderId, id: m.id })}
        />
      ))}
      <HomeMore count={items.length - MAX_ROWS} to={triage ? '/mail?filter=important' : '/mail?filter=flagged'} />
    </HomeCard>
  );
}
