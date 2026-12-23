/**
 * Mandanten: mehrere voneinander abgeschottete Firmen bzw. Teams in einer Tellr-Instanz.
 *
 * Jeder Benutzer gehört genau einem Mandanten an (users.tenant_id, Standard "default"). Überall, wo Benutzer andere
 * Benutzer sehen oder erreichen (Chat, Anrufe, Gruppen, Rollen, Team-Postfächer, Zeiterfassungs-Stammdaten …), gilt
 * nur der eigene Mandant – die Prüfung erfolgt immer serverseitig über die Hilfen hier. Super-Admins verwalten
 * mandantenübergreifend; Richtlinien bleiben instanzweit. Gibt es nur den Standardmandanten, ändert sich nichts.
 */
import { domainToASCII } from 'node:url';
import { DEFAULT_TENANT_ID, type Tenant } from '@tellr/shared';
import { getDb } from './db.js';
import { AppError, BadRequestError, NotFoundError } from './errors.js';
import { randomId } from './crypto.js';

export { DEFAULT_TENANT_ID };

interface TenantRow {
  id: string;
  name: string;
  domains_json: string;
  created_at: string;
}

const db = () => getDb();

/** Modul „tenants“ geladen? Ohne Modul: keine Verwaltung, keine Domain-Zuordnung – neue Benutzer im Standardmandanten */
let moduleActive = false;

export function setTenantsModuleActive(active: boolean) {
  moduleActive = active;
}

export function tenantsModuleActive(): boolean {
  return moduleActive;
}

/** Höchstzahl Mandanten und Domains je Mandant (Datenbank nicht beliebig füllbar) */
export const MAX_TENANTS = 1000;
export const MAX_DOMAINS = 50;

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function parseDomains(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

/** Domains normalisieren (klein, ohne führendes @), ungültige → Fehler */
function cleanDomains(input: string[] | undefined): string[] {
  const out = new Set<string>();
  for (const raw of input ?? []) {
    const r = String(raw).trim().replace(/^@+/, '');
    if (!r) continue;
    // IDN/Vollbreite → Punycode (wie mailcow per idn_to_ascii), damit Vergleiche nicht per Unicode-Schreibweise umgehbar sind
    const d = asciiDomain(r);
    if (!d || !DOMAIN.test(d)) throw new BadRequestError(`Ungültige Domain: ${r.slice(0, 100)}`);
    out.add(d);
  }
  if (out.size > MAX_DOMAINS) throw new BadRequestError(`Höchstens ${MAX_DOMAINS} Domains je Mandant`);
  return [...out].sort();
}

/** Modul-Tabellen mit Mandanten-Spalte: ein Mandant mit solchen Daten lässt sich nicht löschen */
const MODULE_TABLES: [string, string][] = [
  ['teaminbox_boxes', 'Team-Postfächer'],
  ['tt_customers', 'Kunden in der Zeiterfassung'],
  ['tt_activities', 'Tätigkeiten in der Zeiterfassung'],
];

/**
 * Domain in ASCII-Form (Punycode, klein, ohne abschließenden Punkt) – '' bei ungültiger Domain. Vollbreiten- und
 * IDN-Schreibweisen ergeben so dieselbe Domain wie bei mailcow (idn_to_ascii) und beim Mailversand.
 */
export function asciiDomain(domain: string): string {
  const d = domain.trim().replace(/\.$/, '');
  if (!d) return '';
  return domainToASCII(d).toLowerCase().replace(/\.$/, '');
}

const domainOf = (email: string) => asciiDomain(email.trim().split('@').pop() ?? '');

const tenantOfStmt = () => db().prepare('SELECT tenant_id FROM users WHERE id = ?');

export const tenants = {
  list(): Tenant[] {
    const counts = new Map(
      (db().prepare('SELECT tenant_id, COUNT(*) AS n FROM users GROUP BY tenant_id').all() as { tenant_id: string; n: number }[]).map((r) => [r.tenant_id, r.n]),
    );
    const rows = db().prepare(`SELECT * FROM tenants ORDER BY (id = 'default') DESC, name COLLATE NOCASE`).all() as TenantRow[];
    return rows.map((r) => ({ id: r.id, name: r.name, domains: parseDomains(r.domains_json), createdAt: r.created_at, userCount: counts.get(r.id) ?? 0 }));
  },

  get(id: string): Tenant {
    const t = this.list().find((x) => x.id === id);
    if (!t) throw new NotFoundError('Mandant');
    return t;
  },

  exists(id: string): boolean {
    return !!db().prepare('SELECT 1 FROM tenants WHERE id = ?').get(id);
  },

  /** Mehr als ein Mandant eingerichtet? (Sonst verhält sich Tellr wie bisher) */
  multi(): boolean {
    return (db().prepare('SELECT COUNT(*) AS n FROM tenants').get() as { n: number }).n > 1;
  },

  /** Jede Domain darf nur einem Mandanten gehören */
  assertDomainsFree(domains: string[], exceptId?: string) {
    if (!domains.length) return;
    for (const t of this.list()) {
      if (t.id === exceptId) continue;
      const clash = t.domains.find((d) => domains.includes(d));
      if (clash) throw new AppError(409, 'domain_taken', `Die Domain ${clash} ist bereits dem Mandanten „${t.name}“ zugeordnet`);
    }
  },

  create(input: { name: string; domains?: string[]; id?: string }): Tenant {
    const name = input.name.trim();
    if (!name) throw new BadRequestError('Bitte einen Namen angeben');
    const domains = cleanDomains(input.domains);
    const id = input.id && /^[A-Za-z0-9_-]{1,64}$/.test(input.id) ? input.id : `t_${randomId(12)}`;
    db().transaction(() => {
      if ((db().prepare('SELECT COUNT(*) AS n FROM tenants').get() as { n: number }).n >= MAX_TENANTS) {
        throw new AppError(413, 'tenant_quota', `Höchstens ${MAX_TENANTS} Mandanten möglich`);
      }
      if (this.exists(id)) throw new AppError(409, 'exists', 'Diesen Mandanten gibt es bereits');
      this.assertDomainsFree(domains);
      db().prepare('INSERT INTO tenants (id, name, domains_json) VALUES (?, ?, ?)').run(id, name, JSON.stringify(domains));
    })();
    return this.get(id);
  },

  update(id: string, patch: { name?: string; domains?: string[] }): Tenant {
    const t = this.get(id);
    const name = patch.name === undefined ? t.name : patch.name.trim();
    if (!name) throw new BadRequestError('Bitte einen Namen angeben');
    const domains = patch.domains === undefined ? t.domains : cleanDomains(patch.domains);
    db().transaction(() => {
      this.assertDomainsFree(domains, id);
      db().prepare('UPDATE tenants SET name = ?, domains_json = ? WHERE id = ?').run(name, JSON.stringify(domains), id);
    })();
    return this.get(id);
  },

  /** Nur leere Mandanten (keine Benutzer, Gruppen, Team-Postfächer, Zeiterfassungs-Stammdaten); der Standardmandant bleibt immer */
  delete(id: string) {
    if (id === DEFAULT_TENANT_ID) throw new BadRequestError('Der Standardmandant kann nicht gelöscht werden');
    this.get(id);
    db().transaction(() => {
      const n = (db().prepare('SELECT COUNT(*) AS n FROM users WHERE tenant_id = ?').get(id) as { n: number }).n;
      if (n) throw new AppError(409, 'tenant_not_empty', `Dem Mandanten sind noch ${n} Benutzer zugeordnet – bitte zuerst verschieben oder löschen`);
      const g = (db().prepare('SELECT COUNT(*) AS n FROM user_groups WHERE tenant_id = ?').get(id) as { n: number }).n;
      if (g) throw new AppError(409, 'tenant_not_empty', `Der Mandant hat noch ${g} Gruppe${g === 1 ? '' : 'n'} – bitte zuerst löschen`);
      // Daten der Module (Tabellen fehlen, wenn ein Modul nie aktiv war)
      for (const [table, what] of MODULE_TABLES) {
        let n = 0;
        try {
          n = (db().prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE tenant_id = ?`).get(id) as { n: number }).n;
        } catch {
          continue;
        }
        if (n) throw new AppError(409, 'tenant_not_empty', `Der Mandant hat noch ${what} (${n}) – bitte zuerst löschen`);
      }
      db().prepare('DELETE FROM tenants WHERE id = ?').run(id);
    })();
  },

  /** Mandant zur E-Mail-Domain (exakt, sonst übergeordnete Domain: a.firma.de → firma.de) */
  forEmail(email: string): string | null {
    // Ohne Modul gibt es keine Domain-Zuordnung
    if (!moduleActive) return null;
    let d = domainOf(email);
    if (!d) return null;
    const byDomain = new Map<string, string>();
    for (const t of this.list()) for (const dom of t.domains) byDomain.set(dom, t.id);
    if (!byDomain.size) return null;
    while (d.includes('.')) {
      const hit = byDomain.get(d);
      if (hit) return hit;
      d = d.slice(d.indexOf('.') + 1);
    }
    return null;
  },

  /**
   * Mandant für einen neuen Benutzer: ausdrücklich angegeben › Gast: Mandant des Einladenden › Domain der E-Mail ›
   * Mandant des Einladenden › Standardmandant.
   * Die Domain zählt nur für BESTÄTIGTE Adressen (emailConfirmed: von einem Super-Admin gesetzt, SSO mit
   * email_verified = true) – sonst landete jeder, der sich mit x@firma-b.de selbst registriert, ohne Nachweis in Mandant B.
   */
  resolveForNewUser(input: { email: string; emailConfirmed: boolean; tenantId?: string | null; invitedBy?: string | null; isGuest?: boolean }): string {
    if (input.tenantId) {
      if (!this.exists(input.tenantId)) throw new BadRequestError('Unbekannter Mandant');
      return input.tenantId;
    }
    const inviterTenant = input.invitedBy ? tenantOf(input.invitedBy) : null;
    if (input.isGuest && inviterTenant) return inviterTenant;
    return (input.emailConfirmed ? this.forEmail(input.email) : null) ?? inviterTenant ?? DEFAULT_TENANT_ID;
  },

  /** Anzahl Benutzer außerhalb des Standardmandanten (Abschalten des Moduls nur ohne solche) */
  usersOutsideDefault(): number {
    return (db().prepare('SELECT COUNT(*) AS n FROM users WHERE tenant_id != ?').get(DEFAULT_TENANT_ID) as { n: number }).n;
  },

  /**
   * Benutzer in einen anderen Mandanten verschieben. Gruppen des alten Mandanten werden gelöst, direkte Rollen bleiben.
   * Direkt zugewiesene Dienste, Nebenstellen und fremde Postfächer entziehen die Module (userMoveHandlers) – außer mit
   * keepGrants, z. B. wenn beim Einführen von Mandanten ein ganzes Team samt seiner Zuweisungen umzieht.
   */
  moveUser(userId: string, tenantId: string, opts: { keepGrants?: boolean } = {}): { from: string; to: string; grantsRemoved: number } {
    if (!this.exists(tenantId)) throw new BadRequestError('Unbekannter Mandant');
    // Ohne Modul nur noch zurück in den Standardmandanten
    if (!moduleActive && tenantId !== DEFAULT_TENANT_ID) throw new AppError(409, 'module_disabled', 'Das Modul „Mandanten“ ist abgeschaltet');
    const from = tenantOf(userId);
    if (!from) throw new NotFoundError('Benutzer');
    if (from === tenantId) return { from, to: tenantId, grantsRemoved: 0 };
    let grantsRemoved = 0;
    const after: (() => void)[] = [];
    db().transaction(() => {
      db().prepare('UPDATE users SET tenant_id = ? WHERE id = ?').run(tenantId, userId);
      // Gruppen gehören zu einem Mandanten – Mitgliedschaften des alten lösen (Rollen über diese Gruppen entfallen damit)
      db()
        .prepare('DELETE FROM user_group_members WHERE user_id = ? AND group_id IN (SELECT id FROM user_groups WHERE tenant_id != ?)')
        .run(userId, tenantId);
      // Gäste, die die Person eingeladen hat, bleiben in ihrem Mandanten (gehören zum Mandanten zum Zeitpunkt der Einladung)
      for (const handler of userMovedHandlers) handler(userId, { from, to: tenantId });
      if (!opts.keepGrants) {
        for (const handler of userMoveHandlers) {
          const r = handler(userId, { from, to: tenantId });
          grantsRemoved += r.removed;
          if (r.after) after.push(r.after);
        }
      }
    })();
    for (const fn of after) fn();
    return { from, to: tenantId, grantsRemoved };
  },
};

/**
 * Entzug persönlicher Zuweisungen beim Mandantenwechsel: Jedes Modul, das einzelnen Benutzern etwas zuweist, trägt hier
 * eine Funktion ein. Sie läuft in der Transaktion des Wechsels; `after` folgt nach dem Abschluss (z. B. Aufrufe bei Diensten).
 */
export const userMoveHandlers: ((userId: string, move: { from: string; to: string }) => { removed: number; after?: () => void })[] = [];

/** Nach jedem Mandantenwechsel, auch mit keepGrants (in derselben Transaktion, der Benutzer gehört schon zum neuen Mandanten) */
export const userMovedHandlers: ((userId: string, move: { from: string; to: string }) => void)[] = [];

/** Mandant eines Benutzers (null = unbekannter Benutzer) */
export function tenantOf(userId: string): string | null {
  return (tenantOfStmt().get(userId) as { tenant_id: string } | undefined)?.tenant_id ?? null;
}

/** Beide Benutzer existieren und gehören demselben Mandanten an */
export function sameTenant(a: string, b: string): boolean {
  if (a === b) return true;
  const ta = tenantOf(a);
  return !!ta && ta === tenantOf(b);
}

/** Nur die IDs aus `ids`, die zum Mandanten von viewerId gehören (Reihenfolge bleibt) */
export function filterSameTenant(viewerId: string, ids: string[]): string[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const t = tenantOf(viewerId);
  if (!t) return [];
  const ok = new Set(
    (db()
      .prepare(`SELECT id FROM users WHERE tenant_id = ? AND id IN (SELECT value FROM json_each(?))`)
      .all(t, JSON.stringify(unique)) as { id: string }[]).map((r) => r.id),
  );
  return ids.filter((id) => ok.has(id));
}

/** IDs aller Benutzer eines Mandanten */
export function tenantUserIds(tenantId: string): Set<string> {
  return new Set((db().prepare('SELECT id FROM users WHERE tenant_id = ?').all(tenantId) as { id: string }[]).map((r) => r.id));
}
