/** API der sicheren Links. */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { SecretLinkInfo } from '@tellr/shared';
import { api } from '@/lib/api';
import { encryptSecret } from './crypto';

export const sk = { list: ['secrets', 'list'] as const };

export function useSecretLinks() {
  return useQuery({ queryKey: sk.list, queryFn: () => api<SecretLinkInfo[]>('/secrets'), staleTime: 15_000 });
}

export interface SecretLinkOptions {
  text: string;
  label: string;
  passphrase: string | null;
  expiresInHours: number;
  maxViews: number;
}

/** Verschlüsseln, anlegen und den vollständigen Link (mit Schlüssel im Fragment) liefern */
export function useCreateSecretLink() {
  const qc = useQueryClient();
  return async (o: SecretLinkOptions): Promise<{ info: SecretLinkInfo; link: string }> => {
    const e = await encryptSecret(o.text, o.passphrase);
    const info = await api<SecretLinkInfo>('/secrets', {
      method: 'POST',
      body: { ciphertext: e.ciphertext, iv: e.iv, salt: e.salt, label: o.label, expiresInHours: o.expiresInHours, maxViews: o.maxViews },
    });
    void qc.invalidateQueries({ queryKey: sk.list });
    return { info, link: `${info.url}#${e.key}` };
  };
}

export const EXPIRY_OPTIONS = [
  { hours: 1, label: '1 Stunde' },
  { hours: 24, label: '1 Tag' },
  { hours: 72, label: '3 Tage' },
  { hours: 168, label: '7 Tage' },
  { hours: 720, label: '30 Tage' },
];

export const VIEW_OPTIONS = [1, 2, 3, 5, 10];
