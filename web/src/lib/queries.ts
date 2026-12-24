/** Gemeinsame React-Query-Hooks für Daten, die viele Bereiche brauchen. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountInfo, AppInfo, Capability, ProfileInfo, Signature, UserSettings } from '@tellr/shared';
import { DEFAULT_USER_SETTINGS } from '@tellr/shared';
import { api } from './api';
import { setLinkOrigin } from './link-origin';

export const qk = {
  app: ['app'] as const,
  accounts: ['accounts'] as const,
  settings: ['settings'] as const,
  signatures: ['signatures'] as const,
  templates: ['templates'] as const,
};

export function useAppInfo() {
  return useQuery({
    queryKey: qk.app,
    queryFn: async () => {
      const app = await api<AppInfo>('/app');
      setLinkOrigin(app.linkUrl);
      return app;
    },
    staleTime: 60_000,
  });
}

/** Feature-Flag eines Server-Moduls (z. B. "ai", "smime", "push") */
export function useFeature(name: string): boolean {
  const { data } = useAppInfo();
  return !!data?.features?.[name];
}

export function useAccounts() {
  // Gäste haben keine Konten (Server sperrt /api/accounts für sie)
  const guest = !!useAppInfo().data?.user?.isGuest;
  return useQuery({ queryKey: qk.accounts, queryFn: () => api<AccountInfo[]>('/accounts'), staleTime: 30_000, enabled: !guest });
}

/** Aktive Konten mit einer bestimmten Fähigkeit */
export function useAccountsWith(cap: Capability): AccountInfo[] {
  const { data } = useAccounts();
  return (data ?? []).filter((a) => a.enabled && a.capabilities.includes(cap));
}

export function useAccountMap(): Map<string, AccountInfo> {
  const { data } = useAccounts();
  return new Map((data ?? []).map((a) => [a.id, a]));
}

export function useSettings() {
  const q = useQuery({ queryKey: qk.settings, queryFn: () => api<UserSettings>('/settings'), staleTime: 60_000 });
  return { ...q, settings: q.data ?? DEFAULT_USER_SETTINGS };
}

/** Eigenes Profil (gleicher Schlüssel wie die Profilseite, damit Änderungen überall ankommen) */
export function useProfile(enabled = true) {
  return useQuery({ queryKey: ['profile'], queryFn: () => api<ProfileInfo>('/profile'), staleTime: 60_000, enabled });
}

/** Zeitzone der Arbeitszeiten: aus dem Profil, sonst die des Browsers */
export function browserTz(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function useUpdateSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<UserSettings>) => api<UserSettings>('/settings', { method: 'PUT', body: patch }),
    onSuccess: (data) => qc.setQueryData(qk.settings, data),
  });
}

export function useSignatures() {
  return useQuery({ queryKey: qk.signatures, queryFn: () => api<Signature[]>('/signatures'), staleTime: 60_000 });
}
