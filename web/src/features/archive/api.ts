/** API-Zugriffe und Query-Hooks für das Mail-Archiv (Mail-Archiver). */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  ArchiverAccount,
  ArchiverEmailDetail,
  ArchiverFolder,
  ArchiverSearchQuery,
  ArchiverSearchResult,
  ArchiverStats,
} from '@tellr/shared';
import { api } from '@/lib/api';
import { getInstance, serviceApi, serviceKeys, serviceUrl, useInstanceId, useServiceConfig } from '@/features/service-instances/api';
import { pathId } from '@/features/mail/api';

/** Schlüssel enthalten die gewählte Instanz – ein Wechsel lädt neu */
const inst = () => getInstance('mailarchiver') ?? '';

export const ak = {
  all: ['mailarchiver'] as const,
  config: serviceKeys.config('mailarchiver'),
  status: (instanceId: string) => ['mailarchiver', instanceId, 'status'] as const,
  accounts: () => ['mailarchiver', inst(), 'accounts'] as const,
  folders: (id: number) => ['mailarchiver', inst(), 'folders', id] as const,
  search: (q: ArchiverSearchQuery) => ['mailarchiver', inst(), 'search', q] as const,
  email: (id: number) => ['mailarchiver', inst(), 'email', id] as const,
};

/** Instanzen und Zugang des Benutzers; `configured`/`baseUrl` beziehen sich auf die gewählte Instanz */
export const useArchiverConfig = () => useServiceConfig('mailarchiver');

/** Anfrage bzw. Adresse mit der gewählten Archiv-Instanz */
export const archiverApi = <T,>(path: string, opts?: Parameters<typeof serviceApi>[2]) => serviceApi<T>('mailarchiver', path, opts);
const archiverUrl = (path: string, query?: Record<string, string | number | undefined>) => serviceUrl('mailarchiver', path, query);

/** Statistik einer bestimmten Instanz (Einstellungen) */
export function useArchiverStatus(instanceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ak.status(instanceId),
    queryFn: () => api<ArchiverStats>('/mailarchiver/me/status', { query: { instance: instanceId } }),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function useArchiverAccounts(enabled: boolean) {
  useInstanceId('mailarchiver');
  return useQuery({ queryKey: ak.accounts(), queryFn: () => archiverApi<ArchiverAccount[]>('/mailarchiver/accounts'), enabled, staleTime: 5 * 60_000, retry: false });
}

export function useArchiverFolders(accountId: number | undefined) {
  useInstanceId('mailarchiver');
  return useQuery({
    queryKey: ak.folders(accountId ?? 0),
    queryFn: () => archiverApi<ArchiverFolder[]>(`/mailarchiver/accounts/${pathId(accountId!)}/folders`),
    enabled: !!accountId,
    staleTime: 5 * 60_000,
  });
}

export function useArchiverSearch(q: ArchiverSearchQuery, enabled: boolean) {
  useInstanceId('mailarchiver');
  return useQuery({
    queryKey: ak.search(q),
    queryFn: () => archiverApi<ArchiverSearchResult>('/mailarchiver/emails', { query: q as Record<string, string | number | undefined> }),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export const fetchArchiverEmail = (id: number) => archiverApi<ArchiverEmailDetail>(`/mailarchiver/emails/${pathId(id)}`);

export function useArchiverEmail(id: number | undefined) {
  useInstanceId('mailarchiver');
  return useQuery({
    queryKey: ak.email(id ?? 0),
    queryFn: () => fetchArchiverEmail(id!),
    enabled: !!id,
    staleTime: 5 * 60_000,
  });
}

export const attachmentUrl = (emailId: number, attachmentId: number, inline = false) =>
  archiverUrl(`/mailarchiver/emails/${pathId(emailId)}/attachments/${pathId(attachmentId)}`, inline ? { inline: 1 } : undefined);

export const emlUrl = (emailId: number) => archiverUrl(`/mailarchiver/emails/${pathId(emailId)}/eml`);

export function formatArchiveDate(iso: string, long = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (long) return d.toLocaleString('de-DE', { dateStyle: 'full', timeStyle: 'short' });
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString('de-DE', d.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: '2-digit', month: '2-digit', year: 'numeric' });
}
