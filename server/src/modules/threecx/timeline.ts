/**
 * Quelle „Anrufe“ für den Kontakt-Zeitstrahl: Einträge der eigenen 3CX-Anrufliste (Konfigurations-API),
 * deren Gegenstelle zu einer der Nummern passt – bei Personen ohne Nummer notfalls über den Namen.
 */
import type { ThreeCxCallLog, TimelineItem } from '@tellr/shared';
import type { TimelineSource } from '../../core/hooks.js';
import { normalizeName, phoneKey } from '../../core/timeline.js';
import { callLog } from './directory.js';
import { adminConfig, extensions } from './store.js';

/** So weit reicht die Anrufliste zurück (Tage) */
const DAYS = 90;
const LOG_TTL = 2 * 60_000;

const logs = new Map<string, { at: number; ext: string; data: Promise<ThreeCxCallLog> }>();

function cachedLog(userId: string, ext: string): Promise<ThreeCxCallLog> {
  const now = Date.now();
  for (const [k, v] of logs) if (now - v.at > LOG_TTL) logs.delete(k);
  const hit = logs.get(userId);
  if (hit && hit.ext === ext) return hit.data;
  const data = callLog(adminConfig.client(), ext, DAYS);
  logs.set(userId, { at: now, ext, data });
  data.catch(() => {
    if (logs.get(userId)?.data === data) logs.delete(userId);
  });
  return data;
}

const LABEL = { in: 'Eingehender Anruf', out: 'Ausgehender Anruf', missed: 'Verpasster Anruf', internal: 'Interner Anruf' } as const;

function talk(sec: number): string {
  if (sec <= 0) return '';
  if (sec < 60) return `${sec} s`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
}

export function timelineSource(): TimelineSource {
  return {
    id: 'calls',
    label: 'Anrufe',
    type: 'call',
    available(userId) {
      try {
        return adminConfig.ready() && !!extensions.get(userId);
      } catch {
        return false;
      }
    },
    async fetch(userId, q) {
      const row = extensions.get(userId);
      if (!row) return [];
      const keys = new Set(q.phones.map(phoneKey).filter((k): k is string => !!k));
      // Ohne Nummer nur bei eindeutigem Personennamen (Vor- und Nachname)
      const name = q.mode === 'person' && !keys.size ? normalizeName(q.name) : '';
      if (!keys.size && !name.includes(' ')) return [];
      const log = await cachedLog(userId, row.extension);
      const out: Omit<TimelineItem, 'source'>[] = [];
      for (const e of log.entries) {
        const byNumber = keys.size > 0 && keys.has(phoneKey(e.number) ?? '');
        const byName = !!name && normalizeName(e.name) === name;
        if (!byNumber && !byName) continue;
        out.push({
          id: e.id,
          type: 'call',
          at: e.start,
          title: LABEL[e.direction],
          subtitle: [e.name ?? e.number, e.name ? e.number : null, e.answered ? talk(e.talkSeconds) : 'nicht angenommen'].filter(Boolean).join(' · '),
          direction: e.direction === 'missed' ? 'missed' : e.direction === 'out' ? 'out' : 'in',
          link: `/phone?tab=log`,
        });
      }
      return out.slice(0, q.limit);
    },
  };
}
