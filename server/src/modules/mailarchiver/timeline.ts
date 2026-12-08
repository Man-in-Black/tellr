/**
 * Quelle „Archiv“ für den Kontakt-Zeitstrahl: archivierte Mails von/an die Adressen (bzw. die Domain)
 * aus Mail-Archiver, mit dem persönlichen Schlüssel des Benutzers.
 */
import type { ArchiverEmailSummary, ArchiverSearchResult, TimelineItem } from '@tellr/shared';
import type { TimelineQuery, TimelineSource } from '../../core/hooks.js';
import { addressTerms, toIso } from '../../core/timeline.js';
import type { ArchiverClient } from './client.js';
import { archiver } from './store.js';

export function timelineSource(): TimelineSource {
  return {
    id: 'mailarchiver',
    label: 'Mail-Archiv',
    type: 'archive',
    available(userId) {
      try {
        return archiver.ready(userId);
      } catch {
        return false;
      }
    },
    /** Alle eingerichteten Instanzen; bei mehreren mit Instanz im Untertitel, Link und ID */
    async fetch(userId, q) {
      const list = archiver.clients(userId);
      const multi = list.length > 1;
      const per = await Promise.allSettled(list.map(({ client }) => fetchOne(client, q)));
      const out: Omit<TimelineItem, 'source'>[] = [];
      per.forEach((r, i) => {
        if (r.status !== 'fulfilled') return;
        const inst = list[i]!.instance;
        for (const item of r.value) {
          const link = item.link ? `${item.link}&instance=${encodeURIComponent(inst.id)}` : item.link;
          out.push(multi ? { ...item, id: `${inst.id}:${item.id}`, subtitle: [item.subtitle, inst.name].filter(Boolean).join(' · '), link } : { ...item, link });
        }
      });
      if (!out.length && per.length && per.every((r) => r.status === 'rejected')) throw (per[0] as PromiseRejectedResult).reason;
      return out.sort((a, b) => b.at.localeCompare(a.at));
    },
  };
}

async function fetchOne(client: ArchiverClient, q: TimelineQuery): Promise<Omit<TimelineItem, 'source'>[]> {
  const terms = addressTerms(q, 3);
  if (!terms.length) return [];
  const pageSize = Math.min(q.limit, 50);
  const results = await Promise.allSettled(
    terms.map((t) => client.json<ArchiverSearchResult>('emails', { q: t, pageSize, page: 1, sortBy: 'sentDate', sortOrder: 'desc' }).then((r) => ({ t, items: r.items ?? [] }))),
  );
  const ok = results.filter((r): r is PromiseFulfilledResult<{ t: string; items: ArchiverEmailSummary[] }> => r.status === 'fulfilled');
  if (!ok.length && results.length) throw (results[0] as PromiseRejectedResult).reason;
  const seen = new Set<number>();
  const out: Omit<TimelineItem, 'source'>[] = [];
  for (const { t, items } of ok.map((r) => r.value)) {
    for (const m of items) {
      if (seen.has(m.id)) continue;
      // Volltreffer im Text reichen nicht – Absender oder Empfänger muss passen
      const from = (m.from ?? '').toLowerCase();
      const to = (m.to ?? '').toLowerCase();
      if (!from.includes(t) && !to.includes(t)) continue;
      const at = toIso(m.sentDate);
      if (!at) continue;
      seen.add(m.id);
      const incoming = !m.isOutgoing;
      out.push({
        id: String(m.id),
        type: 'archive',
        at,
        title: m.subject?.trim() || '(Kein Betreff)',
        subtitle: [incoming ? `Von ${m.from}` : `An ${m.to}`, m.folderName].filter(Boolean).join(' · '),
        direction: incoming ? 'in' : 'out',
        link: `/archive?${new URLSearchParams({ q: t, id: String(m.id) }).toString()}`,
      });
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}
