/**
 * Zustand aus Checkmk lesen (Livestatus-Tabellen über die REST-API) und Hosts den Firmen zuordnen.
 *
 * Je Instanz und Benutzer werden Hosts und Service-Probleme kurz zwischengespeichert (Anrufkarte, Firmenseite,
 * Zeitstrahl und Bereich „Monitoring“ fragen oft gleichzeitig). Ältere Checkmk-Versionen kennen nicht alle Spalten –
 * dann wird mit den Grundspalten erneut gefragt (ohne Labels/Gruppen sind diese Zuordnungen wirkungslos).
 */
import type { CheckmkHost, CheckmkMapping, CheckmkProblem, CheckmkState } from '@tellr/shared';
import { AppError } from '../../core/errors.js';
import type { ResolvedInstance } from '../../core/service-instances.js';
import { cutText, trimSlashes } from '../../core/text.js';
import type { CheckmkClient } from './client.js';

const TTL = 60_000;
const MAX_CACHE = 200;
/** Hosts bzw. Service-Probleme je Abruf und Zeilen im gesamten Zwischenspeicher */
const MAX_ROWS = 20_000;
const MAX_CACHE_ROWS = 200_000;
const MAX_LABELS = 200;

interface RawRow {
  extensions?: Record<string, unknown>;
}

export interface HostInfo {
  name: string;
  alias: string | null;
  state: CheckmkState;
  stateType: number;
  output: string;
  since: string | null;
  acknowledged: boolean;
  downtime: boolean;
  folder: string;
  labels: Record<string, string>;
  groups: string[];
}

export interface ServiceProblem {
  host: string;
  service: string;
  state: CheckmkState;
  output: string;
  since: string | null;
  acknowledged: boolean;
  downtime: boolean;
}

export interface Snapshot {
  hosts: HostInfo[];
  services: ServiceProblem[];
  at: number;
}

const HOST_STATES: CheckmkState[] = ['up', 'down', 'unreachable'];
const SERVICE_STATES: CheckmkState[] = ['ok', 'warn', 'crit', 'unknown'];

const HOST_BASE = ['name', 'alias', 'state', 'state_type', 'has_been_checked', 'plugin_output', 'last_state_change', 'acknowledged', 'scheduled_downtime_depth', 'filename'];
const HOST_EXTRA = ['labels', 'groups'];
const SERVICE_COLS = ['host_name', 'description', 'state', 'state_type', 'plugin_output', 'last_state_change', 'acknowledged', 'scheduled_downtime_depth', 'host_scheduled_downtime_depth'];

/** Text der Gegenseite, gekürzt (bleibt im Zwischenspeicher) */
const cut = (v: unknown, max = 500) => cutText(str(v), max);
const str = (v: unknown) => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v) || 0);
const iso = (v: unknown) => {
  const n = num(v);
  return n > 0 ? new Date(n * 1000).toISOString() : null;
};

/** „/wato/kunden/muster/hosts.mk“ → „kunden/muster“ */
export function folderOf(filename: string): string {
  const m = /^\/wato\/(.*?)\/?hosts\.mk$/.exec(filename);
  return trimSlashes(m?.[1] ?? '');
}

function labelsOf(v: unknown): Record<string, string> {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, MAX_LABELS)) out[cutText(k, 500)] = cut(x);
    return out;
  }
  return {};
}

/** Zeilen einer Antwort; ohne den Schlüssel (Name) sind sie unbrauchbar, zu viele lehnen wir ab */
function rows(r: unknown, key: string): Record<string, unknown>[] {
  const value = r && typeof r === 'object' ? (r as { value?: unknown }).value : undefined;
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_ROWS) throw new AppError(502, 'checkmk_too_large', `Checkmk liefert zu viele Einträge (höchstens ${MAX_ROWS})`);
  return (value as (RawRow | null)[]).map((x) => x?.extensions ?? {}).filter((x) => str(x[key]));
}

async function loadHosts(c: CheckmkClient): Promise<HostInfo[]> {
  let list: Record<string, unknown>[];
  try {
    list = rows(await c.json('domain-types/host/collections/all', { columns: [...HOST_BASE, ...HOST_EXTRA] }, 45_000), 'name');
  } catch (err) {
    // Ältere Versionen ohne Labels/Gruppen in der Host-Tabelle
    if (!(err instanceof AppError) || err.status !== 400) throw err;
    list = rows(await c.json('domain-types/host/collections/all', { columns: HOST_BASE }, 45_000), 'name');
  }
  return list.map((h) => {
    const checked = h.has_been_checked === undefined ? true : num(h.has_been_checked) > 0;
    return {
      name: cut(h.name),
      alias: str(h.alias) && str(h.alias) !== str(h.name) ? cut(h.alias) : null,
      state: checked ? (HOST_STATES[num(h.state)] ?? 'unreachable') : 'pending',
      stateType: num(h.state_type),
      output: cut(h.plugin_output, 2000),
      since: iso(h.last_state_change),
      acknowledged: num(h.acknowledged) > 0,
      downtime: num(h.scheduled_downtime_depth) > 0,
      folder: folderOf(cut(h.filename, 1000)),
      labels: labelsOf(h.labels),
      groups: Array.isArray(h.groups) ? h.groups.slice(0, MAX_LABELS).map((g) => cut(g)) : [],
    };
  });
}

async function loadServiceProblems(c: CheckmkClient): Promise<ServiceProblem[]> {
  const query = JSON.stringify({ op: '!=', left: 'state', right: '0' });
  const list = rows(await c.json('domain-types/service/collections/all', { query, columns: SERVICE_COLS }, 45_000), 'host_name');
  return list
    .filter((s) => num(s.state_type) === 1)
    .map((s) => ({
      host: cut(s.host_name),
      service: cut(s.description),
      state: SERVICE_STATES[num(s.state)] ?? 'unknown',
      output: cut(s.plugin_output, 2000),
      since: iso(s.last_state_change),
      acknowledged: num(s.acknowledged) > 0,
      downtime: num(s.scheduled_downtime_depth) > 0 || num(s.host_scheduled_downtime_depth) > 0,
    }));
}

const cache = new Map<string, { at: number; data: Promise<Snapshot>; rows: number }>();

/** Hosts und Service-Probleme einer Instanz (aus Sicht des Benutzers), kurz zwischengespeichert */
export function snapshot(instanceId: string, userId: string, c: CheckmkClient, fresh = false): Promise<Snapshot> {
  const key = `${instanceId}:${userId}`;
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > TTL) cache.delete(k);
  const hit = cache.get(key);
  if (hit && !fresh) return hit.data;
  const data = Promise.all([loadHosts(c), loadServiceProblems(c)]).then(([hosts, services]) => ({ hosts, services, at: Date.now() }));
  const entry = { at: now, data, rows: 0 };
  cache.set(key, entry);
  void data
    .then((s) => {
      entry.rows = s.hosts.length + s.services.length;
      let total = 0;
      for (const v of cache.values()) total += v.rows;
      for (const [k, v] of cache) {
        if (total <= MAX_CACHE_ROWS) break;
        cache.delete(k); // älteste zuerst
        total -= v.rows;
      }
    })
    .catch(() => undefined);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value!);
  data.catch(() => {
    if (cache.get(key)?.data === data) cache.delete(key);
  });
  return data;
}

/** Nach Quittieren/Wartung: Zwischenspeicher der Instanz für alle verwerfen */
export function forgetSnapshots(instanceId: string) {
  for (const k of cache.keys()) if (k.startsWith(`${instanceId}:`)) cache.delete(k);
}

/* ───────────────────────────── Zuordnung ───────────────────────────── */

/**
 * „*“ = beliebig viele Zeichen, Groß-/Kleinschreibung egal. Ohne RegExp: Viele Sternchen ergeben dort exponentiell bzw.
 * polynomiell viele Versuche, und eine Zuordnung gilt für alle Benutzer der Instanz. Der jeweils früheste Treffer genügt.
 */
export function globMatch(pattern: string, value: string): boolean {
  const parts = pattern.toLowerCase().split('*');
  const v = value.toLowerCase();
  if (parts.length === 1) return parts[0] === v;
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (v.length < first.length + last.length || !v.startsWith(first) || !v.endsWith(last)) return false;
  const end = v.length - last.length;
  let pos = first.length;
  for (const part of parts.slice(1, -1)) {
    if (!part) continue;
    const i = v.indexOf(part, pos);
    if (i < 0 || i + part.length > end) return false;
    pos = i + part.length;
  }
  return true;
}

export function hostMatches(h: HostInfo, m: Pick<CheckmkMapping, 'kind' | 'value'>): boolean {
  switch (m.kind) {
    case 'folder': {
      const f = trimSlashes(m.value);
      return !!f && (h.folder === f || h.folder.startsWith(`${f}/`));
    }
    case 'label': {
      const i = m.value.indexOf(':');
      if (i <= 0) return false;
      const key = m.value.slice(0, i).trim();
      const val = m.value.slice(i + 1).trim();
      return h.labels[key] === val;
    }
    case 'hostgroup':
      return h.groups.includes(m.value);
    case 'host':
      return globMatch(m.value, h.name);
  }
}

/** Domains je Host (über alle Zuordnungen der Instanz) */
export function domainsByHost(hosts: HostInfo[], mappings: CheckmkMapping[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const h of hosts) {
    const d = [...new Set(mappings.filter((m) => hostMatches(h, m)).map((m) => m.domain))];
    if (d.length) out.set(h.name, d);
  }
  return out;
}

/** Probleme (Hosts nicht UP, Services nicht OK – nur harte Zustände) einer Instanz */
export function problemsOf(
  inst: ResolvedInstance,
  c: CheckmkClient,
  snap: Snapshot,
  domains: Map<string, string[]>,
): CheckmkProblem[] {
  const out: CheckmkProblem[] = [];
  const hostByName = new Map(snap.hosts.map((h) => [h.name, h]));
  const downHosts = new Set<string>();
  for (const h of snap.hosts) {
    if (h.state === 'up' || h.state === 'pending' || h.stateType !== 1) continue;
    downHosts.add(h.name);
    out.push({
      key: `${inst.id}|${h.name}|`,
      instanceId: inst.id,
      instanceName: inst.name,
      kind: 'host',
      host: h.name,
      hostAlias: h.alias,
      service: null,
      state: h.state,
      output: h.output,
      since: h.since,
      acknowledged: h.acknowledged,
      downtime: h.downtime,
      url: c.viewUrl(h.name),
      domains: domains.get(h.name) ?? [],
    });
  }
  for (const s of snap.services) {
    // Services eines nicht erreichbaren Hosts sind Folgefehler
    if (downHosts.has(s.host)) continue;
    out.push({
      key: `${inst.id}|${s.host}|${s.service}`,
      instanceId: inst.id,
      instanceName: inst.name,
      kind: 'service',
      host: s.host,
      hostAlias: hostByName.get(s.host)?.alias ?? null,
      service: s.service,
      state: s.state,
      output: s.output,
      since: s.since,
      acknowledged: s.acknowledged,
      downtime: s.downtime,
      url: c.viewUrl(s.host, s.service),
      domains: domains.get(s.host) ?? [],
    });
  }
  return out;
}

const SEVERITY: Partial<Record<CheckmkState, number>> = { down: 0, unreachable: 1, crit: 2, unknown: 3, warn: 4 };

/** Unbehandelte zuerst, dann nach Schwere und Dauer */
export function sortProblems(list: CheckmkProblem[]): CheckmkProblem[] {
  const handled = (p: CheckmkProblem) => Number(p.acknowledged || p.downtime);
  return list.sort(
    (a, b) => handled(a) - handled(b) || (SEVERITY[a.state] ?? 9) - (SEVERITY[b.state] ?? 9) || (b.since ?? '').localeCompare(a.since ?? '') || a.host.localeCompare(b.host),
  );
}

export function toHost(inst: ResolvedInstance, c: CheckmkClient, h: HostInfo): CheckmkHost {
  return { instanceId: inst.id, instanceName: inst.name, name: h.name, alias: h.alias, state: h.state, folder: h.folder, url: c.viewUrl(h.name) };
}
