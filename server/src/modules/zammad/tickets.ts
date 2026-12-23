/**
 * Zammad-Rohdaten → Tellr-Typen: Tickets aus `assets`, Stammdaten (Status, Prioritäten, Gruppen) mit kurzem
 * Zwischenspeicher je Instanz und Benutzer, Ansichten, Suche und Tickets eines Kunden.
 */
import type { ZammadArticle, ZammadMe, ZammadMeta, ZammadNamed, ZammadOverview, ZammadState, ZammadTicket, ZammadUserRef } from '@tellr/shared';
import type { ZammadClient } from './client.js';

/* ───────────────────────────── Rohdaten ───────────────────────────── */

export interface RawTicket {
  id: number;
  number: string;
  title: string;
  group_id?: number | null;
  state_id?: number | null;
  priority_id?: number | null;
  owner_id?: number | null;
  customer_id?: number | null;
  organization_id?: number | null;
  created_at?: string | null;
  updated_at?: string | null;
  pending_time?: string | null;
  article_count?: number | null;
}

export interface RawUser {
  id: number;
  firstname?: string | null;
  lastname?: string | null;
  email?: string | null;
  login?: string | null;
  phone?: string | null;
  mobile?: string | null;
  organization_id?: number | null;
  group_ids?: Record<string, string[]> | null;
  active?: boolean;
}

interface RawNamed {
  id: number;
  name: string;
  active?: boolean;
  state_type?: string | null;
  state_type_id?: number | null;
}

export interface Assets {
  Ticket?: Record<string, RawTicket>;
  User?: Record<string, RawUser>;
  Organization?: Record<string, { id: number; name: string }>;
  TicketState?: Record<string, RawNamed>;
  TicketPriority?: Record<string, RawNamed>;
  Group?: Record<string, RawNamed>;
}

export interface RawArticle {
  id: number;
  ticket_id: number;
  from?: string | null;
  to?: string | null;
  cc?: string | null;
  subject?: string | null;
  body?: string | null;
  content_type?: string | null;
  internal?: boolean;
  sender?: string | null;
  type?: string | null;
  created_at?: string | null;
  created_by?: string | null;
  origin_by?: string | null;
  attachments?: { id: number; filename: string; size?: string | number | null; preferences?: Record<string, unknown> | null }[];
}

/** Zammads Systembenutzer „-“ = nicht zugewiesen */
export const NOBODY = 1;
const CLOSED_TYPES = new Set(['closed', 'merged', 'removed']);

/** Standardnamen von Status und Prioritäten auf Deutsch (Verlauf, KI); eigene Namen bleiben */
const STATE_DE: Record<string, string> = {
  new: 'neu',
  open: 'offen',
  closed: 'geschlossen',
  merged: 'zusammengefasst',
  removed: 'entfernt',
  'pending reminder': 'warten auf Erinnerung',
  'pending close': 'warten auf Schließen',
};
const PRIORITY_DE: Record<string, string> = { '1 low': 'niedrig', '2 normal': 'normal', '3 high': 'hoch' };
export const stateDe = (s: string | null | undefined) => (s ? (STATE_DE[s.toLowerCase()] ?? s) : null);
export const priorityDe = (p: string | null | undefined) => (p ? (PRIORITY_DE[p.toLowerCase()] ?? p) : null);

/* ───────────────────────────── Stammdaten ───────────────────────────── */

const META_TTL = 5 * 60_000;
/** Höchstzahl Status, Prioritäten bzw. Gruppen (Fremddaten, werden je Ticket durchsucht) */
const MAX_META = 1_000;
const metaCache = new Map<string, { at: number; meta: Promise<ZammadMeta> }>();

/** Stammdaten je Instanz und Benutzer (5 min) */
export function loadMeta(key: string, c: ZammadClient): Promise<ZammadMeta> {
  const hit = metaCache.get(key);
  if (hit && Date.now() - hit.at < META_TTL) return hit.meta;
  const meta = fetchMeta(c);
  metaCache.set(key, { at: Date.now(), meta });
  meta.catch(() => metaCache.delete(key));
  if (metaCache.size > 500) metaCache.delete(metaCache.keys().next().value!);
  return meta;
}

export function forgetMeta(key: string) {
  metaCache.delete(key);
}

function stateType(s: RawNamed): string {
  if (s.state_type) return s.state_type;
  // Ohne aufgelöste Art: aus dem Namen der Standardstatus ableiten
  const n = s.name.toLowerCase();
  if (CLOSED_TYPES.has(n)) return n;
  if (n.startsWith('pending')) return n;
  return n === 'new' ? 'new' : 'open';
}

async function fetchMeta(c: ZammadClient): Promise<ZammadMeta> {
  const [meRes, statesRes, prioRes, groupsRes] = await Promise.allSettled([
    c.json<RawUser>('users/me'),
    c.json<RawNamed[]>('ticket_states', { expand: true }),
    c.json<RawNamed[]>('ticket_priorities'),
    c.json<RawNamed[]>('groups'),
  ]);
  if (meRes.status === 'rejected') throw meRes.reason;
  const me = meRes.value;
  const groupAccess = me.group_ids && typeof me.group_ids === 'object' ? me.group_ids : {};
  let groups: RawNamed[] = groupsRes.status === 'fulfilled' && Array.isArray(groupsRes.value) ? groupsRes.value : [];
  if (!groups.length) {
    // Gruppenliste nur mit Admin-Recht – sonst aus der Maske „Neues Ticket“
    const create = await c.json<{ assets?: Assets }>('ticket_create').catch(() => null);
    groups = Object.values(create?.assets?.Group ?? {});
  }
  const ids = new Set(Object.keys(groupAccess));
  const active = (x: RawNamed) => x.active !== false;
  const byName = (a: ZammadNamed, b: ZammadNamed) => a.name.localeCompare(b.name, 'de');
  return {
    me: mapMe(me),
    states: (statesRes.status === 'fulfilled' && Array.isArray(statesRes.value) ? statesRes.value : [])
      .filter(active)
      .slice(0, MAX_META)
      .map((s): ZammadState => ({ id: s.id, name: s.name, type: stateType(s) })),
    priorities: (prioRes.status === 'fulfilled' && Array.isArray(prioRes.value) ? prioRes.value : []).filter(active).slice(0, MAX_META).map((p) => ({ id: p.id, name: p.name })),
    // Nur Gruppen, in denen der Benutzer arbeitet (falls Zammad die Zugriffe nennt)
    groups: groups
      .filter((g) => active(g) && (!ids.size || ids.has(String(g.id))))
      .slice(0, MAX_META)
      .map((g) => ({ id: g.id, name: g.name }))
      .sort(byName),
  };
}

export function mapMe(u: RawUser): ZammadMe {
  return { id: u.id, name: userName(u), email: u.email || null, agent: !!u.group_ids && Object.keys(u.group_ids).length > 0 };
}

export function userName(u: RawUser): string {
  return [u.firstname, u.lastname].filter(Boolean).join(' ').trim() || u.email || u.login || `#${u.id}`;
}

/* ───────────────────────────── Tickets ───────────────────────────── */

export function mapUser(u: RawUser | undefined, assets: Assets): ZammadUserRef | null {
  if (!u || u.id === NOBODY) return null;
  const org = u.organization_id ? assets.Organization?.[String(u.organization_id)]?.name : undefined;
  return { id: u.id, name: userName(u), email: u.email || null, organization: org ?? null };
}

export function mapTicket(t: RawTicket, assets: Assets, meta: ZammadMeta | null, c: ZammadClient): ZammadTicket {
  const state =
    (t.state_id != null ? meta?.states.find((s) => s.id === t.state_id) : undefined) ??
    (t.state_id != null && assets.TicketState?.[String(t.state_id)]
      ? { id: t.state_id, name: assets.TicketState[String(t.state_id)]!.name, type: stateType(assets.TicketState[String(t.state_id)]!) }
      : undefined);
  const named = (list: ZammadNamed[] | undefined, raw: Record<string, RawNamed> | undefined, id: number | null | undefined) =>
    id == null ? null : (list?.find((x) => x.id === id)?.name ?? raw?.[String(id)]?.name ?? null);
  // Antworten auf Änderungen haben keine Assets – der Besitzer ist dann meist der Benutzer selbst
  const me = meta && t.owner_id === meta.me.id ? { id: meta.me.id, firstname: meta.me.name, email: meta.me.email } : undefined;
  const owner = t.owner_id && t.owner_id !== NOBODY ? mapUser(assets.User?.[String(t.owner_id)] ?? me ?? { id: t.owner_id }, assets) : null;
  const customer = t.customer_id ? mapUser(assets.User?.[String(t.customer_id)] ?? { id: t.customer_id }, assets) : null;
  return {
    id: t.id,
    number: String(t.number ?? t.id),
    title: t.title || `Ticket ${t.number ?? t.id}`,
    stateId: t.state_id ?? null,
    state: state?.name ?? null,
    stateType: state?.type ?? null,
    priorityId: t.priority_id ?? null,
    priority: named(meta?.priorities, assets.TicketPriority, t.priority_id),
    groupId: t.group_id ?? null,
    group: named(meta?.groups, assets.Group, t.group_id),
    owner,
    customer,
    organization: (t.organization_id ? assets.Organization?.[String(t.organization_id)]?.name : null) ?? customer?.organization ?? null,
    createdAt: t.created_at ?? null,
    updatedAt: t.updated_at ?? null,
    pendingTime: t.pending_time ?? null,
    articleCount: t.article_count ?? null,
    open: !state || !CLOSED_TYPES.has(state.type),
    url: c.ticketUrl(t.id),
  };
}

/** Tickets in der Reihenfolge der IDs aus den Assets */
export function ticketsFrom(ids: number[], assets: Assets, meta: ZammadMeta | null, c: ZammadClient): ZammadTicket[] {
  const out: ZammadTicket[] = [];
  for (const id of ids) {
    const t = assets.Ticket?.[String(id)];
    if (t) out.push(mapTicket(t, assets, meta, c));
  }
  return out;
}

/* ───────────────────────────── Ansichten und Suche ───────────────────────────── */

export async function overviews(c: ZammadClient): Promise<ZammadOverview[]> {
  const list = await c.json<{ name: string; link: string; prio?: number; count?: number }[]>('ticket_overviews');
  return (Array.isArray(list) ? list : [])
    .slice()
    .sort((a, b) => (a.prio ?? 0) - (b.prio ?? 0))
    .map((o) => ({ link: o.link, name: o.name, count: o.count ?? 0 }));
}

/** Tickets einer Ansicht (Zammad liefert sie vollständig bis zur Grenze der Ansicht) */
export async function overviewTickets(c: ZammadClient, view: string): Promise<{ ids: number[]; count: number; assets: Assets }> {
  const r = await c.json<{ assets?: Assets; index?: { tickets?: { id: number }[]; count?: number; tickets_count?: number } }>('ticket_overviews', { view });
  const ids = (r.index?.tickets ?? []).map((t) => t.id);
  return { ids, count: r.index?.count ?? r.index?.tickets_count ?? ids.length, assets: r.assets ?? {} };
}

export async function searchTickets(c: ZammadClient, query: string, page: number, pageSize: number): Promise<{ ids: number[]; count: number; assets: Assets }> {
  const r = await c.json<{ tickets?: number[]; tickets_count?: number; assets?: Assets } | RawTicket[]>(
    'tickets/search',
    { query, limit: pageSize, per_page: pageSize, page, sort_by: 'updated_at', order_by: 'desc' },
    20_000,
  );
  // Ältere Versionen bzw. expand=true: Liste von Tickets ohne Assets
  if (Array.isArray(r)) {
    const assets: Assets = { Ticket: Object.fromEntries(r.map((t) => [String(t.id), t])) };
    return { ids: r.map((t) => t.id), count: r.length, assets };
  }
  const ids = r.tickets ?? [];
  return { ids, count: r.tickets_count ?? ids.length, assets: r.assets ?? {} };
}

/** Offene und geschlossene Tickets eines Kunden (ohne Elasticsearch, wie die Kundenleiste in Zammad) */
export async function customerTickets(c: ZammadClient, customerId: number): Promise<{ open: number[]; closed: number[]; assets: Assets }> {
  const r = await c.json<{ ticket_ids_open?: number[]; ticket_ids_closed?: number[]; assets?: Assets }>('ticket_customer', { customer_id: customerId });
  return { open: r.ticket_ids_open ?? [], closed: r.ticket_ids_closed ?? [], assets: r.assets ?? {} };
}

export async function searchUsers(c: ZammadClient, query: string, limit: number, agentsOnly = false): Promise<RawUser[]> {
  const r = await c.json<RawUser[] | { assets?: Assets; user_ids?: number[] }>('users/search', {
    query,
    limit,
    permissions: agentsOnly ? ['ticket.agent'] : undefined,
  });
  if (Array.isArray(r)) return r;
  return (r.user_ids ?? []).map((id) => r.assets?.User?.[String(id)]).filter((u): u is RawUser => !!u);
}

/* ───────────────────────────── Artikel ───────────────────────────── */

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * Artikel für die Anzeige: Klartext als HTML, eingebettete Bilder (Zammad verweist auf /api/v1/ticket_attachment/…)
 * über Tellr laden, eingebettete Anhänge nicht noch einmal in der Liste.
 */
export function mapArticle(a: RawArticle, attachmentUrl: (ticketId: number, articleId: number, attId: number) => string, baseUrl: string): ZammadArticle {
  const isHtml = (a.content_type ?? '').toLowerCase().includes('html');
  let html = isHtml ? (a.body ?? '') : textToHtml(a.body ?? '');
  const inlineIds = new Set<number>();
  const base = baseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  html = html.replace(new RegExp(`(?:${base})?/api/v1/ticket_attachment/(\\d+)/(\\d+)/(\\d+)(?:\\?[^"'\\s>]*)?`, 'g'), (_m, t: string, ar: string, at: string) => {
    inlineIds.add(Number(at));
    return attachmentUrl(Number(t), Number(ar), Number(at));
  });
  const attachments = (a.attachments ?? [])
    .filter((x) => {
      const disp = String(x.preferences?.['Content-Disposition'] ?? '').toLowerCase();
      return !(inlineIds.has(x.id) || (disp === 'inline' && x.preferences?.['Content-ID']));
    })
    .map((x) => ({
      id: x.id,
      filename: x.filename || `anhang-${x.id}`,
      size: Number(x.size ?? 0) || 0,
      contentType: String(x.preferences?.['Content-Type'] ?? x.preferences?.['Mime-Type'] ?? 'application/octet-stream'),
    }));
  return {
    id: a.id,
    from: a.from || null,
    to: a.to || null,
    cc: a.cc || null,
    subject: a.subject || null,
    html,
    internal: !!a.internal,
    sender: a.sender ?? null,
    type: a.type ?? null,
    createdAt: a.created_at ?? null,
    createdBy: a.origin_by || a.created_by || null,
    attachments,
  };
}
