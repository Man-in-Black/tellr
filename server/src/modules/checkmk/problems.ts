/**
 * Probleme und Firmen-Zuordnungen über alle eingerichteten Checkmk-Instanzen eines Benutzers – für die Routen,
 * den Zeitstrahl und andere Module (z. B. Automationen: „neues Problem bei Firma …“).
 */
import type { CheckmkCompanyStatus, CheckmkInstanceError, CheckmkMapping, CheckmkMappingKind, CheckmkProblem, CheckmkProblemList } from '@tellr/shared';
import { AppError } from '../../core/errors.js';
import { getDb } from '../../core/db.js';
import { domainsByHost, hostMatches, problemsOf, snapshot, sortProblems, toHost } from './monitor.js';
import { checkmk } from './store.js';

interface MappingRow {
  instance_id: string;
  domain: string;
  kind: CheckmkMappingKind;
  value: string;
}

export const migrations = [
  {
    id: 'checkmk-001',
    sql: `
      CREATE TABLE checkmk_mappings (
        instance_id TEXT NOT NULL REFERENCES service_instances(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        kind TEXT NOT NULL,
        value TEXT NOT NULL,
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY (instance_id, domain, kind, value)
      );
      CREATE INDEX checkmk_mappings_domain ON checkmk_mappings(domain);
    `,
  },
];

const toMapping = (r: MappingRow): CheckmkMapping => ({ instanceId: r.instance_id, domain: r.domain, kind: r.kind, value: r.value });

/** Zuordnungen der Instanzen (optional nur einer Firma) */
export function mappingsFor(instanceIds: string[], domain?: string): CheckmkMapping[] {
  if (!instanceIds.length) return [];
  const rows = getDb()
    .prepare(
      `SELECT instance_id, domain, kind, value FROM checkmk_mappings WHERE instance_id IN (SELECT value FROM json_each(?))
       ${domain ? 'AND domain = ?' : ''} ORDER BY domain, kind, value`,
    )
    .all(...[JSON.stringify(instanceIds), ...(domain ? [domain] : [])]) as MappingRow[];
  return rows.map(toMapping);
}

/** Zuordnungen einer Firma für die Instanzen des Benutzers ersetzen */
export function replaceMappings(userId: string, domain: string, list: { instanceId: string; kind: CheckmkMappingKind; value: string }[]) {
  const allowed = new Set(checkmk.clients(userId).map((c) => c.instance.id));
  for (const m of list) if (!allowed.has(m.instanceId)) throw new AppError(404, 'not_found', 'Checkmk-Instanz nicht gefunden');
  const db = getDb();
  db.transaction(() => {
    db.prepare(`DELETE FROM checkmk_mappings WHERE domain = ? AND instance_id IN (SELECT value FROM json_each(?))`).run(domain, JSON.stringify([...allowed]));
    const ins = db.prepare('INSERT OR IGNORE INTO checkmk_mappings (instance_id, domain, kind, value, created_by) VALUES (?, ?, ?, ?, ?)');
    for (const m of list) ins.run(m.instanceId, domain, m.kind, m.value.trim(), userId);
  })();
}

const errorText = (err: unknown) => (err instanceof AppError ? err.message : 'Checkmk nicht erreichbar');

/** Alle aktuellen Probleme des Benutzers (alle eingerichteten Instanzen) mit zugeordneten Firmen */
export async function collectProblems(userId: string, opts: { fresh?: boolean } = {}): Promise<CheckmkProblemList> {
  const list = checkmk.clients(userId);
  const mappings = mappingsFor(list.map((l) => l.instance.id));
  const problems: CheckmkProblem[] = [];
  const errors: CheckmkInstanceError[] = [];
  await Promise.all(
    list.map(async ({ instance, client }) => {
      try {
        const snap = await snapshot(instance.id, userId, client, opts.fresh);
        const domains = domainsByHost(
          snap.hosts,
          mappings.filter((m) => m.instanceId === instance.id),
        );
        problems.push(...problemsOf(instance, client, snap, domains));
      } catch (err) {
        errors.push({ instanceId: instance.id, instanceName: instance.name, error: errorText(err) });
      }
    }),
  );
  return { problems: sortProblems(problems), errors };
}

/** Monitoring einer Firma: zugeordnete Hosts und deren Probleme */
export async function companyStatus(userId: string, domain: string): Promise<CheckmkCompanyStatus> {
  const list = checkmk.clients(userId);
  const mappings = mappingsFor(
    list.map((l) => l.instance.id),
    domain,
  );
  const out: CheckmkCompanyStatus = { mapped: mappings.length > 0, mappings, hosts: [], problems: [], errors: [] };
  if (!mappings.length) return out;
  await Promise.all(
    list.map(async ({ instance, client }) => {
      const own = mappings.filter((m) => m.instanceId === instance.id);
      if (!own.length) return;
      try {
        const snap = await snapshot(instance.id, userId, client);
        const hosts = snap.hosts.filter((h) => own.some((m) => hostMatches(h, m)));
        const names = new Set(hosts.map((h) => h.name));
        out.hosts.push(...hosts.map((h) => toHost(instance, client, h)));
        const domains = new Map([...names].map((n) => [n, [domain]]));
        out.problems.push(...problemsOf(instance, client, { ...snap, hosts, services: snap.services.filter((s) => names.has(s.host)) }, domains));
      } catch (err) {
        out.errors.push({ instanceId: instance.id, instanceName: instance.name, error: errorText(err) });
      }
    }),
  );
  sortProblems(out.problems);
  out.hosts.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}
