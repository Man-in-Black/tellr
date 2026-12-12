/** API-Zugriffe und Query-Hooks für die Checkmk-Anbindung. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { CheckmkCompanyStatus, CheckmkMapping, CheckmkMappingKind, CheckmkMappingOptions, CheckmkProblem, CheckmkProblemList } from '@tellr/shared';
import { api } from '@/lib/api';
import { useServiceConfig } from '@/features/service-instances/api';

export const mk = {
  all: ['checkmk'] as const,
  problems: ['checkmk', 'problems'] as const,
  summary: ['checkmk', 'summary'] as const,
  company: (domain: string) => ['checkmk', 'company', domain] as const,
  options: (instanceId: string) => ['checkmk', 'options', instanceId] as const,
};

/** Instanzen und Zugang des Benutzers */
export const useCheckmkConfig = () => useServiceConfig('checkmk');

export function useProblems(enabled = true) {
  return useQuery({
    queryKey: mk.problems,
    queryFn: ({ signal }) => api<CheckmkProblemList>('/checkmk/problems', { signal }),
    enabled,
    refetchInterval: 60_000,
    staleTime: 20_000,
  });
}

/** Unbehandelte Probleme (Zähler an der Navigation) */
export function useUnhandledCount(): number {
  const { data: cfg } = useCheckmkConfig();
  const { data } = useQuery({
    queryKey: mk.summary,
    queryFn: () => api<{ unhandled: number }>('/checkmk/summary'),
    enabled: !!cfg?.configured,
    refetchInterval: 90_000,
    staleTime: 60_000,
    retry: false,
  });
  return data?.unhandled ?? 0;
}

export function useCompanyMonitoring(domain: string, enabled = true) {
  return useQuery({
    queryKey: mk.company(domain),
    queryFn: ({ signal }) => api<CheckmkCompanyStatus>('/checkmk/company', { query: { domain }, signal }),
    enabled,
    refetchInterval: 60_000,
    staleTime: 20_000,
    retry: false,
  });
}

export function useMappingOptions(instanceId: string | null) {
  return useQuery({
    queryKey: mk.options(instanceId ?? ''),
    queryFn: () => api<CheckmkMappingOptions>('/checkmk/mapping-options', { query: { instance: instanceId! } }),
    enabled: !!instanceId,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useCheckmkActions() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: mk.all });
    // Verlauf und Anrufkarte zeigen Monitoring-Meldungen mit Zustand
    void qc.invalidateQueries({ queryKey: ['timeline'] });
  };
  return {
    async acknowledge(p: CheckmkProblem, comment?: string) {
      await api('/checkmk/acknowledge', { method: 'POST', query: { instance: p.instanceId }, body: { host: p.host, service: p.service, comment: comment || undefined } });
      refresh();
    },
    async downtime(p: CheckmkProblem, minutes: number, comment?: string) {
      await api('/checkmk/downtime', { method: 'POST', query: { instance: p.instanceId }, body: { host: p.host, service: p.service, minutes, comment: comment || undefined } });
      refresh();
    },
    async saveMappings(domain: string, mappings: { instanceId: string; kind: CheckmkMappingKind; value: string }[]) {
      const r = await api<CheckmkMapping[]>('/checkmk/mappings', { method: 'PUT', body: { domain, mappings } });
      refresh();
      return r;
    },
  };
}
