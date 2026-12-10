/**
 * Quelle „Zammad“ für den Kontakt-Zeitstrahl und die Anrufkarte (offene Vorgänge): Tickets der Kunden mit der
 * Adresse, der Firmen-Domain bzw. der Rufnummer – mit dem Token des Benutzers. Die Tickets je Kunde kommen wie in
 * der Kundenleiste von Zammad über /ticket_customer (geht auch ohne Elasticsearch).
 */
import type { TimelineItem } from '@tellr/shared';
import type { TimelineQuery, TimelineSource } from '../../core/hooks.js';
import { phoneKey, toIso } from '../../core/timeline.js';
import type { ZammadClient } from './client.js';
import { zammad } from './store.js';
import { customerTickets, loadMeta, type RawUser, searchUsers, stateDe, ticketsFrom } from './tickets.js';

const MAX_CUSTOMERS = 10;

export function timelineSource(): TimelineSource {
  return {
    id: 'zammad',
    label: 'Zammad',
    type: 'case',
    available(userId) {
      try {
        return zammad.ready(userId);
      } catch {
        return false;
      }
    },
    /** Alle eingerichteten Instanzen; bei mehreren mit Instanz im Untertitel und in der ID */
    async fetch(userId, q) {
      const list = zammad.clients(userId);
      const multi = list.length > 1;
      const per = await Promise.allSettled(list.map(({ instance, client }) => fetchOne(`${instance.id}:${userId}`, client, q)));
      const out: Omit<TimelineItem, 'source'>[] = [];
      per.forEach((r, i) => {
        if (r.status !== 'fulfilled') return;
        const inst = list[i]!.instance;
        for (const item of r.value) {
          const link = `${item.link}&instance=${encodeURIComponent(inst.id)}`;
          out.push(multi ? { ...item, id: `${inst.id}:${item.id}`, subtitle: [item.subtitle, inst.name].filter(Boolean).join(' · '), link } : { ...item, link });
        }
      });
      if (!out.length && per.length && per.every((r) => r.status === 'rejected')) throw (per[0] as PromiseRejectedResult).reason;
      return out.sort((a, b) => Number(!!b.open) - Number(!!a.open) || b.at.localeCompare(a.at)).slice(0, q.limit);
    },
  };
}

/** Kunden zur Anfrage: exakte Adresse, Firmen-Domain, Rufnummer (Festnetz oder Mobil) */
async function findCustomers(c: ZammadClient, q: TimelineQuery): Promise<RawUser[]> {
  const found = new Map<number, RawUser>();
  const add = (u: RawUser) => {
    if (found.size < MAX_CUSTOMERS && u.active !== false) found.set(u.id, u);
  };
  const emails = q.emails.map((e) => e.toLowerCase()).slice(0, 5);
  await Promise.all(
    emails.map(async (e) => {
      for (const u of await searchUsers(c, e, 5).catch(() => [])) if (u.email?.toLowerCase() === e) add(u);
    }),
  );
  if (q.mode === 'company' && q.domain) {
    const suffix = `@${q.domain.toLowerCase()}`;
    for (const u of await searchUsers(c, q.domain, 25).catch(() => [])) if (u.email?.toLowerCase().endsWith(suffix)) add(u);
  }
  const keys = new Set(q.phones.map(phoneKey).filter((k): k is string => !!k));
  if (keys.size) {
    // Suche nach der Nummer wie eingegeben und nur mit Ziffern; Treffer über die letzten Ziffern bestätigen
    const variants = new Set(q.phones.slice(0, 3).flatMap((p) => [p.trim(), p.replace(/[^\d+]/g, '')]).filter((v) => v.length >= 5));
    for (const v of variants) {
      for (const u of await searchUsers(c, v, 10).catch(() => [])) {
        if ([u.phone, u.mobile].some((n) => keys.has(phoneKey(n) ?? ''))) add(u);
      }
    }
  }
  return [...found.values()];
}

async function fetchOne(metaKey: string, c: ZammadClient, q: TimelineQuery): Promise<Omit<TimelineItem, 'source'>[]> {
  const customers = await findCustomers(c, q);
  if (!customers.length || q.signal.aborted) return [];
  const meta = await loadMeta(metaKey, c).catch(() => null);
  const out: Omit<TimelineItem, 'source'>[] = [];
  const seen = new Set<number>();
  const from = Date.parse(q.from);
  const to = Date.parse(q.to);
  const results = await Promise.allSettled(customers.map((u) => customerTickets(c, u.id)));
  for (const r of results) {
    if (r.status !== 'fulfilled') continue;
    // Offene immer, geschlossene nur im Zeitraum (neueste zuerst liefert Zammad bereits)
    const tickets = ticketsFrom([...r.value.open, ...r.value.closed.slice(0, q.limit)], r.value.assets, meta, c);
    for (const t of tickets) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      const at = toIso(t.createdAt) ?? toIso(t.updatedAt);
      if (!at) continue;
      const ms = Date.parse(at);
      if (!t.open && (ms < from || ms > to)) continue;
      out.push({
        id: String(t.id),
        type: 'case',
        at,
        title: `#${t.number} ${t.title}`,
        subtitle: [t.customer?.name, t.group, t.owner ? `zuständig: ${t.owner.name}` : null].filter(Boolean).join(' · ') || null,
        open: t.open,
        badge: stateDe(t.state),
        link: `/zammad?id=${t.id}`,
      });
    }
  }
  return out;
}
