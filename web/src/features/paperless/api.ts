/** API-Zugriffe und Query-Hooks für die Paperless-ngx-Anbindung. */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  PaperlessDocument,
  PaperlessMeta,
  PaperlessSearchQuery,
  PaperlessSearchResult,
  PaperlessStats,
  PaperlessTaskStatus,
} from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { getInstance, serviceApi, serviceKeys, serviceUrl, useInstanceId, useServiceConfig } from '@/features/service-instances/api';

/** Schlüssel enthalten die gewählte Instanz – ein Wechsel lädt neu */
const inst = () => getInstance('paperless') ?? '';

export const pk = {
  all: ['paperless'] as const,
  config: serviceKeys.config('paperless'),
  status: (instanceId: string) => ['paperless', instanceId, 'status'] as const,
  meta: () => ['paperless', inst(), 'meta'] as const,
  search: (q: PaperlessSearchQuery) => ['paperless', inst(), 'search', q] as const,
  document: (id: number) => ['paperless', inst(), 'document', id] as const,
};

/** Instanzen und Zugang des Benutzers; `configured`/`baseUrl` beziehen sich auf die gewählte Instanz */
export const usePaperlessConfig = () => useServiceConfig('paperless');

/** Anfrage bzw. Adresse mit der gewählten Paperless-Instanz */
export const paperlessApi = <T,>(path: string, opts?: Parameters<typeof serviceApi>[2]) => serviceApi<T>('paperless', path, opts);
export const paperlessUrl = (path: string, query?: Record<string, string | number | undefined>) => serviceUrl('paperless', path, query);

/** Statistik einer bestimmten Instanz (Einstellungen) */
export function usePaperlessStatus(instanceId: string, enabled: boolean) {
  return useQuery({
    queryKey: pk.status(instanceId),
    queryFn: () => api<PaperlessStats>('/paperless/me/status', { query: { instance: instanceId } }),
    enabled,
    retry: false,
    staleTime: 60_000,
  });
}

export function usePaperlessMeta(enabled: boolean) {
  useInstanceId('paperless');
  return useQuery({ queryKey: pk.meta(), queryFn: () => paperlessApi<PaperlessMeta>('/paperless/meta'), enabled, retry: false, staleTime: 5 * 60_000 });
}

export function usePaperlessSearch(q: PaperlessSearchQuery, enabled: boolean) {
  useInstanceId('paperless');
  return useQuery({
    queryKey: pk.search(q),
    queryFn: () => paperlessApi<PaperlessSearchResult>('/paperless/documents', { query: q as Record<string, string | number | undefined> }),
    enabled,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

export const thumbUrl = (id: number) => paperlessUrl(`/paperless/documents/${id}/thumb`);
export const previewUrl = (id: number) => paperlessUrl(`/paperless/documents/${id}/preview`);
export const documentLink = (baseUrl: string, id: number) => `${baseUrl}/documents/${id}/details`;

/** Dateiname, unter dem das Dokument angehängt wird (Platzhalter bis zur Antwort des Servers) */
export function attachName(doc: PaperlessDocument, original: boolean) {
  if (original && doc.originalFileName) return doc.originalFileName;
  return doc.archivedFileName || doc.originalFileName || `${doc.title}.pdf`;
}

/**
 * Verarbeitung einer Übergabe an Paperless verfolgen (läuft asynchron in Paperless):
 * Fortschritt als Toast, am Ende Erfolg mit „Öffnen“ oder die Fehlermeldung (z. B. Duplikat).
 */
export async function trackPaperlessTask(taskId: string, name: string, baseUrl: string | null) {
  const id = toast.loading(`„${name}“ wird an Paperless übergeben …`);
  // Instanz zum Zeitpunkt der Übergabe (die Auswahl kann sich währenddessen ändern)
  const instance = getInstance('paperless');
  const started = Date.now();
  while (Date.now() - started < 120_000) {
    await new Promise((r) => setTimeout(r, 2000));
    let t: PaperlessTaskStatus;
    try {
      t = await api<PaperlessTaskStatus>(`/paperless/tasks/${encodeURIComponent(taskId)}`, instance ? { query: { instance } } : {});
    } catch (err) {
      toast.error(`Status unbekannt: ${errorMessage(err)}`, { id });
      return;
    }
    if (t.status === 'success') {
      toast.success(`„${name}“ in Paperless abgelegt`, {
        id,
        action:
          baseUrl && t.documentId
            ? { label: 'Öffnen', onClick: () => window.open(documentLink(baseUrl, t.documentId!), '_blank', 'noopener') }
            : undefined,
      });
      return;
    }
    if (t.status === 'failure') {
      toast.error(`Paperless hat „${name}“ nicht übernommen${t.message ? `: ${t.message}` : ''}`, { id, duration: 10_000 });
      return;
    }
  }
  toast.message(`Paperless verarbeitet „${name}“ noch – das Dokument erscheint dort, sobald es fertig ist.`, { id });
}
