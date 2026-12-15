import { useQuery } from '@tanstack/react-query';
import type { OfficeCapabilities, OfficeOpenResult, OfficeParticipant, OfficeSession, OfficeViewSession, StorageItem } from '@tellr/shared';
import { api } from '@/lib/api';
import { useFeature } from '@/lib/queries';

export const officeKeys = {
  capabilities: ['office', 'capabilities'] as const,
  session: (fileId: string) => ['office', 'session', fileId] as const,
};

const extOf = (name: string) => (/\.([a-z0-9]{1,10})$/i.exec(name)?.[1] ?? '').toLowerCase();

/** Bearbeitbare Dateiendungen laut Collabora – nur abgefragt, wenn der Editor eingerichtet ist */
export function useOfficeCapabilities() {
  const enabled = useFeature('office');
  return useQuery({
    queryKey: officeKeys.capabilities,
    queryFn: () => api<OfficeCapabilities>('/office/capabilities'),
    enabled,
    staleTime: 30 * 60_000,
    retry: false,
  });
}

/** Lässt sich die Datei im Office-Editor öffnen? (Native Google-Dokumente nicht – die bleiben bei Google) */
export function useOfficeEditable(): (item: StorageItem) => boolean {
  const { data } = useOfficeCapabilities();
  const edit = new Set(data?.edit ?? []);
  return (item) => !item.isFolder && !item.contentType?.startsWith('application/vnd.google-apps.') && edit.has(extOf(item.name));
}

/**
 * Lässt sich ein Mail-Anhang im Office-Editor ansehen? Entschlüsselte Anhänge (S/MIME, PGP) nicht – die gibt Tellr
 * bewusst nicht an Collabora weiter.
 */
export function useOfficeViewable(): (a: { id: string; filename: string }) => boolean {
  const { data } = useOfficeCapabilities();
  const edit = new Set(data?.edit ?? []);
  return (a) => !a.id.startsWith('smime:') && !a.id.startsWith('pgp:') && edit.has(extOf(a.filename));
}

export const openMailAttachmentView = (ref: { accountId: string; folderId: string; messageId: string; attachmentId: string }) =>
  api<OfficeViewSession>('/office/view/mail', { method: 'POST', body: ref });

export const openOfficeFile = (accountId: string, itemId: string) =>
  api<OfficeOpenResult>('/office/open', { method: 'POST', body: { accountId, itemId } });

export const fetchOfficeSession = (fileId: string) => api<OfficeSession>(`/office/files/${encodeURIComponent(fileId)}/session`);

export const saveOfficeGrants = (fileId: string, userIds: string[]) =>
  api<{ grants: OfficeParticipant[] }>(`/office/files/${encodeURIComponent(fileId)}/grants`, { method: 'PUT', body: { userIds } });
