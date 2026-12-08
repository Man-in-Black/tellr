/**
 * Quelle „Anrufe“ für den Kontakt-Zeitstrahl: Einträge der eigenen 3CX-Anruflisten (Konfigurations-API, alle Anlagen
 * mit eigener Nebenstelle), deren Gegenstelle zu einer der Nummern passt – bei Personen ohne Nummer notfalls über den Namen.
 */
import type { ThreeCxCallLog, TimelineItem } from '@tellr/shared';
import type { TimelineSource } from '../../core/hooks.js';
import { normalizeName, phoneKey } from '../../core/timeline.js';
import { callLog } from './directory.js';
import { pbx, userLines, type UserLine } from './store.js';

/** So weit reicht die Anrufliste zurück (Tage) */
const DAYS = 90;
const LOG_TTL = 2 * 60_000;

const logs = new Map<string, { at: number; ext: string; data: Promise<ThreeCxCallLog> }>();

function cachedLog(userId: string, l: UserLine): Promise<ThreeCxCallLog> {
  const now = Date.now();
  for (const [k, v] of logs) if (now - v.at > LOG_TTL) logs.delete(k);
  const key = `${userId}|${l.inst.id}`;
  const hit = logs.get(key);
  if (hit && hit.ext === l.line.extension) return hit.data;
  const data = callLog(pbx.client(l.inst), l.line.extension, DAYS);
  logs.set(key, { at: now, ext: l.line.extension, data });
  data.catch(() => {
    if (logs.get(key)?.data === data) logs.delete(key);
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
        return userLines(userId).length > 0;
      } catch {
        return false;
      }
    },
    async fetch(userId, q) {
      const own = userLines(userId);
      if (!own.length) return [];
      const keys = new Set(q.phones.map(phoneKey).filter((k): k is string => !!k));
      // Ohne Nummer nur bei eindeutigem Personennamen (Vor- und Nachname)
      const name = q.mode === 'person' && !keys.size ? normalizeName(q.name) : '';
      if (!keys.size && !name.includes(' ')) return [];
      const multi = own.length > 1;
      const results = await Promise.allSettled(
        own.map(async (l) => {
          const log = await cachedLog(userId, l);
          const out: (Omit<TimelineItem, 'source'> & { at: string })[] = [];
          for (const e of log.entries) {
            const byNumber = keys.size > 0 && keys.has(phoneKey(e.number) ?? '');
            const byName = !!name && normalizeName(e.name) === name;
            if (!byNumber && !byName) continue;
            out.push({
              id: multi ? `${l.inst.id}:${e.id}` : e.id,
              type: 'call',
              at: e.start,
              title: LABEL[e.direction],
              subtitle: [e.name ?? e.number, e.name ? e.number : null, e.answered ? talk(e.talkSeconds) : 'nicht angenommen', multi ? l.inst.name : null]
                .filter(Boolean)
                .join(' · '),
              direction: e.direction === 'missed' ? 'missed' : e.direction === 'out' ? 'out' : 'in',
              link: `/phone?tab=log&instance=${encodeURIComponent(l.inst.id)}`,
            });
          }
          return out;
        }),
      );
      const ok = results.filter((r) => r.status === 'fulfilled').map((r) => (r as PromiseFulfilledResult<(Omit<TimelineItem, 'source'> & { at: string })[]>).value);
      // Alle Anlagen fehlgeschlagen → Fehler wie bisher melden
      if (!ok.length) throw (results[0] as PromiseRejectedResult).reason;
      return ok
        .flat()
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, q.limit);
    },
  };
}
