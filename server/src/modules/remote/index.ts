/**
 * Fernwartung mit AnyDesk: Geräte je Firma (AnyDesk-ID bzw. Alias, für alle im Mandanten), Verbinden per Klick
 * (öffnet anydesk:<ID> beim Benutzer) und eigene Sitzungen mit Beginn/Ende – im Zeitstrahl der Firma und als
 * Vorschlag im Tagesabschluss der Zeiterfassung.
 *
 * AnyDesk selbst wird nicht angesprochen (keine API, keine Lizenz nötig): Das Ende einer Sitzung setzt der Benutzer
 * in Tellr; offene Sitzungen enden spätestens nach MAX_SESSION_HOURS.
 *
 * Abschalten: TELLR_DISABLED_MODULES=remote
 */
import { z } from 'zod';
import { REMOTE_MAX_DEVICES, normalizeAnydeskId, type RemoteDevice, type RemoteSession, type RemoteSessionStart } from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { uuid } from '../../core/crypto.js';
import { BadRequestError, NotFoundError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import { tenantOf } from '../../core/tenants.js';
import { parse } from '../../routes/util.js';
import { normalizeCompanyDomain } from '../companies/index.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
/** Nicht beendete Sitzungen gelten danach als beendet (Ende = Beginn + Höchstdauer) */
const MAX_SESSION_HOURS = 8;
const MAX_SESSIONS_KEPT = 5000;

const migrations = [
  {
    id: 'remote-001',
    sql: `
      CREATE TABLE remote_devices (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        label TEXT NOT NULL,
        anydesk_id TEXT NOT NULL,
        contact_email TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX remote_devices_domain ON remote_devices(tenant_id, domain);
      CREATE TABLE remote_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        device_id TEXT REFERENCES remote_devices(id) ON DELETE SET NULL,
        domain TEXT NOT NULL,
        company_name TEXT,
        label TEXT NOT NULL,
        anydesk_id TEXT NOT NULL,
        started_at TEXT NOT NULL DEFAULT (${NOW}),
        ended_at TEXT
      );
      CREATE INDEX remote_sessions_user ON remote_sessions(user_id, started_at);
    `,
  },
];

interface DeviceRow {
  id: string;
  tenant_id: string;
  domain: string;
  label: string;
  anydesk_id: string;
  contact_email: string | null;
  notes: string;
  created_at: string;
  last_session_at?: string | null;
}

interface SessionRow {
  id: string;
  user_id: string;
  device_id: string | null;
  domain: string;
  company_name: string | null;
  label: string;
  anydesk_id: string;
  started_at: string;
  ended_at: string | null;
}

const toDevice = (r: DeviceRow): RemoteDevice => ({
  id: r.id,
  domain: r.domain,
  label: r.label,
  anydeskId: r.anydesk_id,
  contactEmail: r.contact_email,
  notes: r.notes,
  createdAt: r.created_at,
  lastSessionAt: r.last_session_at ?? null,
});

const capEnd = (startedAt: string) => new Date(Date.parse(startedAt) + MAX_SESSION_HOURS * 3_600_000).toISOString();

/** Ende einer Sitzung (offen und über der Höchstdauer → gedeckelt) */
function effectiveEnd(r: SessionRow): string | null {
  if (r.ended_at) return r.ended_at;
  return Date.now() - Date.parse(r.started_at) > MAX_SESSION_HOURS * 3_600_000 ? capEnd(r.started_at) : null;
}

const toSession = (r: SessionRow): RemoteSession => ({
  id: r.id,
  deviceId: r.device_id,
  domain: r.domain,
  companyName: r.company_name,
  label: r.label,
  anydeskId: r.anydesk_id,
  startedAt: r.started_at,
  endedAt: effectiveEnd(r),
});

const deviceInput = z.object({
  domain: z.string().min(1).max(253),
  label: z.string().trim().min(1, 'Bitte eine Bezeichnung angeben').max(120),
  anydeskId: z.string().trim().min(1).max(130),
  contactEmail: z.string().trim().toLowerCase().email().max(254).nullish().or(z.literal('')),
  notes: z.string().max(2000).default(''),
});

const anydeskUrl = (id: string) => `anydesk:${id}`;

export default defineModule({
  id: 'remote',
  name: 'Fernwartung',
  description: 'AnyDesk-Geräte je Firma, Verbinden per Klick, Sitzungen im Verlauf und im Tagesabschluss der Zeiterfassung',
  features: ['remote'],
  migrations,

  init(ctx) {
    const db = ctx.db;
    // Verlauf: eigene Sitzungen bei der Firma (auch bei einer Person über deren Firmen-Domain)
    ctx.hooks.timelineSources.push({
      id: 'remote',
      label: 'Fernwartung',
      type: 'remote',
      async fetch(userId, q) {
        if (!q.companyDomain) return [];
        const rows = db
          .prepare('SELECT * FROM remote_sessions WHERE user_id = ? AND domain = ? AND started_at >= ? AND started_at < ? ORDER BY started_at DESC LIMIT ?')
          .all(userId, q.companyDomain, q.from, q.to, q.limit) as SessionRow[];
        return rows.map((r) => {
          const end = effectiveEnd(r);
          const minutes = end ? Math.max(1, Math.round((Date.parse(end) - Date.parse(r.started_at)) / 60_000)) : null;
          return {
            id: r.id,
            type: 'remote' as const,
            at: r.started_at,
            end,
            title: `Fernwartung: ${r.label}`,
            subtitle: [`AnyDesk ${r.anydesk_id}`, minutes ? `${minutes} min` : 'läuft'].join(' · '),
            open: !end,
            link: `/companies/${encodeURIComponent(r.domain)}`,
          };
        });
      },
    });
    // Tagesabschluss: beendete Sitzungen ab einer Minute
    ctx.hooks.timeSuggestionSources.push({
      id: 'remote',
      label: 'Fernwartung',
      available: (userId) => !!db.prepare('SELECT 1 FROM remote_sessions WHERE user_id = ? LIMIT 1').get(userId),
      async suggest(userId, range) {
        const rows = db
          .prepare('SELECT * FROM remote_sessions WHERE user_id = ? AND started_at >= ? AND started_at < ? ORDER BY started_at')
          .all(userId, range.from, range.to) as SessionRow[];
        return rows.flatMap((r) => {
          const end = effectiveEnd(r);
          if (!end || Date.parse(end) - Date.parse(r.started_at) < 60_000) return [];
          const who = r.company_name || r.domain;
          const title = `Fernwartung bei ${who}`;
          return [
            {
              id: r.id,
              title,
              description: `${title} (${r.label})`,
              begin: r.started_at,
              end,
              hint: `${r.label} · AnyDesk ${r.anydesk_id}`,
              link: { type: 'remote', id: r.id, seriesId: r.domain, label: title },
            },
          ];
        });
      },
    });
  },

  routes(app, ctx) {
    const db = ctx.db;
    const tenant = (userId: string) => tenantOf(userId) ?? 'default';

    const deviceOf = (userId: string, id: string) => {
      const r = db.prepare('SELECT * FROM remote_devices WHERE id = ? AND tenant_id = ?').get(id, tenant(userId)) as DeviceRow | undefined;
      if (!r) throw new NotFoundError('Gerät');
      return r;
    };

    const cleanInput = (b: z.infer<typeof deviceInput>) => {
      const anydeskId = normalizeAnydeskId(b.anydeskId);
      if (!anydeskId) throw new BadRequestError('Ungültige AnyDesk-Adresse – erwartet wird die ID (Ziffern) oder ein Alias wie name@ad');
      return { domain: normalizeCompanyDomain(b.domain), label: b.label, anydeskId, contactEmail: b.contactEmail || null, notes: b.notes };
    };

    /** Geräte einer Firma (domain) bzw. einer Person (email: ihre Geräte zuerst, dann die übrigen ihrer Firma) */
    app.get('/devices', async (req): Promise<RemoteDevice[]> => {
      const q = parse(z.object({ domain: z.string().min(1).max(253), email: z.string().max(254).optional() }), req.query);
      const domain = normalizeCompanyDomain(q.domain);
      const rows = db
        .prepare(
          `SELECT d.*, (SELECT MAX(s.started_at) FROM remote_sessions s WHERE s.device_id = d.id AND s.user_id = ?) AS last_session_at
           FROM remote_devices d WHERE d.tenant_id = ? AND d.domain = ? ORDER BY d.label COLLATE NOCASE`,
        )
        .all(req.user.id, tenant(req.user.id), domain) as DeviceRow[];
      const email = q.email?.trim().toLowerCase();
      if (email) rows.sort((a, b) => Number(b.contact_email === email) - Number(a.contact_email === email));
      return rows.map(toDevice);
    });

    app.post('/devices', async (req): Promise<RemoteDevice> => {
      const v = cleanInput(parse(deviceInput, req.body));
      const t = tenant(req.user.id);
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM remote_devices WHERE tenant_id = ? AND domain = ?').get(t, v.domain) as { n: number };
      if (n >= REMOTE_MAX_DEVICES) throw new BadRequestError(`Höchstens ${REMOTE_MAX_DEVICES} Geräte je Firma`);
      const id = uuid();
      db.prepare('INSERT INTO remote_devices (id, tenant_id, domain, label, anydesk_id, contact_email, notes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id,
        t,
        v.domain,
        v.label,
        v.anydeskId,
        v.contactEmail,
        v.notes,
        req.user.id,
      );
      audit.log('remote.device_created', { req, details: { id, domain: v.domain, label: v.label } });
      return toDevice(deviceOf(req.user.id, id));
    });

    app.put<{ Params: { id: string } }>('/devices/:id', async (req): Promise<RemoteDevice> => {
      const old = deviceOf(req.user.id, req.params.id);
      const v = cleanInput(parse(deviceInput, req.body));
      db.prepare('UPDATE remote_devices SET domain = ?, label = ?, anydesk_id = ?, contact_email = ?, notes = ? WHERE id = ?').run(
        v.domain,
        v.label,
        v.anydeskId,
        v.contactEmail,
        v.notes,
        old.id,
      );
      audit.log('remote.device_updated', { req, details: { id: old.id, domain: v.domain, label: v.label, idChanged: old.anydesk_id !== v.anydeskId } });
      return toDevice(deviceOf(req.user.id, old.id));
    });

    app.delete<{ Params: { id: string } }>('/devices/:id', async (req) => {
      const old = deviceOf(req.user.id, req.params.id);
      db.prepare('DELETE FROM remote_devices WHERE id = ?').run(old.id);
      audit.log('remote.device_deleted', { req, details: { id: old.id, domain: old.domain, label: old.label } });
      return { ok: true };
    });

    /* ───────────── Sitzungen (je Benutzer) ───────────── */

    /** Verbinden: laufende eigene Sitzung beenden, neue beginnen, Adresse für AnyDesk zurück */
    app.post('/sessions', async (req): Promise<RemoteSessionStart> => {
      const b = parse(z.object({ deviceId: z.string().max(100), companyName: z.string().trim().max(200).nullish() }), req.body);
      const d = deviceOf(req.user.id, b.deviceId);
      const id = uuid();
      db.transaction(() => {
        db.prepare(`UPDATE remote_sessions SET ended_at = ${NOW} WHERE user_id = ? AND ended_at IS NULL`).run(req.user.id);
        db.prepare('INSERT INTO remote_sessions (id, user_id, device_id, domain, company_name, label, anydesk_id) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          id,
          req.user.id,
          d.id,
          d.domain,
          b.companyName || null,
          d.label,
          d.anydesk_id,
        );
        // Alte Sitzungen nicht unbegrenzt aufheben
        db.prepare(
          `DELETE FROM remote_sessions WHERE user_id = @u AND id NOT IN (SELECT id FROM remote_sessions WHERE user_id = @u ORDER BY started_at DESC LIMIT @n)`,
        ).run({ u: req.user.id, n: MAX_SESSIONS_KEPT });
      })();
      const row = db.prepare('SELECT * FROM remote_sessions WHERE id = ?').get(id) as SessionRow;
      return { session: toSession(row), url: anydeskUrl(d.anydesk_id) };
    });

    /** Laufende eigene Sitzung (oder null) */
    app.get('/sessions/active', async (req): Promise<RemoteSession | null> => {
      const r = db.prepare('SELECT * FROM remote_sessions WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1').get(req.user.id) as SessionRow | undefined;
      if (!r) return null;
      const s = toSession(r);
      if (s.endedAt) {
        // Über der Höchstdauer: als beendet speichern
        db.prepare('UPDATE remote_sessions SET ended_at = ? WHERE id = ?').run(s.endedAt, r.id);
        return null;
      }
      return s;
    });

    /** Eigene Sitzungen einer Firma (neueste zuerst) */
    app.get('/sessions', async (req): Promise<RemoteSession[]> => {
      const q = parse(z.object({ domain: z.string().min(1).max(253), limit: z.coerce.number().int().min(1).max(100).default(10) }), req.query);
      const rows = db
        .prepare('SELECT * FROM remote_sessions WHERE user_id = ? AND domain = ? ORDER BY started_at DESC LIMIT ?')
        .all(req.user.id, normalizeCompanyDomain(q.domain), q.limit) as SessionRow[];
      return rows.map(toSession);
    });

    app.post<{ Params: { id: string } }>('/sessions/:id/end', async (req): Promise<RemoteSession> => {
      const r = db.prepare('SELECT * FROM remote_sessions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id) as SessionRow | undefined;
      if (!r) throw new NotFoundError('Sitzung');
      if (!r.ended_at) {
        const end = toSession(r).endedAt ?? new Date().toISOString();
        db.prepare('UPDATE remote_sessions SET ended_at = ? WHERE id = ?').run(end, r.id);
      }
      return toSession(db.prepare('SELECT * FROM remote_sessions WHERE id = ?').get(r.id) as SessionRow);
    });

    app.delete<{ Params: { id: string } }>('/sessions/:id', async (req) => {
      db.prepare('DELETE FROM remote_sessions WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
      return { ok: true };
    });
  },
});
