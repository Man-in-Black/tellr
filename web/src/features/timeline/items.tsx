/** Darstellung einzelner Zeitstrahl-Einträge (Symbol, Datum, Ziel öffnen). */
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, isThisYear, isToday } from 'date-fns';
import { de } from 'date-fns/locale';
import {
  Activity,
  Archive,
  ArrowDownLeft,
  ArrowUpRight,
  Briefcase,
  CalendarDays,
  CircleDot,
  Clock,
  FileText,
  ListTodo,
  Mail,
  Mic,
  MonitorSmartphone,
  Phone,
  PhoneMissed,
  StickyNote,
} from 'lucide-react';
import type { TimelineItem, TimelineItemType } from '@tellr/shared';
import { Badge } from '@/components/ui';
import { cn, openExternal } from '@/lib/utils';

export const TYPE_ICON: Record<TimelineItemType, ReactNode> = {
  mail: <Mail />,
  event: <CalendarDays />,
  call: <Phone />,
  task: <ListTodo />,
  note: <StickyNote />,
  archive: <Archive />,
  document: <FileText />,
  time: <Clock />,
  case: <Briefcase />,
  recording: <Mic />,
  alert: <Activity />,
  remote: <MonitorSmartphone />,
  other: <CircleDot />,
};

/** Farbton je Art (Hintergrund + Schrift des Symbols) */
const TYPE_TONE: Record<TimelineItemType, string> = {
  mail: 'bg-sky-500/12 text-sky-600 dark:text-sky-400',
  event: 'bg-violet-500/12 text-violet-600 dark:text-violet-400',
  call: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
  task: 'bg-amber-500/12 text-amber-600 dark:text-amber-400',
  note: 'bg-yellow-500/15 text-yellow-700 dark:text-yellow-400',
  archive: 'bg-slate-500/12 text-slate-600 dark:text-slate-300',
  document: 'bg-teal-500/12 text-teal-600 dark:text-teal-400',
  time: 'bg-indigo-500/12 text-indigo-600 dark:text-indigo-400',
  case: 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
  recording: 'bg-fuchsia-500/12 text-fuchsia-600 dark:text-fuchsia-400',
  alert: 'bg-red-500/12 text-red-600 dark:text-red-400',
  remote: 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400',
  other: 'bg-surface-2 text-muted',
};

/** Zeitpunkt als Date (ganztägige Daten lokal um Mitternacht) */
export function itemDate(at: string): Date {
  return new Date(at.length === 10 ? `${at}T00:00:00` : at);
}

export function formatItemDate(at: string, withTime = true): string {
  const d = itemDate(at);
  if (Number.isNaN(d.getTime())) return '';
  const allDay = at.length === 10;
  if (isToday(d)) return allDay ? 'heute' : `heute ${format(d, 'HH:mm')}`;
  const day = format(d, isThisYear(d) ? 'd. MMM' : 'd. MMM yyyy', { locale: de });
  return withTime && !allDay ? `${day}, ${format(d, 'HH:mm')}` : day;
}

/** Ziel eines Eintrags öffnen: Pfad in Tellr per Router, sonst neuer Tab */
export function useOpenItem(onNavigate?: () => void) {
  const navigate = useNavigate();
  return (item: Pick<TimelineItem, 'link'>) => {
    const link = item.link;
    if (!link) return;
    if (link.startsWith('/') && !link.startsWith('//')) {
      navigate(link);
      onNavigate?.();
    } else openExternal(link);
  };
}

export function TypeIcon({ type, direction, className }: { type: TimelineItemType; direction?: TimelineItem['direction']; className?: string }) {
  const icon = type === 'call' && direction === 'missed' ? <PhoneMissed /> : TYPE_ICON[type];
  return (
    <span className={cn('relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full [&_svg]:h-3.5 [&_svg]:w-3.5', TYPE_TONE[type], className)}>
      {icon}
      {(type === 'mail' || type === 'archive' || type === 'call') && (direction === 'in' || direction === 'out') && (
        <span className="absolute -bottom-0.5 -right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-full bg-surface text-muted ring-1 ring-border [&_svg]:h-2.5! [&_svg]:w-2.5!">
          {direction === 'in' ? <ArrowDownLeft /> : <ArrowUpRight />}
        </span>
      )}
    </span>
  );
}

/** Eine Zeile im Verlauf */
export function TimelineRow({ item, onOpen, compact, sourceLabel }: { item: TimelineItem; onOpen: (i: TimelineItem) => void; compact?: boolean; sourceLabel?: string }) {
  const clickable = !!item.link;
  return (
    <li>
      <button
        type="button"
        disabled={!clickable}
        onClick={() => onOpen(item)}
        title={sourceLabel}
        className={cn(
          'group flex w-full items-start gap-2.5 rounded-lg px-2 text-left transition-colors',
          compact ? 'py-1' : 'py-1.5',
          clickable ? 'hover:bg-hover' : 'cursor-default',
        )}
      >
        <TypeIcon type={item.type} direction={item.direction} className={compact ? 'h-6 w-6' : undefined} />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-sm', item.open ? 'font-medium' : 'text-fg/90')}>{item.title}</span>
            <span className="shrink-0 text-xs tabular-nums text-muted">{formatItemDate(item.at, !compact)}</span>
          </span>
          {(item.subtitle || item.badge) && (
            <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted">
              {item.badge && (
                <Badge tone={item.open ? 'warning' : 'neutral'} className="shrink-0 px-1.5 py-0 text-[10px]">
                  {item.badge}
                </Badge>
              )}
              {item.subtitle && <span className="truncate">{item.subtitle}</span>}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
