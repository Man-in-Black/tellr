/**
 * Quelle „Archiv“ für den Kontakt-Zeitstrahl: archivierte Mails von/an die Adressen (bzw. die Domain)
 * aus Mail-Archiver, mit dem persönlichen Schlüssel des Benutzers.
 */
import type { ArchiverEmailSummary, ArchiverSearchResult, TimelineItem } from '@tellr/shared';
import type { TimelineSource } from '../../core/hooks.js';
import { addressTerms, toIso } from '../../core/timeline.js';
import { adminConfig, credentials } from './store.js';

export function timelineSource(): TimelineSource {
  return {
    id: 'mailarchiver',
    label: 'Mail-Archiv',
    type: 'archive',
    available(userId) {
      try {
        return adminConfig.get().enabled && credentials.info(userId).configured;
      } catch {
        return false;
      }
    },
    async fetch(userId, q) {
      const terms = addressTerms(q, 3);
      if (!terms.length) return [];
      const client = credentials.client(userId);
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
    },
  };
}
