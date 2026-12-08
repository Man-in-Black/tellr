/** Zentrale Suche: Dokumente in Paperless-ngx (Volltext inkl. OCR) */
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { FileText } from 'lucide-react';
import type { PaperlessSearchResult } from '@tellr/shared';
import { getInstance } from '@/features/service-instances/api';
import { markTerms, searchTerms } from '@/lib/search-match';
import type { SearchProvider } from '@/modules/types';
import { paperlessApi } from './api';

export const paperlessSearch: SearchProvider = {
  id: 'paperless',
  label: 'Paperless',
  order: 50,
  minLength: 3,
  async search(q, { signal }) {
    const r = await paperlessApi<PaperlessSearchResult>('/paperless/documents', { query: { q, pageSize: 5 }, signal });
    const terms = searchTerms(q);
    // Treffer stammen aus der gewählten Instanz – Links öffnen dieselbe
    const inst = getInstance('paperless');
    const withInst = (to: string) => (inst ? `${to}&instance=${encodeURIComponent(inst)}` : to);
    return {
      title: `Paperless · ${r.count.toLocaleString('de-DE')} ${r.count === 1 ? 'Dokument' : 'Dokumente'}`,
      hits: r.results.map((d) => ({
        id: String(d.id),
        label: d.title || d.originalFileName || `Dokument ${d.id}`,
        highlight: markTerms(d.title, terms),
        hint: d.created ? format(new Date(d.created), 'd. MMM yyyy', { locale: de }) : undefined,
        icon: <FileText />,
        to: withInst(`/paperless?q=${encodeURIComponent(q)}&id=${d.id}`),
      })),
      more: r.count > r.results.length ? { to: `/paperless?q=${encodeURIComponent(q)}` } : undefined,
    };
  },
};
