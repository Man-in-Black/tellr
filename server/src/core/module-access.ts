/**
 * Module nur aus bestimmten Netzen (Admin → Module): Die Administration legt Netze an (Name + IP-Adressen/CIDR) und
 * ordnet sie Modulen zu. Modul ohne Netz = überall erreichbar; sonst nur aus den zugeordneten Netzen.
 *
 * Ein gesperrtes Modul wirkt für die Anfrage wie abgeschaltet. Das setzt der Kern zentral durch:
 *  - Routen: moduleNetworkGuard (server.ts), E-Mail über /api/mail,
 *  - Feature-Flags und Modulliste (core/registry.ts), beigesteuerte Quellen und Hooks (Hooks.claim in core/hooks.ts),
 *  - Konten des Moduls und – bei E-Mail – die Mail-Fähigkeit aller Konten (core/accounts.ts),
 *  - Echtzeit-Ereignisse je Verbindung (visibleEvent), Export/Import der Konfiguration.
 * Greift ein Modul direkt auf ein anderes zu, muss es moduleAllowed() selbst prüfen.
 *
 * Hintergrundarbeit ohne Anfrage ist nicht eingeschränkt (core/request-context.ts).
 */
import net from 'node:net';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { AccessNetwork, ServerEvent } from '@tellr/shared';
import type { ConfigSection } from './config-transfer.js';
import { uuid } from './crypto.js';
import { kv } from './db.js';
import { AppError, BadRequestError } from './errors.js';
import type { ModuleContext } from './module.js';
import { currentIp } from './request-context.js';

/** E-Mail gehört zum Kern, lässt sich hier aber wie ein Modul beschränken */
export const MAIL = 'mail';

/** Module, die nur Inhalte eines anderen Bereichs zeigen: Ist der gesperrt, sind sie es auch */
const REQUIRES: Record<string, string[]> = { mailtools: [MAIL], triage: [MAIL], teaminbox: [MAIL] };

const MAX_NETWORKS = 50;
const MAX_ENTRIES = 100;

export interface NetworkAccess {
  networks: AccessNetwork[];
  /** Modul-ID → IDs der erlaubten Netze */
  modules: Record<string, string[]>;
}

/* ───────────────────────────── Adressen ───────────────────────────── */

/** Zonen-ID entfernen, IPv4-gemappte IPv6-Adressen (::ffff:1.2.3.4) als IPv4 */
const plainIp = (ip: string) => ip.trim().replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');

const family = (ip: string) => (net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null);

/** Eintrag prüfen und vereinheitlichen („192.0.2.7“, „192.0.2.0/24“, „2001:db8::/48“) */
export function normalizeNetwork(entry: string): string {
  const bad = () => new BadRequestError(`„${entry.trim().slice(0, 60)}“ ist keine gültige IP-Adresse und kein gültiges Netz (z. B. 192.0.2.7 oder 192.0.2.0/24)`);
  const parts = entry.trim().split('/');
  const ip = plainIp(parts[0]!).toLowerCase();
  const type = family(ip);
  if (!type || parts.length > 2) throw bad();
  if (parts.length === 1) return ip;
  // Gemappte Netze (::ffff:…/120) würden nie greifen, weil gemappte Adressen als IPv4 verglichen werden
  if (!/^\d{1,3}$/.test(parts[1]!) || parts[0]!.trim().toLowerCase().startsWith('::ffff:')) throw bad();
  const bits = Number(parts[1]);
  if (bits < 1 || bits > (type === 'ipv4' ? 32 : 128)) throw bad();
  return `${ip}/${bits}`;
}

function blockList(entries: string[]): net.BlockList {
  const list = new net.BlockList();
  for (const e of entries) {
    const [base = '', bits] = e.split('/');
    const t = family(base);
    if (!t) continue;
    if (bits === undefined) list.addAddress(base, t);
    else list.addSubnet(base, Number(bits), t);
  }
  return list;
}

/* ───────────────────────────── Speicher ───────────────────────────── */

const KEY = 'network-access';
/** Vorgänger (1.34.0): Modul-ID → Einträge */
const LEGACY_KEY = 'module-networks';

let cached: { data: NetworkAccess; lists: Map<string, net.BlockList> } | null = null;

/** Bestand aus 1.34.0 übernehmen: gleiche Listen werden zu einem Netz */
function fromLegacy(old: Record<string, string[]>): NetworkAccess {
  const byEntries = new Map<string, AccessNetwork>();
  const modules: Record<string, string[]> = {};
  for (const [id, entries] of Object.entries(old)) {
    if (!entries.length) continue;
    const key = [...entries].sort().join();
    let n = byEntries.get(key);
    if (!n) byEntries.set(key, (n = { id: uuid(), name: `Netz ${byEntries.size + 1}`, entries }));
    modules[id] = [n.id];
  }
  return { networks: [...byEntries.values()], modules };
}

function current() {
  if (cached) return cached;
  let data = kv.get<NetworkAccess>('system', KEY);
  if (!data) {
    data = fromLegacy(kv.get<Record<string, string[]>>('system', LEGACY_KEY) ?? {});
    if (data.networks.length) kv.set('system', KEY, data);
  }
  return (cached = compile(data));
}

function compile(data: NetworkAccess) {
  const entries = new Map(data.networks.map((n) => [n.id, n.entries]));
  const lists = new Map(Object.entries(data.modules).filter(([, ids]) => ids.length).map(([id, ids]) => [id, blockList(ids.flatMap((n) => entries.get(n) ?? []))]));
  return { data, lists };
}

export const networkAccessSchema = z.object({
  networks: z
    .array(z.object({ id: z.string().min(1).max(100), name: z.string().trim().min(1, 'Bitte jedem Netz einen Namen geben').max(100), entries: z.array(z.string().max(100)).max(MAX_ENTRIES) }))
    .max(MAX_NETWORKS),
  modules: z.record(z.string().regex(/^[a-z0-9-]{1,50}$/), z.array(z.string().max(100)).max(MAX_NETWORKS)),
});

export const networkAccess = {
  get: (): NetworkAccess => current().data,

  set(data: NetworkAccess) {
    kv.set('system', KEY, data);
    cached = null;
  },

  /** Eingabe prüfen: Einträge vereinheitlicht, keine leeren Netze, nur vorhandene Netze zugeordnet */
  normalize(input: NetworkAccess): NetworkAccess {
    const networks = input.networks.map((n) => ({ ...n, entries: [...new Set(n.entries.filter((e) => e.trim()).map(normalizeNetwork))] }));
    const empty = networks.find((n) => !n.entries.length);
    if (empty) throw new BadRequestError(`Netz „${empty.name}“ hat keine Adressen`);
    const ids = new Set(networks.map((n) => n.id));
    if (ids.size !== networks.length) throw new BadRequestError('Netz-ID doppelt');
    const modules = Object.fromEntries(
      Object.entries(input.modules)
        .map(([id, list]): [string, string[]] => [id, [...new Set(list.filter((n) => ids.has(n)))]])
        .filter(([, list]) => list.length),
    );
    return { networks, modules };
  },

  /** Gleiches gilt mit diesem (noch nicht gespeicherten) Stand: Ist das Modul von der Adresse aus gesperrt? */
  blocks: (data: NetworkAccess, id: string, ip: string): boolean => !check(compile(data).lists, id, ip),
};

/* ───────────────────────────── Prüfung ───────────────────────────── */

function check(lists: Map<string, net.BlockList>, id: string, ip: string): boolean {
  for (const need of REQUIRES[id] ?? []) if (!check(lists, need, ip)) return false;
  const list = lists.get(id);
  if (!list) return true;
  const addr = plainIp(ip);
  const type = family(addr);
  return !!type && list.check(addr, type);
}

/** Ist das Modul für diese Adresse freigegeben? Standard: Adresse der laufenden Anfrage; Hintergrundarbeit immer */
export function moduleAllowed(id: string | undefined, ip: string | undefined = currentIp()): boolean {
  if (ip === undefined || !id) return true;
  return check(current().lists, id, ip);
}

/** Gibt es überhaupt Beschränkungen? (spart Prüfungen je Ereignis) */
const restricted = () => current().lists.size > 0;

export const blockedError = () => new AppError(403, 'module_network', 'Dieser Bereich ist aus deinem Netz nicht erreichbar');

/** onRequest-Hook für die Routen eines Moduls; öffentliche Routen (Buchung, Gäste, Webhooks, WOPI) bleiben frei */
export const moduleNetworkGuard = (id: string) => async (req: FastifyRequest) => {
  if (req.user && !moduleAllowed(id, req.ip)) throw blockedError();
};

/* ───────────────────────────── Echtzeit-Ereignisse ───────────────────────────── */

const EVENT_MODULE: Record<string, string> = {
  'mail.snooze': 'mailtools',
  'mail.followup': 'mailtools',
  'mail.triage': 'triage',
  'send.status': MAIL,
  'secret.opened': 'secrets',
};

/** Ereignis für eine Verbindung von dieser Adresse; null = nicht senden */
export function visibleEvent(ctx: ModuleContext, e: ServerEvent, ip: string): ServerEvent | null {
  if (!restricted()) return e;
  // Übrige Ereignisse heißen wie ihr Modul (chat.message, notes.changed …)
  if (!moduleAllowed(EVENT_MODULE[e.type] ?? e.type.split('.')[0], ip)) return null;
  const hidden = (accountId: string | null | undefined) =>
    !!accountId && !moduleAllowed(ctx.hooks.sourceOwner(accountId) ?? ctx.registry.accountTypeModule(ctx.accounts.findById(accountId)?.type), ip);
  if ('accountId' in e && hidden(e.accountId)) return null;
  if ('event' in e && hidden(e.event.accountId)) return null;
  let out = e;
  if (e.type === 'threecx.call' && e.call.matches?.some((m) => hidden(m.contact?.accountId))) {
    const matches = e.call.matches.filter((m) => !hidden(m.contact?.accountId));
    // Name und Firma der Meldung stammen vom ersten Treffer
    const first = hidden(e.call.matches[0]?.contact?.accountId) ? { name: matches[0]?.name ?? null, company: matches[0]?.company ?? null } : {};
    out = { ...e, call: { ...e.call, matches, ...first } };
  }
  return ctx.hooks.eventFilters.reduce((ev, filter) => filter(ev, ip), out);
}

/* ───────────────────────────── Export/Import ───────────────────────────── */

/** Im Export zur Dokumentation; der Import übernimmt die Sperren nicht, weil Änderungen einen 2FA-Code verlangen */
export const networkAccessSection: ConfigSection = {
  id: 'network-access',
  label: 'Module: erlaubte Netze',
  scope: 'system',
  order: 31,
  export() {
    const data = networkAccess.get();
    return data.networks.length ? { data } : undefined;
  },
  import(payload, ctx) {
    if (JSON.stringify(payload.data) !== JSON.stringify(networkAccess.get())) {
      ctx.warn('Erlaubte Netze werden nicht importiert – bitte unter Admin → Module prüfen (Änderungen brauchen einen 2FA-Code)');
    }
  },
};
