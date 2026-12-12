/** API und Hilfen der Firmenseiten. */
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { FREEMAIL_DOMAINS, type CompanyDetail, type CompanyProfile, type CompanyProfileInput, type CompanySummary } from '@tellr/shared';
import { api } from '@/lib/api';

export const ck = {
  all: ['companies'] as const,
  list: (q: string) => ['companies', 'list', q] as const,
  detail: (domain: string) => ['companies', 'detail', domain] as const,
};

export function useCompanies(q: string) {
  return useQuery({
    queryKey: ck.list(q),
    queryFn: ({ signal }) => api<CompanySummary[]>('/companies', { query: { q: q || undefined }, signal }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
}

/** Firmenseite laden; view: Aufruf merken („Zuletzt geöffnet“) */
export function useCompany(domain: string | null, view = false) {
  return useQuery({
    queryKey: ck.detail(domain ?? ''),
    queryFn: ({ signal }) => api<CompanyDetail>(`/companies/${encodeURIComponent(domain!)}`, { query: { view: view ? '1' : undefined }, signal }),
    enabled: !!domain,
    staleTime: 30_000,
    retry: false,
  });
}

export function useCompanyMutations(domain: string) {
  const qc = useQueryClient();
  const refresh = () => void qc.invalidateQueries({ queryKey: ck.all });
  return {
    async saveProfile(input: CompanyProfileInput) {
      const profile = await api<CompanyProfile>(`/companies/${encodeURIComponent(domain)}/profile`, { method: 'PUT', body: input });
      refresh();
      return profile;
    },
    async setFavorite(favorite: boolean) {
      await api(`/companies/${encodeURIComponent(domain)}/favorite`, { method: 'PUT', body: { favorite } });
      refresh();
    },
  };
}

const FREEMAIL = new Set<string>(FREEMAIL_DOMAINS);

/** Domain einer Adresse, wenn sie zu einer Firma gehören kann (kein Freemailer) */
export function companyDomainOf(address: string | null | undefined): string | null {
  const a = address?.trim().toLowerCase() ?? '';
  const at = a.lastIndexOf('@');
  if (at < 0) return null;
  const d = a.slice(at + 1);
  return d.includes('.') && !FREEMAIL.has(d) ? d : null;
}

export const companyPath = (domain: string) => `/companies/${encodeURIComponent(domain)}`;
