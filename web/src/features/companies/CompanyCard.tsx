/** Rahmen für Abschnitte der Firmenseite (auch für Erweiterungen anderer Module über `companyPanels`). */
import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';

export function CompanyCard({
  title,
  icon,
  count,
  tone = 'primary',
  actions,
  loading,
  empty,
  children,
  className,
}: {
  title: ReactNode;
  icon: ReactNode;
  count?: number;
  tone?: 'primary' | 'danger' | 'success' | 'warning';
  actions?: ReactNode;
  loading?: boolean;
  /** Hinweis, wenn nichts anliegt (statt children) */
  empty?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const tones = {
    primary: 'bg-primary-soft text-primary',
    danger: 'bg-danger/10 text-danger',
    success: 'bg-success/10 text-success',
    warning: 'bg-warning/10 text-warning',
  };
  return (
    <section className={cn('flex min-w-0 flex-col rounded-2xl border border-border bg-surface shadow-card', className)}>
      <header className="flex items-center gap-2.5 px-4 pb-2 pt-3.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg [&_svg]:h-4 [&_svg]:w-4', tones[tone])}>{icon}</span>
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {title}
          {!!count && <span className={cn('ml-2 rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums', tones[tone])}>{count}</span>}
        </h2>
        {actions}
      </header>
      <div className="min-w-0 px-4 pb-4">
        {loading ? (
          <div className="space-y-2">
            <Skeleton className="h-8 w-full rounded-lg" />
            <Skeleton className="h-8 w-2/3 rounded-lg" />
          </div>
        ) : empty ? (
          <p className="py-1 text-sm text-muted">{empty}</p>
        ) : (
          children
        )}
      </div>
    </section>
  );
}
