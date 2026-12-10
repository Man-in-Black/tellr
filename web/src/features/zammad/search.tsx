/** Zentrale Suche: Tickets in Zammad (Nummer, Titel, Kunde, Text) */
import { LifeBuoy } from 'lucide-react';
import type { ZammadTicketList } from '@tellr/shared';
import { getInstance } from '@/features/service-instances/api';
import { markTerms, searchTerms } from '@/lib/search-match';
import type { SearchProvider } from '@/modules/types';
import { zammadApi } from './api';
import { stateLabel } from './components';

export const zammadSearch: SearchProvider = {
  id: 'zammad',
  label: 'Zammad',
  order: 48,
  minLength: 3,
  async search(q, { signal }) {
    const r = await zammadApi<ZammadTicketList>('/zammad/tickets', { query: { q, pageSize: 5 }, signal });
    const terms = searchTerms(q);
    // Treffer stammen aus der gewählten Instanz – Links öffnen dieselbe
    const inst = getInstance('zammad');
    const withInst = (to: string) => (inst ? `${to}&instance=${encodeURIComponent(inst)}` : to);
    return {
      title: `Zammad · ${r.count.toLocaleString('de-DE')} ${r.count === 1 ? 'Ticket' : 'Tickets'}`,
      hits: r.tickets.map((t) => ({
        id: String(t.id),
        label: `#${t.number} ${t.title}`,
        highlight: markTerms(`#${t.number} ${t.title}`, terms),
        hint: [t.customer?.name, stateLabel(t.state)].filter(Boolean).join(' · '),
        icon: <LifeBuoy />,
        to: withInst(`/zammad?q=${encodeURIComponent(q)}&id=${t.id}`),
      })),
      more: r.count > r.tickets.length ? { to: `/zammad?q=${encodeURIComponent(q)}` } : undefined,
    };
  },
};
