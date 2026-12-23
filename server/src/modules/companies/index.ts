/**
 * Firmenseiten: eine Seite je Firma (Domain) mit Ansprechpartnern aus den eigenen Kontakten, gemeinsamen Notizen und
 * Angaben (für alle Benutzer des Mandanten), Favoriten und zuletzt geöffneten Firmen je Benutzer. Offene Vorgänge,
 * Zeitstrahl, Monitoring, Fernwartung … steuern andere Module über den Zeitstrahl bzw. die Oberfläche bei.
 *
 * Die Firmenliste entsteht aus den Kontakten des Benutzers (Domains ohne Freemailer und ohne die eigene) und den
 * Firmen, zu denen es eine gespeicherte Seite, einen Favoriten oder einen Aufruf gibt.
 *
 * Abschalten: TELLR_DISABLED_MODULES=companies
 */
import { domainToASCII } from 'node:url';
import { z } from 'zod';
import {
  COMPANY_MAX_FACTS,
  COMPANY_MAX_NOTES,
  type CompanyContact,
  type CompanyDetail,
  type CompanyProfile,
  type CompanySummary,
  type Contact,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { BadRequestError } from '../../core/errors.js';
import { domainMatchable } from '../../core/freemail.js';
import { defineModule } from '../../core/module.js';
import { tenantOf } from '../../core/tenants.js';
import { contactsByCompanyDomain, normalizeName } from '../../core/timeline.js';
import { parse } from '../../routes/util.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
/** Zuletzt geöffnete Firmen je Benutzer */
const MAX_RECENT = 30;
const MAX_LIST = 300;
const MAX_CONTACTS = 200;

const DOMAIN = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Domain aus Pfad bzw. Eingabe: klein, ohne @, IDN als Punycode – ungültig → Fehler */
export function normalizeCompanyDomain(raw: string): string {
  const r = String(raw ?? '').trim().toLowerCase().replace(/^@+/, '').replace(/\.$/, '');
  const d = r ? domainToASCII(r) : '';
  if (!d || !DOMAIN.test(d)) throw new BadRequestError('Ungültige Domain');
  return d;
}

const migrations = [
  {
    id: 'companies-001',
    sql: `
      CREATE TABLE company_profiles (
        tenant_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        name TEXT,
        notes TEXT NOT NULL DEFAULT '',
        facts_json TEXT NOT NULL DEFAULT '[]',
        updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        updated_at TEXT NOT NULL DEFAULT (${NOW}),
        PRIMARY KEY (tenant_id, domain)
      );
      CREATE TABLE company_user_marks (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        domain TEXT NOT NULL,
        favorite INTEGER NOT NULL DEFAULT 0,
        viewed_at TEXT,
        PRIMARY KEY (user_id, domain)
      );
      CREATE INDEX company_user_marks_viewed ON company_user_marks(user_id, viewed_at);
    `,
  },
];

interface ProfileRow {
  tenant_id: string;
  domain: string;
  name: string | null;
  notes: string;
  facts_json: string;
  updated_by: string | null;
  updated_at: string;
  updated_by_name?: string | null;
}

interface MarkRow {
  domain: string;
  favorite: number;
  viewed_at: string | null;
}

/** Firmenseiten je Mandant */
const MAX_PROFILES = 5000;

const factSchema = z.object({ label: z.string().trim().min(1).max(80), value: z.string().trim().max(500) });
const profileSchema = z.object({
  name: z.string().trim().max(200).nullish(),
  notes: z.string().max(COMPANY_MAX_NOTES).default(''),
  facts: z.array(factSchema).max(COMPANY_MAX_FACTS).default([]),
});

function parseFacts(json: string) {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((f): f is { label: string; value: string } => !!f && typeof f.label === 'string' && typeof f.value === 'string') : [];
  } catch {
    return [];
  }
}

const contactName = (c: Contact) => c.displayName?.trim() || [c.firstName, c.lastName].filter(Boolean).join(' ').trim() || c.emails[0]?.address || '';

/** Häufigster Firmenname der Kontakte (Schreibweise des ersten Vorkommens) */
function commonCompanyName(contacts: Contact[]): string | null {
  const counts = new Map<string, { name: string; n: number }>();
  for (const c of contacts) {
    const name = c.company?.trim();
    if (!name) continue;
    const k = normalizeName(name);
    const e = counts.get(k);
    if (e) e.n++;
    else counts.set(k, { name, n: 1 });
  }
  let best: { name: string; n: number } | null = null;
  for (const e of counts.values()) if (!best || e.n > best.n) best = e;
  return best?.name ?? null;
}

/** Kontakte derselben Person (mehrere Konten) nur einmal */
function uniqueContacts(list: Contact[]): Contact[] {
  const seen = new Set<string>();
  const out: Contact[] = [];
  for (const c of list) {
    const key = `${normalizeName(contactName(c))}|${c.emails.map((e) => e.address.toLowerCase()).sort().join(',')}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(c);
  }
  return out;
}

export default defineModule({
  id: 'companies',
  name: 'Firmenseiten',
  description: 'Eine Seite je Firma: Ansprechpartner, gemeinsame Notizen und Angaben, offene Vorgänge und Verlauf',
  features: ['companies'],
  migrations,

  routes(app, ctx) {
    const db = ctx.db;
    const tenant = (userId: string) => tenantOf(userId) ?? 'default';

    const profileRow = (tenantId: string, domain: string) =>
      db
        .prepare('SELECT p.*, u.name AS updated_by_name FROM company_profiles p LEFT JOIN users u ON u.id = p.updated_by WHERE p.tenant_id = ? AND p.domain = ?')
        .get(tenantId, domain) as ProfileRow | undefined;

    const toProfile = (r: ProfileRow | undefined): CompanyProfile => ({
      name: r?.name ?? null,
      notes: r?.notes ?? '',
      facts: r ? parseFacts(r.facts_json) : [],
      updatedAt: r?.updated_at ?? null,
      updatedBy: r?.updated_by_name ?? null,
    });

    const mark = (userId: string, domain: string) =>
      db.prepare('SELECT domain, favorite, viewed_at FROM company_user_marks WHERE user_id = ? AND domain = ?').get(userId, domain) as MarkRow | undefined;

    /** Firmenliste: Kontakte + gespeicherte Seiten + Favoriten/Aufrufe; Suche über Name und Domain */
    app.get('/', async (req): Promise<CompanySummary[]> => {
      const q = parse(z.object({ q: z.string().trim().max(200).optional() }), req.query);
      const byDomain = await contactsByCompanyDomain(ctx, req.user);
      const tenantId = tenant(req.user.id);
      // Ohne Notizen und Angaben – hier zählt nur, ob es welche gibt
      const profiles = new Map(
        (
          db
            .prepare(
              `SELECT domain, name, (trim(notes, ' ' || char(9, 10, 13)) <> '' OR facts_json <> '[]') AS filled
               FROM company_profiles WHERE tenant_id = ? ORDER BY updated_at DESC LIMIT ?`,
            )
            .all(tenantId, MAX_PROFILES) as { domain: string; name: string | null; filled: number }[]
        ).map((r) => [r.domain, r]),
      );
      const marks = new Map((db.prepare('SELECT domain, favorite, viewed_at FROM company_user_marks WHERE user_id = ?').all(req.user.id) as MarkRow[]).map((r) => [r.domain, r]));

      const domains = new Set<string>([...byDomain.keys(), ...marks.keys()]);
      for (const [d, p] of profiles) if (p.filled || p.name) domains.add(d);

      const term = normalizeName(q.q ?? '');
      const out: CompanySummary[] = [];
      for (const d of domains) {
        if (!domainMatchable(d, req.user.email)) continue;
        const contacts = byDomain.get(d) ?? [];
        const p = profiles.get(d);
        const m = marks.get(d);
        const name = p?.name?.trim() || commonCompanyName(contacts) || d;
        if (term && !normalizeName(name).includes(term) && !d.includes(term)) continue;
        out.push({
          domain: d,
          name,
          contactCount: uniqueContacts(contacts).length,
          favorite: !!m?.favorite,
          lastViewedAt: m?.viewed_at ?? null,
          hasProfile: !!p?.filled,
        });
      }
      return out.sort((a, b) => Number(b.favorite) - Number(a.favorite) || a.name.localeCompare(b.name, 'de', { sensitivity: 'base' })).slice(0, MAX_LIST);
    });

    /** Zuletzt geöffnete Firmen (neueste zuerst) */
    app.get('/recent', async (req): Promise<string[]> => {
      return (
        db.prepare('SELECT domain FROM company_user_marks WHERE user_id = ? AND viewed_at IS NOT NULL ORDER BY viewed_at DESC LIMIT ?').all(req.user.id, 10) as { domain: string }[]
      ).map((r) => r.domain);
    });

    app.get<{ Params: { domain: string }; Querystring: { view?: string } }>('/:domain', async (req): Promise<CompanyDetail> => {
      const domain = normalizeCompanyDomain(req.params.domain);
      if (!domainMatchable(domain, req.user.email)) throw new BadRequestError('Für Freemail-Adressen und die eigene Domain gibt es keine Firmenseite');
      const byDomain = await contactsByCompanyDomain(ctx, req.user);
      const contacts = uniqueContacts(byDomain.get(domain) ?? []);
      const profile = toProfile(profileRow(tenant(req.user.id), domain));
      // Aufruf merken (Liste „Zuletzt geöffnet“), ältere Aufrufe über die Höchstzahl hinaus vergessen
      if (req.query.view === '1') {
        db.transaction(() => {
          db.prepare(
            `INSERT INTO company_user_marks (user_id, domain, viewed_at) VALUES (?, ?, ${NOW})
             ON CONFLICT(user_id, domain) DO UPDATE SET viewed_at = excluded.viewed_at`,
          ).run(req.user.id, domain);
          db.prepare(
            `DELETE FROM company_user_marks WHERE user_id = @u AND favorite = 0 AND domain NOT IN (
               SELECT domain FROM company_user_marks WHERE user_id = @u AND viewed_at IS NOT NULL ORDER BY viewed_at DESC LIMIT @n)`,
          ).run({ u: req.user.id, n: MAX_RECENT });
        })();
      }
      const fromContacts = commonCompanyName(contacts);
      const list: CompanyContact[] = contacts.slice(0, MAX_CONTACTS).map((c) => ({
        accountId: c.accountId,
        addressBookId: c.addressBookId,
        id: c.id,
        name: contactName(c),
        jobTitle: c.jobTitle?.trim() || null,
        department: c.department?.trim() || null,
        emails: c.emails.map((e) => e.address).filter((a) => a.toLowerCase().endsWith(`@${domain}`)),
        phones: c.phones,
      }));
      list.sort((a, b) => a.name.localeCompare(b.name, 'de', { sensitivity: 'base' }));
      return {
        domain,
        name: profile.name?.trim() || fromContacts || domain,
        contactName: fromContacts,
        favorite: !!mark(req.user.id, domain)?.favorite,
        profile,
        contacts: list,
      };
    });

    /** Gemeinsame Notizen und Angaben (für alle im Mandanten) */
    app.put<{ Params: { domain: string } }>('/:domain/profile', async (req): Promise<CompanyProfile> => {
      const domain = normalizeCompanyDomain(req.params.domain);
      if (!domainMatchable(domain, req.user.email)) throw new BadRequestError('Für diese Domain gibt es keine Firmenseite');
      const b = parse(profileSchema, req.body);
      const tenantId = tenant(req.user.id);
      const facts = b.facts.filter((f) => f.label);
      if (!profileRow(tenantId, domain)) {
        const { n } = db.prepare('SELECT COUNT(*) AS n FROM company_profiles WHERE tenant_id = ?').get(tenantId) as { n: number };
        if (n >= MAX_PROFILES) throw new BadRequestError(`Es sind höchstens ${MAX_PROFILES} Firmenseiten möglich`);
      }
      db.prepare(
        `INSERT INTO company_profiles (tenant_id, domain, name, notes, facts_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ${NOW})
         ON CONFLICT(tenant_id, domain) DO UPDATE SET name = excluded.name, notes = excluded.notes, facts_json = excluded.facts_json,
           updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      ).run(tenantId, domain, b.name?.trim() || null, b.notes, JSON.stringify(facts), req.user.id);
      audit.log('companies.profile_updated', { req, details: { domain, facts: facts.length, notes: b.notes.length } });
      return toProfile(profileRow(tenantId, domain));
    });

    app.put<{ Params: { domain: string } }>('/:domain/favorite', async (req) => {
      const domain = normalizeCompanyDomain(req.params.domain);
      const b = parse(z.object({ favorite: z.boolean() }), req.body);
      db.prepare(
        `INSERT INTO company_user_marks (user_id, domain, favorite) VALUES (?, ?, ?)
         ON CONFLICT(user_id, domain) DO UPDATE SET favorite = excluded.favorite`,
      ).run(req.user.id, domain, b.favorite ? 1 : 0);
      return { ok: true };
    });
  },
});
