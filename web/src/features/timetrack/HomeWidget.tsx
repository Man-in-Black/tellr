/** Kachel „Zeiterfassung“ auf der Startseite: laufende Timer (stoppbar) und die heutige Summe */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { addDays, format, startOfDay } from 'date-fns';
import { ClipboardCheck, Play, Square, Timer } from 'lucide-react';
import { Button, IconButton } from '@/components/ui';
import { useIsMobile } from '@/lib/useIsMobile';
import { openSidePanel } from '@/layout/side-panel-store';
import { HomeCard, HomeRow } from '@/features/home/HomeCard';
import { formatClock, formatDuration, useActiveEntries, useEntries, useEntryActions, useLiveTotal, useNow } from './api';
import { DayCloseForDay } from './DayClose';

export function TimetrackHomeWidget() {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const { data: running = [], isLoading } = useActiveEntries();
  const range = useMemo(() => {
    const from = startOfDay(new Date());
    return { from: from.toISOString(), to: addDays(from, 1).toISOString() };
  }, []);
  const { data: today } = useEntries({ ...range, limit: 500 });
  const total = useLiveTotal(today?.items ?? []);
  const now = useNow(running.length > 0);
  const { stop } = useEntryActions();
  const [closing, setClosing] = useState(false);

  return (
    <HomeCard
      title="Zeiterfassung"
      icon={<Timer />}
      tone={running.length ? 'success' : 'primary'}
      to="/time"
      toLabel="Öffnen"
      loading={isLoading}
      actions={
        <span className="shrink-0 whitespace-nowrap rounded-lg bg-surface-2 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums" title="Heute erfasst">
          {formatDuration(total)} h
        </span>
      }
    >
      {running.length === 0 ? (
        <p className="px-2 pb-1 text-sm text-muted">Kein Timer läuft.</p>
      ) : (
        running.map((e) => (
          <HomeRow
            key={e.id}
            leading={
              <span className="relative flex h-2 w-2">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-success" />
              </span>
            }
            title={e.description || e.projectName}
            subtitle={[e.customerName, e.projectName, e.activityName].filter(Boolean).join(' › ')}
            trailing={
              <span className="flex items-center gap-1">
                <span className="font-mono tabular-nums text-success">{formatClock((now - Date.parse(e.begin)) / 1000)}</span>
                <IconButton label="Timer stoppen" size="icon-sm" onClick={() => stop.mutate(e.id)}>
                  <Square className="h-3.5 w-3.5 fill-current" />
                </IconButton>
              </span>
            }
          />
        ))
      )}
      <div className="flex flex-wrap gap-2 px-2 pb-1 pt-2">
        <Button size="sm" icon={<Play className="h-3.5 w-3.5" />} onClick={() => (mobile ? navigate('/time') : openSidePanel('timetrack'))}>
          Timer starten
        </Button>
        <Button size="sm" variant="ghost" icon={<ClipboardCheck className="h-3.5 w-3.5" />} onClick={() => setClosing(true)}>
          Tag abschließen
        </Button>
      </div>
      {closing && <DayCloseForDay day={format(new Date(), 'yyyy-MM-dd')} onClose={() => setClosing(false)} />}
    </HomeCard>
  );
}
