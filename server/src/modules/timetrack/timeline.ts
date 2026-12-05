/**
 * Quelle „Zeiten“ für den Kontakt-Zeitstrahl: eigene Zeiteinträge bei Kunden, deren Name zur Firma
 * (Firmenname, sonst Domain) passt; bei Personen Einträge, deren Beschreibung den vollen Namen nennt.
 */
import type { TimelineItem, TtEntry } from '@tellr/shared';
import type { TimelineSource } from '../../core/hooks.js';
import { companyMatches, domainLabel, normalizeName } from '../../core/timeline.js';
import { entries, masterData, ttTenant } from './store.js';

function hours(sec: number): string {
  const m = Math.round(sec / 60);
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
}

const toItem = (e: TtEntry): Omit<TimelineItem, 'source'> => ({
  id: e.id,
  type: 'time',
  at: e.begin,
  end: e.end,
  title: e.description?.trim() || e.activityName || e.projectName,
  subtitle: [e.customerName, e.projectName, e.end ? hours(e.duration) : 'läuft'].filter(Boolean).join(' · '),
  open: !e.end,
  link: `/time?date=${e.begin.slice(0, 10)}`,
});

export function timelineSource(): TimelineSource {
  return {
    id: 'timetrack',
    label: 'Zeiterfassung',
    type: 'time',
    async fetch(userId, q) {
      const limit = Math.min(q.limit, 100);
      const out = new Map<string, TtEntry>();
      // Kunden der Firma: Firmenname der Person bzw. Firma, sonst die Domain („acme“ aus acme.de)
      const names = [q.company, q.mode === 'company' ? domainLabel(q.domain) : null].filter((n): n is string => !!n && n.trim().length >= 3);
      if (names.length) {
        const customers = masterData.all(ttTenant(userId)).customers.filter((c) => names.some((n) => companyMatches(c.name, n) || normalizeName(c.name) === normalizeName(n)));
        for (const c of customers.slice(0, 5)) {
          for (const e of entries.list(userId, { customerId: c.id, from: q.from, to: q.to, limit }).items) out.set(e.id, e);
        }
      }
      const name = q.mode === 'person' ? (q.name ?? '').trim() : '';
      if (name.length >= 5 && name.includes(' ')) {
        for (const e of entries.list(userId, { q: name, from: q.from, to: q.to, limit }).items) out.set(e.id, e);
      }
      return [...out.values()].sort((a, b) => b.begin.localeCompare(a.begin)).slice(0, limit).map(toItem);
    },
  };
}
