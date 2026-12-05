import { useQuery } from '@tanstack/react-query';
import { useFeature } from '@/lib/queries';
import { fetchFollowUps, toolKeys } from './api';

/** Zähler für die Seitenleiste: Mails ohne Antwort, deren Erinnerung fällig ist */
export function useDueFollowUpCount(): number {
  const enabled = useFeature('mailtools');
  const { data } = useQuery({ queryKey: toolKeys.followups, queryFn: fetchFollowUps, enabled, staleTime: 60_000, refetchInterval: 5 * 60_000 });
  return enabled ? (data ?? []).filter((f) => f.status === 'due').length : 0;
}
