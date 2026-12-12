/**
 * Kontakt-Zeitstrahl: alle Berührungspunkte mit einer Person bzw. Firma chronologisch – Umschalter
 * Person/Firma, Filter nach Art, Klick springt zum Objekt (Mail, Termin, Aufgabe …).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { AlertTriangle, Building2, History, RefreshCw, User } from 'lucide-react';
import { TIMELINE_TYPE_LABELS, type TimelineItem, type TimelineItemType, type TimelineMode } from '@tellr/shared';
import { EmptyState, IconButton, Skeleton, Spinner, Tabs } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { companyPath } from '@/features/companies/api';
import { cn } from '@/lib/utils';
import { useTimeline, type TimelineSeed } from './api';
import { TimelineRow, TypeIcon, itemDate, useOpenItem } from './items';

interface Group {
  key: string;
  label: string;
  items: TimelineItem[];
}

/** Künftige Einträge (nächster zuerst) als „Demnächst“, danach je Monat, neueste zuerst */
function groupItems(items: TimelineItem[], now: number): Group[] {
  const upcoming = items.filter((i) => itemDate(i.at).getTime() > now).reverse();
  const past = items.filter((i) => itemDate(i.at).getTime() <= now);
  const groups: Group[] = [];
  if (upcoming.length) groups.push({ key: 'upcoming', label: 'Demnächst', items: upcoming });
  for (const i of past) {
    const d = itemDate(i.at);
    const key = format(d, 'yyyy-MM');
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) {
      g = { key, label: format(d, 'MMMM yyyy', { locale: de }), items: [] };
      groups.push(g);
    }
    g.items.push(i);
  }
  return groups;
}

export function TimelineView({
  seed,
  initialMode = 'person',
  compact,
  onNavigate,
  hideModeSwitch,
  className,
}: {
  seed: TimelineSeed;
  initialMode?: TimelineMode;
  /** Nur den Ausgangsmodus zeigen (z. B. Firmenseite: immer die Firma) */
  hideModeSwitch?: boolean;
  /** Schmale Darstellung (Panel der Seitenleiste) */
  compact?: boolean;
  /** Nach dem Sprung zu einem Objekt (z. B. Dialog schließen) */
  onNavigate?: () => void;
  className?: string;
}) {
  const [mode, setMode] = useState<TimelineMode>(initialMode);
  const [filter, setFilter] = useState<TimelineItemType | 'all'>('all');
  const { data, isLoading, isFetching, error, refetch } = useTimeline(seed, mode);
  const companies = useFeature('companies');
  const open = useOpenItem(onNavigate);
  const now = Date.now();

  const subject = data?.subject;
  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = useMemo(() => {
    const m = new Map<TimelineItemType, number>();
    for (const i of items) m.set(i.type, (m.get(i.type) ?? 0) + 1);
    return m;
  }, [items]);
  const shown = filter === 'all' ? items : items.filter((i) => i.type === filter);
  const groups = useMemo(() => groupItems(shown, now), [shown, now]);
  const labels = useMemo(() => new Map((data?.sources ?? []).map((s) => [s.id, s.label])), [data]);
  const failed = (data?.sources ?? []).filter((s) => !s.ok);
  const companyLabel = subject?.company || subject?.domain || 'Firma';

  return (
    <div className={cn('flex min-h-0 flex-col', className)}>
      <div className="flex flex-wrap items-center gap-2">
        {hideModeSwitch ? null : <Tabs
          value={mode}
          onChange={(m) => {
            setMode(m);
            setFilter('all');
          }}
          tabs={[
            {
              value: 'person',
              label: (
                <span className="inline-flex max-w-44 items-center gap-1">
                  <User className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{seed.name?.trim() || (subject?.mode === 'person' && subject.name) || 'Person'}</span>
                </span>
              ),
            },
            ...(subject?.companyAvailable || mode === 'company'
              ? [
                  {
                    value: 'company' as const,
                    label: (
                      <span className="inline-flex max-w-44 items-center gap-1">
                        <Building2 className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{companyLabel}</span>
                      </span>
                    ),
                  },
                ]
              : []),
          ]}
        />}
        <span className="flex-1" />
        {isFetching && !isLoading && <Spinner className="h-3.5 w-3.5" />}
        <IconButton label="Aktualisieren" size="icon-sm" onClick={() => void refetch()} disabled={isFetching}>
          <RefreshCw className="h-3.5 w-3.5" />
        </IconButton>
      </div>

      {mode === 'company' && subject?.domain && !hideModeSwitch && (
        <p className="mt-1.5 text-xs text-muted">
          Alle Kontakte mit Adressen bei <span className="font-medium text-fg">@{subject.domain}</span>
          {subject.company && subject.company !== subject.domain ? ` bzw. bei „${subject.company}“` : ''}
          {companies && (
            <>
              {' · '}
              <Link to={companyPath(subject.domain)} onClick={onNavigate} className="font-medium text-primary hover:underline">
                Firmenseite öffnen
              </Link>
            </>
          )}
        </p>
      )}

      {counts.size > 1 && (
        <div className={cn('mt-2 flex gap-1 overflow-x-auto pb-0.5', compact ? 'flex-nowrap' : 'flex-wrap')}>
          <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>
            Alle <span className="text-muted">{items.length}</span>
          </FilterChip>
          {[...counts.entries()].map(([type, n]) => (
            <FilterChip key={type} active={filter === type} onClick={() => setFilter(filter === type ? 'all' : type)}>
              <TypeIcon type={type} className="h-4 w-4 [&_svg]:h-2.5 [&_svg]:w-2.5" />
              {TIMELINE_TYPE_LABELS[type]} <span className="text-muted">{n}</span>
            </FilterChip>
          ))}
        </div>
      )}

      {failed.length > 0 && (
        <p className="mt-2 flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            {failed.map((s) => `${s.label}: ${s.timedOut ? 'antwortet nicht rechtzeitig' : s.error || 'Fehler'}`).join(' · ')}
          </span>
        </p>
      )}

      <div className="mt-2 min-h-0 flex-1">
        {isLoading ? (
          <div className="space-y-2 p-1">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-9 w-full rounded-lg" />
            ))}
          </div>
        ) : error ? (
          <p className="p-3 text-sm text-danger">{errorMessage(error)}</p>
        ) : !shown.length ? (
          <EmptyState icon={<History />} title="Noch kein Verlauf">
            {mode === 'company' ? 'Zu dieser Firma wurden keine Einträge gefunden.' : 'Zu dieser Person wurden keine Mails, Termine oder anderen Einträge gefunden.'}
          </EmptyState>
        ) : (
          groups.map((g) => (
            <section key={g.key} className="mb-2">
              <h3 className={cn('sticky top-0 z-[1] bg-surface px-2 py-1 text-xs font-semibold', g.key === 'upcoming' ? 'text-primary' : 'text-muted')}>{g.label}</h3>
              <ul>
                {g.items.map((i) => (
                  <TimelineRow key={`${i.source}|${i.id}`} item={i} onOpen={open} compact={compact} sourceLabel={labels.get(i.source)} />
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </div>
  );
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs transition-colors',
        active ? 'border-primary bg-primary-soft text-primary' : 'border-border text-fg/85 hover:bg-hover',
      )}
    >
      {children}
    </button>
  );
}
