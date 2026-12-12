/**
 * Monitoring auf der Firmenseite (Abschnitt mit Hosts, Problemen und Zuordnung) und als kompakter Hinweis
 * („2 offene Probleme“) auf der Anrufkarte.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, AlertTriangle, ExternalLink, Settings2 } from 'lucide-react';
import { CHECKMK_MAPPING_LABELS } from '@tellr/shared';
import { Button } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn, openExternal } from '@/lib/utils';
import type { CompanyExtensionProps } from '@/modules/types';
import { CompanyCard } from '@/features/companies/CompanyCard';
import { useCheckmkConfig, useCompanyMonitoring } from './api';
import { InstanceTag, MappingDialog, ProblemRow, ProblemSummary, StateBadge } from './components';

export function CompanyMonitoringPanel({ domain, name }: CompanyExtensionProps) {
  const { data: cfg } = useCheckmkConfig();
  const configured = !!cfg?.configured;
  const { data, isLoading, error } = useCompanyMonitoring(domain, configured);
  const [mapping, setMapping] = useState(false);
  const [hostsOpen, setHostsOpen] = useState(false);
  if (!configured) return null;

  const problems = data?.problems ?? [];
  const open = problems.filter((p) => !p.acknowledged && !p.downtime);
  const hosts = data?.hosts ?? [];
  const multi = (cfg?.ready.length ?? 0) > 1;

  return (
    <CompanyCard
      title="Monitoring"
      icon={<Activity />}
      count={open.length}
      tone={open.some((p) => p.state !== 'warn') ? 'danger' : open.length ? 'warning' : data?.mapped && hosts.length ? 'success' : 'primary'}
      loading={isLoading}
      actions={
        <Button size="sm" variant="ghost" icon={<Settings2 className="h-3.5 w-3.5" />} onClick={() => setMapping(true)}>
          Zuordnung
        </Button>
      }
    >
      {error ? (
        <p className="text-sm text-danger">{errorMessage(error)}</p>
      ) : !data?.mapped ? (
        <div className="space-y-2 py-1 text-sm text-muted">
          <p>Dieser Firma sind noch keine Hosts aus Checkmk zugeordnet.</p>
          <Button size="sm" variant="outline" onClick={() => setMapping(true)}>
            Hosts zuordnen
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
            <button type="button" onClick={() => setHostsOpen((v) => !v)} className="hover:text-fg hover:underline">
              {hosts.length} {hosts.length === 1 ? 'Host' : 'Hosts'}
            </button>
            <span>
              {data.mappings.map((m) => `${CHECKMK_MAPPING_LABELS[m.kind]} ${m.value}`).join(' · ')}
            </span>
            {problems.length > 0 && (
              <Link to={`/monitoring?domain=${encodeURIComponent(domain)}`} className="ml-auto text-primary hover:underline">
                Im Monitoring zeigen
              </Link>
            )}
          </div>
          {data.errors.map((e) => (
            <p key={e.instanceId} className="flex items-start gap-1.5 text-xs text-warning">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {e.instanceName}: {e.error}
            </p>
          ))}
          {hostsOpen && (
            <ul className="grid gap-1 rounded-lg bg-surface-2 p-2 text-xs sm:grid-cols-2">
              {hosts.map((h) => (
                <li key={`${h.instanceId}|${h.name}`} className="flex min-w-0 items-center gap-1.5">
                  <StateBadge state={h.state} className="w-[58px] justify-center" />
                  <button type="button" onClick={() => openExternal(h.url)} className="inline-flex min-w-0 items-center gap-1 hover:underline" title={h.alias ?? undefined}>
                    <span className="truncate">{h.name}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 text-muted" />
                  </button>
                  {multi && <InstanceTag name={h.instanceName} />}
                </li>
              ))}
            </ul>
          )}
          {problems.length ? (
            <ul className="-mx-2 divide-y divide-border">
              {problems.map((p) => (
                <ProblemRow key={p.key} problem={p} showCompanies={false} showInstance={multi} />
              ))}
            </ul>
          ) : (
            hosts.length > 0 && <p className={cn('text-sm text-success')}>Alle Hosts und Services sind in Ordnung.</p>
          )}
        </div>
      )}
      <MappingDialog open={mapping} onClose={() => setMapping(false)} domain={domain} name={name} current={data?.mappings ?? []} />
    </CompanyCard>
  );
}

/** Kompakter Hinweis (nur Anrufkarte): „2 offene Probleme“ mit Link ins Monitoring */
export function CompanyMonitoringHint({ domain, compact }: CompanyExtensionProps) {
  const { data: cfg } = useCheckmkConfig();
  const { data } = useCompanyMonitoring(domain, !!cfg?.configured && !!compact);
  if (!compact || !data?.problems.length) return null;
  return (
    <Link to={`/monitoring?domain=${encodeURIComponent(domain)}`} className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-muted hover:bg-hover hover:text-fg" title="Monitoring der Firma">
      <Activity className="h-3.5 w-3.5" />
      <ProblemSummary problems={data.problems} />
    </Link>
  );
}
