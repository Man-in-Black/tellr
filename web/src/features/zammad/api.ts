/** API-Zugriffe und Query-Hooks für die Zammad-Anbindung. */
import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query';
import type { ZammadMeta, ZammadStatus, ZammadTicket, ZammadTicketDetail, ZammadTicketList, ZammadUserHit } from '@tellr/shared';
import { api } from '@/lib/api';
import { getInstance, serviceApi, serviceKeys, serviceUrl, useInstanceId, useServiceConfig } from '@/features/service-instances/api';

/** Schlüssel enthalten die gewählte Instanz – ein Wechsel lädt neu */
const inst = () => getInstance('zammad') ?? '';

export const zk = {
  all: ['zammad'] as const,
  config: serviceKeys.config('zammad'),
  status: (instanceId: string) => ['zammad', instanceId, 'status'] as const,
  meta: () => ['zammad', inst(), 'meta'] as const,
  list: (q: { view?: string; q?: string; page: number }) => ['zammad', inst(), 'list', q] as const,
  lists: () => ['zammad', inst(), 'list'] as const,
  ticket: (id: number) => ['zammad', inst(), 'ticket', id] as const,
  customer: (email: string) => ['zammad', inst(), 'customer', email] as const,
};

/** Instanzen und Zugang des Benutzers; `configured`/`baseUrl` beziehen sich auf die gewählte Instanz */
export const useZammadConfig = () => useServiceConfig('zammad');

/** Anfrage bzw. Adresse mit der gewählten Zammad-Instanz */
export const zammadApi = <T,>(path: string, opts?: Parameters<typeof serviceApi>[2]) => serviceApi<T>('zammad', path, opts);
export const zammadUrl = (path: string, query?: Record<string, string | number | undefined>) => serviceUrl('zammad', path, query);

/** Benutzer und Ansichten einer bestimmten Instanz (Einstellungen, Seitenleiste) */
export function useZammadStatus(instanceId: string, enabled: boolean) {
  return useQuery({
    queryKey: zk.status(instanceId),
    queryFn: () => api<ZammadStatus>('/zammad/me/status', { query: { instance: instanceId } }),
    enabled,
    retry: false,
    staleTime: 30_000,
    refetchInterval: 120_000,
  });
}

export function useZammadMeta(enabled = true) {
  useInstanceId('zammad');
  return useQuery({ queryKey: zk.meta(), queryFn: () => zammadApi<ZammadMeta>('/zammad/meta'), enabled, retry: false, staleTime: 5 * 60_000 });
}

export function useZammadList(q: { view?: string; q?: string; page: number; pageSize: number }, enabled: boolean) {
  useInstanceId('zammad');
  return useQuery({
    queryKey: zk.list(q),
    queryFn: () => zammadApi<ZammadTicketList>('/zammad/tickets', { query: q }),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
    refetchInterval: 60_000,
  });
}

export function useZammadTicket(id: number | null) {
  useInstanceId('zammad');
  return useQuery({
    queryKey: zk.ticket(id ?? 0),
    queryFn: () => zammadApi<ZammadTicketDetail>(`/zammad/tickets/${id}`),
    enabled: !!id,
    retry: false,
  });
}

/** Offene Tickets eines Kunden (Dialog „Mail an Ticket hängen“) */
export function useCustomerTickets(email: string | null) {
  useInstanceId('zammad');
  return useQuery({
    queryKey: zk.customer(email ?? ''),
    queryFn: () => zammadApi<ZammadTicket[]>('/zammad/customer-tickets', { query: { email: email! } }),
    enabled: !!email,
    retry: false,
    staleTime: 30_000,
  });
}

export const searchUsers = (q: string, agents: boolean, signal?: AbortSignal) =>
  zammadApi<ZammadUserHit[]>('/zammad/users', { query: { q, agents: agents ? '1' : '0' }, signal });

export const attachmentUrl = (ticketId: number, articleId: number, attId: number) => zammadUrl(`/zammad/tickets/${ticketId}/attachments/${articleId}/${attId}`);

/** Nach Änderungen: Ticket, Listen und Zähler neu laden */
export function refreshZammad(qc: QueryClient, ticketId?: number) {
  if (ticketId) void qc.invalidateQueries({ queryKey: zk.ticket(ticketId) });
  void qc.invalidateQueries({ queryKey: zk.lists() });
  void qc.invalidateQueries({ queryKey: ['zammad'], predicate: (q) => q.queryKey[2] === 'status' });
}
