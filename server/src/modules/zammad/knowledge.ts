/**
 * Zammad als Wissensquelle für den KI-Chat und Antwortvorschläge: Ticketsuche (mit Verlauf der besten Treffer) und
 * – falls eingerichtet – die Wissensdatenbank (Knowledge Base) von Zammad. Es gelten die Rechte des persönlichen Tokens.
 */
import type { KnowledgeHit, KnowledgeSource } from '../../core/hooks.js';
import { clip, formatDay, searchTerms } from '../../core/knowledge.js';
import { htmlToText } from '../../core/mime.js';
import type { ZammadClient } from './client.js';
import { zammad } from './store.js';
import { loadMeta, priorityDe, type RawArticle, searchTickets, stateDe, ticketsFrom } from './tickets.js';

/** Verlauf nur für die besten Treffer laden */
const WITH_ARTICLES = 3;

interface KbDetail {
  id?: number;
  type?: string;
  title?: string;
  subtitle?: string;
  body?: string;
  url?: string;
}

export const zammadKnowledgeSource: KnowledgeSource = {
  id: 'zammad',
  name: 'Zammad',
  icon: 'life-buoy',
  description: 'Helpdesk Zammad: Tickets (Titel, Kunde, Status, Verlauf) und Wissensdatenbank',
  order: 55,
  available(userId) {
    try {
      return zammad.ready(userId);
    } catch {
      return false;
    }
  },
  async search(userId, query, opts) {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const list = zammad.clients(userId);
    const per = await Promise.allSettled(list.map(({ instance, client }) => searchOne(`${instance.id}:${userId}`, instance.id, client, terms, opts.limit, opts.timeZone)));
    const out: KnowledgeHit[] = [];
    for (const r of per) if (r.status === 'fulfilled') out.push(...r.value);
    if (!out.length && per.length && per.every((r) => r.status === 'rejected')) throw (per[0] as PromiseRejectedResult).reason;
    return out.slice(0, opts.limit);
  },
};

async function searchOne(metaKey: string, instanceId: string, c: ZammadClient, terms: string[], limit: number, timeZone: string): Promise<KnowledgeHit[]> {
  const [tickets, kb] = await Promise.all([ticketHits(metaKey, instanceId, c, terms, limit, timeZone), kbHits(c, terms, Math.min(limit, 5)).catch(() => [])]);
  // Abwechselnd, damit beide Arten vorkommen
  const out: KnowledgeHit[] = [];
  for (let i = 0; i < Math.max(tickets.length, kb.length); i++) {
    if (kb[i]) out.push(kb[i]!);
    if (tickets[i]) out.push(tickets[i]!);
  }
  return out;
}

async function ticketHits(metaKey: string, instanceId: string, c: ZammadClient, terms: string[], limit: number, timeZone: string): Promise<KnowledgeHit[]> {
  // Alle Stichwörter; ohne Treffer das längste allein (die Datenbanksuche ohne Elasticsearch sucht den ganzen Text am Stück)
  let r = await searchTickets(c, terms.join(' '), 1, limit);
  if (!r.ids.length && terms.length > 1) r = await searchTickets(c, [...terms].sort((a, b) => b.length - a.length)[0]!, 1, limit);
  if (!r.ids.length) return [];
  const meta = await loadMeta(metaKey, c).catch(() => null);
  const tickets = ticketsFrom(r.ids, r.assets, meta, c).slice(0, limit);
  const histories = await Promise.all(
    tickets.map((t, i) =>
      i < WITH_ARTICLES ? c.json<RawArticle[]>(`ticket_articles/by_ticket/${t.id}`, { expand: true }, 10_000).catch(() => [] as RawArticle[]) : Promise.resolve([] as RawArticle[]),
    ),
  );
  return tickets.map((t, i) => {
    const history = (Array.isArray(histories[i]) ? histories[i] : [])
      .slice(-4)
      .map((a) => {
        const body = (a.content_type ?? '').includes('html') ? htmlToText(a.body ?? '') : (a.body ?? '');
        const who = a.origin_by || a.created_by || a.from || a.sender || '';
        return `${a.created_at ? formatDay(a.created_at, timeZone) : ''} ${who}${a.internal ? ' (intern)' : ''}: ${clip(body, 600)}`.trim();
      })
      .join('\n\n');
    return {
      title: `Ticket #${t.number} ${t.title}`,
      url: `/zammad?id=${t.id}&instance=${encodeURIComponent(instanceId)}`,
      date: t.updatedAt ?? t.createdAt ?? undefined,
      open: t.open,
      location: [t.customer?.name, t.organization, stateDe(t.state), t.group].filter(Boolean).join(' · '),
      text: [
        t.createdAt ? `Angelegt: ${formatDay(t.createdAt, timeZone)}` : '',
        t.owner ? `Zuständig: ${t.owner.name}` : 'Nicht zugewiesen',
        t.priority ? `Priorität: ${priorityDe(t.priority)}` : '',
        history,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  });
}

/** Wissensdatenbank (nur wenn in Zammad eingerichtet; sonst Fehler → keine Treffer) */
async function kbHits(c: ZammadClient, terms: string[], limit: number): Promise<KnowledgeHit[]> {
  const r = await c.send<{ details?: KbDetail[] }>('POST', 'knowledge_bases/search', { query: terms.join(' '), limit, flavor: 'agent' }, 10_000);
  return (r.details ?? [])
    .filter((d) => d.title && (!d.type || /Answer/i.test(d.type)))
    .slice(0, limit)
    .map((d) => ({
      title: htmlToText(d.title ?? '').trim(),
      url: d.url ? (/^https?:\/\//i.test(d.url) ? d.url : `${c.baseUrl}${d.url.startsWith('/') ? '' : '/'}${d.url}`) : c.baseUrl,
      location: ['Wissensdatenbank', d.subtitle ? htmlToText(d.subtitle).trim() : ''].filter(Boolean).join(' · '),
      text: clip(htmlToText(d.body ?? ''), 1500),
    }));
}
