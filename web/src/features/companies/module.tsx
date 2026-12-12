/**
 * Firmenseiten: Bereich „Firmen“ (Liste + Seite je Firma) und Treffer in der zentralen Suche. Andere Module ergänzen
 * die Seite über `companyPanels` und `companyActions`; der Verlauf und die offenen Vorgänge kommen aus dem Zeitstrahl.
 */
import { lazy, Suspense } from 'react';
import { Building2 } from 'lucide-react';
import type { CompanySummary } from '@tellr/shared';
import { Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { markTerms, searchTerms } from '@/lib/search-match';
import type { SearchProvider, WebModule } from '@/modules/types';
import { companyPath } from './api';

const PageLazy = lazy(() => import('./CompaniesPage').then((m) => ({ default: m.CompaniesPage })));

function CompaniesRoute() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Skeleton className="h-40 w-full rounded-2xl" />
        </div>
      }
    >
      <PageLazy />
    </Suspense>
  );
}

const companySearch: SearchProvider = {
  id: 'companies',
  label: 'Firmen',
  order: 31,
  async search(q, { signal }) {
    const list = await api<CompanySummary[]>('/companies', { query: { q }, signal });
    const terms = searchTerms(q);
    return list.slice(0, 5).map((c) => ({
      id: c.domain,
      label: c.name,
      highlight: markTerms(c.name, terms),
      hint: c.domain,
      icon: <Building2 />,
      to: companyPath(c.domain),
    }));
  },
};

const mod: WebModule = {
  id: 'companies',
  feature: 'companies',
  nav: [
    {
      path: 'companies',
      label: 'Firmen',
      icon: Building2,
      order: 31,
      description: 'Eine Seite je Firma: Ansprechpartner, gemeinsame Notizen, offene Vorgänge und der ganze Verlauf.',
    },
  ],
  routes: [{ path: 'companies/*', element: <CompaniesRoute /> }],
  search: [companySearch],
};

export default mod;
