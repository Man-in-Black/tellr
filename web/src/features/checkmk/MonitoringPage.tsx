/**
 * Bereich „Monitoring“: aktuelle Probleme aller eingerichteten Checkmk-Sites – unbehandelte zuerst, Filter nach
 * Zustand und Firma, Suche; quittieren, Wartung einplanen, Ticket anlegen. Links aus dem Zeitstrahl kommen als
 * /monitoring?instance=…&host=… und heben den Host hervor.
 */
import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Activity, AlertTriangle, Building2, RefreshCw, Search, Server, X } from 'lucide-react';
import type { CheckmkProblem } from '@tellr/shared';
import { Card, EmptyState, IconButton, Input, Skeleton, Tabs } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { useFeature } from '@/lib/queries';
import { companyPath } from '@/features/companies/api';
import { mk, useCheckmkConfig, useProblems } from './api';
import { ProblemRow } from './components';
import { CheckmkSetup } from './CheckmkSettings';

type Filter = 'unhandled' | 'all' | 'handled';

export function MonitoringPage() {
  const { data: cfg, isLoading } = useCheckmkConfig();
  if (isLoading) {
    return (
      <div className="p-8">
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }
  if (!cfg?.enabled) return <EmptyState icon={<Activity />} title="Checkmk nicht aktiviert">Die Anbindung an Checkmk wurde vom Administrator deaktiviert.</EmptyState>;
  if (!cfg.configured) {
    return (
      <div className="flex h-full items-center justify-center overflow-auto p-6">
        <Card className="w-full max-w-lg animate-scale-in" bodyClassName="p-7">
          <CheckmkSetup />
        </Card>
      </div>
    );
  }
  return <ProblemBoard multi={cfg.ready.length > 1} />;
}

function ProblemBoard({ multi }: { multi: boolean }) {
  const [params, setParams] = useSearchParams();
  const host = params.get('host');
  const domain = params.get('domain');
  const [filter, setFilter] = useState<Filter>(host ? 'all' : 'unhandled');
  const [q, setQ] = useState(host ?? '');
  /** Nur Probleme einer Checkmk-Site (bei mehreren); leer = alle */
  const [site, setSite] = useState(params.get('instance') ?? '');
  const { data, isLoading, error, isFetching } = useProblems();
  const qc = useQueryClient();
  const companies = useFeature('companies');

  const all = useMemo(() => data?.problems ?? [], [data]);
  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return all.filter((p) => {
      const handled = p.acknowledged || p.downtime;
      if (filter === 'unhandled' && handled) return false;
      if (filter === 'handled' && !handled) return false;
      if (domain && !p.domains.includes(domain)) return false;
      if (site && p.instanceId !== site) return false;
      if (!term) return true;
      return [p.host, p.hostAlias, p.service, p.output, ...p.domains].some((x) => x?.toLowerCase().includes(term));
    });
  }, [all, filter, q, domain, site]);

  /** Sites mit Zahl der (je nach Reiter) passenden Probleme – für den Filter */
  const sites = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const p of all) {
      const handled = p.acknowledged || p.downtime;
      const counts = filter === 'all' || (filter === 'handled' ? handled : !handled);
      const e = m.get(p.instanceId) ?? { name: p.instanceName, n: 0 };
      if (counts) e.n++;
      m.set(p.instanceId, e);
    }
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [all, filter]);

  const counts = useMemo(() => {
    const handled = all.filter((p) => p.acknowledged || p.downtime).length;
    return { all: all.length, handled, unhandled: all.length - handled };
  }, [all]);

  /** Nach Firma gruppiert (ohne Zuordnung am Ende) */
  const groups = useMemo(() => {
    const m = new Map<string, CheckmkProblem[]>();
    for (const p of shown) {
      const key = p.domains[0] ?? '';
      m.set(key, [...(m.get(key) ?? []), p]);
    }
    return [...m.entries()].sort(([a], [b]) => (a ? (b ? a.localeCompare(b) : -1) : 1));
  }, [shown]);

  const refresh = async () => {
    await api('/checkmk/problems', { query: { fresh: '1' } }).catch(() => undefined);
    void qc.invalidateQueries({ queryKey: mk.all });
  };

  return (
    <div className="mx-auto flex h-full max-w-6xl flex-col p-4 sm:p-6">
      <header className="flex flex-wrap items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <Activity className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">Monitoring</h1>
          <p className="text-sm text-muted">Aktuelle Probleme aus Checkmk – Hosts nicht erreichbar, Services nicht OK</p>
        </div>
        <IconButton label="Aktualisieren" onClick={() => void refresh()}>
          <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} />
        </IconButton>
      </header>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <Tabs
          value={filter}
          onChange={setFilter}
          tabs={[
            { value: 'unhandled', label: `Unbehandelt ${counts.unhandled}` },
            { value: 'handled', label: `Behandelt ${counts.handled}` },
            { value: 'all', label: `Alle ${counts.all}` },
          ]}
        />
        {domain && (
          <span className="inline-flex items-center gap-1 rounded-full border border-primary bg-primary-soft px-2 py-0.5 text-xs text-primary">
            <Building2 className="h-3 w-3" /> {domain}
            <button type="button" aria-label="Filter entfernen" onClick={() => setParams(new URLSearchParams())}>
              <X className="h-3 w-3" />
            </button>
          </span>
        )}
        {multi && sites.length > 1 && (
          <div className="flex flex-wrap items-center gap-1">
            {[['', { name: 'Alle Sites', n: 0 }] as const, ...sites].map(([id, s]) => (
              <button
                key={id || 'all'}
                type="button"
                onClick={() => setSite(id)}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                  site === id ? 'border-primary bg-primary-soft text-primary' : 'border-border text-fg/85 hover:bg-hover',
                )}
              >
                {id && <Server className="h-3 w-3" />}
                {s.name}
                {id && <span className="tabular-nums text-muted">{s.n}</span>}
              </button>
            ))}
          </div>
        )}
        <div className="relative ml-auto w-full sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input className="h-9 pl-9" placeholder="Host, Service, Firma" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      {data?.errors.map((e) => (
        <p key={e.instanceId} className="mt-3 flex items-start gap-1.5 text-sm text-warning">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {e.instanceName}: {e.error}
        </p>
      ))}

      <div className="mt-4 min-h-0 flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }, (_, i) => (
              <Skeleton key={i} className="h-14 w-full rounded-xl" />
            ))}
          </div>
        ) : error ? (
          <EmptyState icon={<Activity />} title="Checkmk nicht verfügbar">
            {errorMessage(error)}
          </EmptyState>
        ) : !shown.length ? (
          <EmptyState icon={<Activity />} title={filter === 'unhandled' && !q ? 'Alles in Ordnung' : 'Keine Probleme gefunden'}>
            {filter === 'unhandled' && !q ? 'Gerade gibt es keine unbehandelten Probleme.' : 'Passe Filter oder Suche an.'}
          </EmptyState>
        ) : (
          <div className="space-y-4">
            {groups.map(([d, list]) => (
              <section key={d || '-'} className="rounded-2xl border border-border bg-surface p-2 shadow-card">
                <h2 className="flex items-center gap-2 px-2 pb-1 pt-1 text-sm font-semibold">
                  <Building2 className="h-4 w-4 text-muted" />
                  {d ? (
                    companies ? (
                      <Link to={companyPath(d)} className="hover:underline">
                        {d}
                      </Link>
                    ) : (
                      d
                    )
                  ) : (
                    <span className="text-muted">Ohne Firmen-Zuordnung</span>
                  )}
                  <span className="text-xs font-normal text-muted">{list.length}</span>
                </h2>
                <ul className="divide-y divide-border">
                  {list.map((p) => (
                    <ProblemRow key={p.key} problem={p} showCompanies={p.domains.length > 1} showInstance={multi} highlight={!!host && p.host === host} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
