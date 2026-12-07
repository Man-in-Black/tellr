/**
 * Fehlgeschlagener Versand, überall sichtbar:
 *  – rotes Badge am Mail-Symbol (eingeklappte und mobile Navigation)
 *  – in der ausgeklappten Navigation eine rote Zeile unter „Mail“ mit Link auf /mail/failed
 * Die Liste teilt sich die Abfrage mit „Geplant“ (mailKeys.scheduled); send.status-Ereignisse frischen sie auf.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { cn } from '@/lib/utils';
import { fetchScheduled, mailKeys } from './api';

export function useScheduledSends() {
  return useQuery({ queryKey: mailKeys.scheduled, queryFn: fetchScheduled, refetchInterval: 60_000, staleTime: 15_000 });
}

export function useFailedSendCount(): number {
  const { data } = useScheduledSends();
  return data?.filter((j) => j.status === 'failed').length ?? 0;
}

export const failedSendsLabel = (n: number) => (n === 1 ? '1 Versand fehlgeschlagen' : `${n} Sendungen fehlgeschlagen`);

/** NavItem.Status des Mail-Eintrags */
export function MailNavStatus({ variant }: { variant: 'rail' | 'dot' | 'icon' }) {
  const n = useFailedSendCount();
  if (!n) return null;
  const label = n > 99 ? '99+' : String(n);
  if (variant === 'rail') {
    return (
      <Link
        to="/mail/failed"
        className="-mt-0.5 mb-1 flex items-center gap-1.5 rounded-lg py-1 pl-[2.375rem] pr-2.5 text-xs font-medium text-danger hover:bg-hover"
        title="Nicht gesendete Nachrichten anzeigen"
      >
        <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold tabular-nums text-white">
          {label}
        </span>
        <span className="min-w-0 flex-1 truncate">Nicht gesendet</span>
      </Link>
    );
  }
  return (
    <span
      className={cn(
        'pointer-events-none absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold tabular-nums text-white ring-2 ring-surface',
        variant === 'dot' ? 'bottom-0 right-1' : '-left-2 -top-1.5',
      )}
      title={failedSendsLabel(n)}
      aria-label={failedSendsLabel(n)}
    >
      {label}
    </span>
  );
}
