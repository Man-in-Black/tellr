/** API der Automationen. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { AutomationActionKind, AutomationRule, AutomationRuleInput, AutomationRun, AutomationTriggerKind } from '@tellr/shared';
import { api } from '@/lib/api';

export const ak = {
  list: ['automations', 'list'] as const,
  caps: ['automations', 'caps'] as const,
  runs: (id: string) => ['automations', 'runs', id] as const,
};

export function useRules() {
  return useQuery({ queryKey: ak.list, queryFn: () => api<AutomationRule[]>('/automations'), staleTime: 15_000, refetchInterval: 60_000 });
}

export function useCapabilities() {
  return useQuery({
    queryKey: ak.caps,
    queryFn: () => api<{ actions: AutomationActionKind[]; triggers: AutomationTriggerKind[] }>('/automations/capabilities'),
    staleTime: 5 * 60_000,
  });
}

export function useRuns(id: string | null) {
  return useQuery({ queryKey: ak.runs(id ?? ''), queryFn: () => api<AutomationRun[]>(`/automations/${id}/runs`), enabled: !!id });
}

export function useRuleActions() {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ['automations'] });
  return {
    async save(input: AutomationRuleInput, id?: string) {
      const r = await api<AutomationRule>(id ? `/automations/${id}` : '/automations', { method: id ? 'PUT' : 'POST', body: input });
      refresh();
      return r;
    },
    async remove(id: string) {
      await api(`/automations/${id}`, { method: 'DELETE' });
      refresh();
    },
    async test(id: string) {
      const r = await api<{ ok: boolean; result: string }>(`/automations/${id}/test`, { method: 'POST' });
      refresh();
      return r;
    },
  };
}
