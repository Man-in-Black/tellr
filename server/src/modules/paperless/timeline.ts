/**
 * Quelle „Dokumente“ für den Kontakt-Zeitstrahl: Paperless-Dokumente, deren Korrespondent zur Firma
 * (Firmenname, sonst Domain) bzw. zur Person (voller Name) passt – mit dem Token des Benutzers.
 */
import type { TimelineItem } from '@tellr/shared';
import type { TimelineSource } from '../../core/hooks.js';
import { companyMatches, domainLabel, normalizeName, toIso } from '../../core/timeline.js';
import { adminConfig, credentials } from './store.js';

interface RawCorrespondent {
  id: number;
  name: string;
}

interface RawDocument {
  id: number;
  title: string;
  created?: string | null;
  created_date?: string | null;
  correspondent: number | null;
  original_file_name?: string | null;
}

/** Wonach unter den Korrespondenten gesucht wird */
function needles(q: { mode: string; name: string | null; company: string | null; domain: string | null }): string[] {
  const out: string[] = [];
  if (q.mode === 'company') {
    if (q.company?.trim()) out.push(q.company.trim());
    const label = domainLabel(q.domain);
    if (label) out.push(label);
  } else if (q.name && q.name.trim().length >= 5 && q.name.trim().includes(' ')) out.push(q.name.trim());
  return out.slice(0, 2);
}

export function timelineSource(): TimelineSource {
  return {
    id: 'paperless',
    label: 'Paperless',
    type: 'document',
    available(userId) {
      try {
        return adminConfig.get().enabled && credentials.info(userId).configured;
      } catch {
        return false;
      }
    },
    async fetch(userId, q) {
      const list = needles(q);
      if (!list.length) return [];
      const c = credentials.client(userId);
      // Korrespondenten per Teilstring suchen, dann genauer prüfen (Firmenname bzw. ganzer Personenname)
      const found = new Map<number, string>();
      for (const n of list) {
        // Für die Suche nur das markanteste Wort (Rechtsformen wie „GmbH“ fehlen in Paperless oft)
        const word = normalizeName(n).split(' ').sort((a, b) => b.length - a.length)[0] ?? '';
        if (word.length < 3) continue;
        const r = await c.json<{ results?: RawCorrespondent[] }>('correspondents/', { name__icontains: word, page_size: 25 });
        for (const corr of r.results ?? []) {
          const ok = q.mode === 'company' ? companyMatches(corr.name, n) || normalizeName(corr.name) === normalizeName(n) : normalizeName(corr.name) === normalizeName(n);
          if (ok) found.set(corr.id, corr.name);
        }
      }
      if (!found.size) return [];
      const docs = await c.json<{ results?: RawDocument[] }>('documents/', {
        correspondent__id__in: [...found.keys()].slice(0, 10).join(','),
        ordering: '-created',
        page_size: Math.min(q.limit, 50),
        truncate_content: true,
      });
      const out: Omit<TimelineItem, 'source'>[] = [];
      for (const d of docs.results ?? []) {
        const at = toIso(d.created_date ?? d.created?.slice(0, 10) ?? null);
        if (!at) continue;
        out.push({
          id: String(d.id),
          type: 'document',
          at,
          title: d.title || d.original_file_name || `Dokument ${d.id}`,
          subtitle: d.correspondent !== null ? (found.get(d.correspondent) ?? null) : null,
          link: `/paperless?id=${d.id}`,
        });
      }
      return out;
    },
  };
}
