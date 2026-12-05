import type { FastifyRequest } from 'fastify';
import type { AuditEntry } from '@tellr/shared';
import { getDb } from './db.js';

/** Ganzzahl in [min, max] – negative LIMIT-Werte hießen in SQLite „unbegrenzt“ */
const clampInt = (v: number | undefined, fallback: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number.isFinite(v) ? Math.trunc(v!) : fallback));

/**
 * Audit-Log für sicherheitsrelevante Vorgänge (Login, 2FA, Admin-Aktionen,
 * API-Tokens, Konten). Einsehbar im Admin-Bereich.
 */
/** Details ca. 4 KB (Einträge bleiben ein Jahr – Freitexte aus Anfragen sollen das Log nicht aufblähen) */
const MAX_DETAILS = 4096;
// Der Ausschnitt wird erneut als JSON-String kodiert (Escapes) – daher nur die Hälfte übernehmen, damit es bei ≤ ~4 KB bleibt
const clipDetails = (json: string) => (json.length <= MAX_DETAILS ? json : JSON.stringify({ truncated: true, start: json.slice(0, MAX_DETAILS / 2) }));

export const audit = {
  log(action: string, opts: { req?: FastifyRequest; actorId?: string | null; userId?: string | null; details?: Record<string, unknown> } = {}) {
    try {
      const actor = opts.actorId !== undefined ? opts.actorId : ((opts.req as { user?: { id: string } } | undefined)?.user?.id ?? null);
      const target = opts.userId ?? actor;
      // Mandant zum Zeitpunkt: der betroffenen Person (ohne Zielperson: der handelnden). Betrifft es einen Super-Admin
      // (auch Super-Admin-Aktionen ohne Zielperson), bleibt der Mandant leer → nur für Super-Admins sichtbar.
      const t = target
        ? (getDb().prepare('SELECT is_admin, tenant_id FROM users WHERE id = ?').get(target) as { is_admin: number; tenant_id: string } | undefined)
        : undefined;
      const tenantId = t && !t.is_admin ? t.tenant_id : null;
      getDb()
        .prepare('INSERT INTO audit_log (action, actor_id, user_id, ip, details_json, tenant_id) VALUES (?, ?, ?, ?, ?, ?)')
        .run(action, actor, target, opts.req?.ip ?? null, opts.details ? clipDetails(JSON.stringify(opts.details)) : null, tenantId);
    } catch {
      /* Audit darf nie den eigentlichen Vorgang verhindern */
    }
  },

  /** tenantId: nur Einträge, die beim Schreiben diesem Mandanten zugeordnet wurden (siehe log) */
  list(q: { limit?: number; offset?: number; userId?: string; action?: string; tenantId?: string } = {}): { items: AuditEntry[]; total: number } {
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.tenantId) {
      where.push('a.tenant_id = ?');
      args.push(q.tenantId);
    }
    if (q.userId) {
      where.push('(a.user_id = ? OR a.actor_id = ?)');
      args.push(q.userId, q.userId);
    }
    if (q.action) {
      where.push('a.action LIKE ?');
      args.push(`${q.action}%`);
    }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (getDb().prepare(`SELECT COUNT(*) AS n FROM audit_log a ${w}`).get(...args) as { n: number }).n;
    const rows = getDb()
      .prepare(
        `SELECT a.*, ua.email AS actor_email, uu.email AS user_email FROM audit_log a
         LEFT JOIN users ua ON ua.id = a.actor_id LEFT JOIN users uu ON uu.id = a.user_id
         ${w} ORDER BY a.id DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, clampInt(q.limit, 100, 1, 1000), clampInt(q.offset, 0, 0, Number.MAX_SAFE_INTEGER)) as {
      id: number;
      created_at: string;
      action: string;
      actor_id: string | null;
      actor_email: string | null;
      user_id: string | null;
      user_email: string | null;
      ip: string | null;
      details_json: string | null;
    }[];
    return {
      total,
      items: rows.map((r) => ({
        id: r.id,
        createdAt: r.created_at,
        action: r.action,
        actorId: r.actor_id,
        actorEmail: r.actor_email,
        userId: r.user_id,
        userEmail: r.user_email,
        ip: r.ip,
        details: r.details_json ? JSON.parse(r.details_json) : null,
      })),
    };
  },

  /** Einträge älter als n Tage entfernen */
  prune(days = 365) {
    getDb().prepare(`DELETE FROM audit_log WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`).run(`-${days} days`);
  },
};
