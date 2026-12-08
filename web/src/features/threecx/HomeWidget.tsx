/** Kachel „Verpasste Anrufe“ auf der Startseite (nur mit eingerichteter 3CX-Nebenstelle) */
import { useMemo } from 'react';
import { startOfDay } from 'date-fns';
import { PhoneCall, PhoneMissed } from 'lucide-react';
import { IconButton } from '@/components/ui';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { useCallLog, useClickToCall, useThreeCxLine } from './api';

const MAX_ROWS = 6;

export function MissedCallsHomeWidget() {
  const { ready, call } = useClickToCall();
  const { instanceId } = useThreeCxLine();
  const { data, isLoading } = useCallLog(instanceId, 1, ready);
  const missed = useMemo(() => {
    const from = startOfDay(new Date()).getTime();
    return (data?.entries ?? []).filter((c) => c.direction === 'missed' && Date.parse(c.start) >= from);
  }, [data]);

  if (!ready) return null;

  return (
    <HomeCard
      title="Verpasste Anrufe"
      icon={<PhoneMissed />}
      tone={missed.length ? 'danger' : 'primary'}
      count={missed.length}
      to="/phone"
      toLabel="Telefon"
      loading={isLoading}
      empty={!missed.length ? 'Heute keine verpassten Anrufe.' : undefined}
    >
      {missed.slice(0, MAX_ROWS).map((c) => (
        <HomeRow
          key={c.id}
          leading={<PhoneMissed className="h-4 w-4 text-danger" />}
          title={c.name || c.number || 'Unbekannt'}
          subtitle={c.name && c.number ? c.number : undefined}
          trailing={
            <span className="flex items-center gap-1">
              {new Date(c.start).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}
              {c.number && (
                <IconButton label="Zurückrufen" size="icon-sm" onClick={() => call(c.number!)}>
                  <PhoneCall className="h-3.5 w-3.5" />
                </IconButton>
              )}
            </span>
          }
        />
      ))}
      <HomeMore count={missed.length - MAX_ROWS} to="/phone" />
    </HomeCard>
  );
}
