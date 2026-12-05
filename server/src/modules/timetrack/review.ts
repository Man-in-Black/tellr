/**
 * Beitrag der Zeiterfassung zum KI-Wochenrückblick: eigene Zeiteinträge im Zeitraum, je Kunde/Projekt
 * zusammengefasst (Stunden, Tätigkeiten, Beschreibungen).
 */
import type { ReviewSource } from '../../core/hooks.js';
import { clip } from '../../core/knowledge.js';
import { entries } from './store.js';

const hours = (sec: number) => `${(Math.round(sec / 360) / 10).toLocaleString('de-DE')} h`;

export const timetrackReviewSource: ReviewSource = {
  id: 'timetrack',
  name: 'Zeiteinträge',
  icon: 'timer',
  order: 40,
  available: () => true,
  async collect(userId, range, opts) {
    const list = entries.range(userId, range.start, range.end);
    if (!list.length) return { hits: [], summary: 'Keine Zeiteinträge in diesem Zeitraum' };
    const groups = new Map<string, { customer: string; project: string; seconds: number; billable: number; activities: Set<string>; notes: string[] }>();
    let total = 0;
    let billable = 0;
    for (const e of list) {
      total += e.duration;
      if (e.billable) billable += e.duration;
      const key = `${e.customerId}|${e.projectId}`;
      const g = groups.get(key) ?? { customer: e.customerName, project: e.projectName, seconds: 0, billable: 0, activities: new Set<string>(), notes: [] };
      g.seconds += e.duration;
      if (e.billable) g.billable += e.duration;
      if (e.activityName) g.activities.add(e.activityName);
      const note = e.description?.trim();
      if (note && g.notes.length < 6 && !g.notes.includes(note)) g.notes.push(clip(note.replace(/\s+/g, ' '), 160));
      groups.set(key, g);
    }
    const sorted = [...groups.values()].sort((a, b) => b.seconds - a.seconds);
    return {
      hits: sorted.slice(0, opts.limit).map((g) => ({
        title: `${g.customer} › ${g.project}: ${hours(g.seconds)}`,
        url: '/time',
        location: [g.activities.size ? [...g.activities].slice(0, 4).join(', ') : '', g.billable < g.seconds ? `${hours(g.billable)} abrechenbar` : ''].filter(Boolean).join(' · ') || undefined,
        text: g.notes.join('; '),
      })),
      total: sorted.length,
      summary: `${list.length} Zeiteinträge, zusammen ${hours(total)}, davon ${hours(billable)} abrechenbar, auf ${sorted.length} Projekten`,
    };
  },
};
