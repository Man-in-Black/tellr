/**
 * Bausteine für Kacheln der Startseite „Mein Tag“ (Erweiterungspunkt `homeWidgets`):
 * <HomeCard> als Rahmen mit Kopf (Symbol, Titel, Zähler, Link „Alle“) und <HomeRow> für Einträge.
 * Breite (eine oder zwei Spalten) kommt aus der Kachel-Definition über den Kontext.
 */
import { createContext, useContext, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight } from 'lucide-react';
import { Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';

/** Wird von der Startseite je Kachel gesetzt */
export const HomeSlotContext = createContext<{ wide?: boolean }>({});

export function HomeCard({
  title,
  icon,
  count,
  tone = 'primary',
  to,
  toLabel = 'Alle',
  actions,
  loading,
  empty,
  children,
  className,
}: {
  title: ReactNode;
  icon: ReactNode;
  /** Zähler neben dem Titel (0/undefined = keiner) */
  count?: number;
  tone?: 'primary' | 'danger' | 'success' | 'warning';
  /** Ziel des Links „Alle“ rechts oben */
  to?: string;
  toLabel?: string;
  /** Weitere Knöpfe im Kopf */
  actions?: ReactNode;
  loading?: boolean;
  /** Hinweis, wenn nichts anliegt (statt children) */
  empty?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const { wide } = useContext(HomeSlotContext);
  const tones = {
    primary: 'bg-primary-soft text-primary',
    danger: 'bg-danger/10 text-danger',
    success: 'bg-success/10 text-success',
    warning: 'bg-warning/10 text-warning',
  };
  return (
    <section className={cn('flex min-w-0 flex-col rounded-2xl border border-border bg-surface shadow-card', wide && 'sm:col-span-2', className)}>
      <header className="flex items-center gap-2.5 px-4 pb-2 pt-3.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg [&_svg]:h-4 [&_svg]:w-4', tones[tone])}>{icon}</span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {title}
          {!!count && <span className={cn('ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums', tones[tone])}>{count}</span>}
        </h2>
        {actions}
        {to && (
          <Link to={to} className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted hover:bg-hover hover:text-fg">
            {toLabel}
            <ChevronRight className="h-3.5 w-3.5" />
          </Link>
        )}
      </header>
      <div className="min-h-0 flex-1 px-2 pb-2">
        {loading ? (
          <div className="space-y-2 px-2 pb-2">
            <Skeleton className="h-9 w-full rounded-lg" />
            <Skeleton className="h-9 w-4/5 rounded-lg" />
          </div>
        ) : empty ? (
          <p className="px-2 pb-3 pt-1 text-sm text-muted">{empty}</p>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** Ein Eintrag in einer Kachel: optional links ein Symbol/Knopf, rechts ein Zusatz; Klick führt zu `to` bzw. ruft onClick */
export function HomeRow({
  leading,
  title,
  subtitle,
  trailing,
  to,
  onClick,
  muted,
  className,
}: {
  leading?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  trailing?: ReactNode;
  to?: string;
  onClick?: () => void;
  muted?: boolean;
  className?: string;
}) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-sm', muted && 'text-muted line-through')}>{title}</span>
        {subtitle && <span className="block truncate text-xs text-muted">{subtitle}</span>}
      </span>
      {trailing && <span className="shrink-0 text-xs text-muted">{trailing}</span>}
    </>
  );
  const cls = 'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left hover:bg-hover';
  return (
    <div className={cn('flex min-w-0 items-center gap-1', className)}>
      {leading && <span className="flex shrink-0 items-center pl-1">{leading}</span>}
      {to ? (
        <Link to={to} className={cls}>
          {body}
        </Link>
      ) : onClick ? (
        <button type="button" onClick={onClick} className={cls}>
          {body}
        </button>
      ) : (
        <div className={cn(cls, 'hover:bg-transparent')}>{body}</div>
      )}
    </div>
  );
}

/** Weitere Einträge (z. B. „+ 3 weitere“) */
export function HomeMore({ count, to }: { count: number; to?: string }) {
  if (count <= 0) return null;
  const text = `+ ${count} weitere`;
  return to ? (
    <Link to={to} className="block px-3 py-1 text-xs text-muted hover:text-fg">
      {text}
    </Link>
  ) : (
    <div className="px-3 py-1 text-xs text-muted">{text}</div>
  );
}
