/**
 * Sichere Links: Zugangsdaten, Passwörter, WLAN-Schlüssel u. Ä. per Einmal-Link weitergeben.
 *
 *  - Der Browser des Absenders verschlüsselt (AES-256-GCM); der Schlüssel steht nur im Fragment des Links (#…) und
 *    erreicht den Server nie. Optional zusätzlich mit Passphrase (PBKDF2), die der Empfänger getrennt erhält.
 *  - Der Server speichert nur Chiffrat, Nonce und Salz. Nach dem letzten erlaubten Abruf, nach Ablauf oder beim
 *    Widerrufen wird das Chiffrat gelöscht; die Angaben bleiben für die Übersicht des Absenders (90 Tage).
 *  - Öffentliche Routen /api/secrets/public/… (ohne Anmeldung, je Netz begrenzt): Angaben ansehen verbraucht nichts,
 *    erst „Anzeigen“ (POST) zählt einen Abruf – Linkvorschauen von Chatprogrammen verbrauchen den Link also nicht.
 *  - Der Absender erfährt jeden Abruf (Echtzeit + Push).
 *
 * Abschalten: TELLR_DISABLED_MODULES=secrets
 */
import { z } from 'zod';
import {
  SECRET_MAX_CIPHERTEXT,
  SECRET_MAX_HOURS,
  SECRET_MAX_VIEWS,
  type SecretLinkInfo,
  type SecretLinkPayload,
  type SecretLinkPublicMeta,
  type SecretLinkStatus,
} from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { randomId } from '../../core/crypto.js';
import { BadRequestError, NotFoundError } from '../../core/errors.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { parse } from '../../routes/util.js';
import { pushStore } from '../notifications/push.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
/** Angaben abgelaufener/verbrauchter Links so lange aufheben */
const KEEP_DAYS = 90;
const MAX_ACTIVE_PER_USER = 500;

const B64URL = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9_-]{22}$/;

const migrations = [
  {
    id: 'secrets-001',
    sql: `
      CREATE TABLE secret_links (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL DEFAULT '',
        ciphertext TEXT,
        iv TEXT NOT NULL,
        salt TEXT,
        max_views INTEGER NOT NULL DEFAULT 1,
        views INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        expires_at TEXT NOT NULL,
        last_opened_at TEXT,
        revoked_at TEXT
      );
      CREATE INDEX secret_links_user ON secret_links(user_id, created_at);
      CREATE INDEX secret_links_expires ON secret_links(expires_at);
    `,
  },
];

interface Row {
  id: string;
  user_id: string;
  label: string;
  ciphertext: string | null;
  iv: string;
  salt: string | null;
  max_views: number;
  views: number;
  created_at: string;
  expires_at: string;
  last_opened_at: string | null;
  revoked_at: string | null;
}

const linkUrl = (id: string) => `${config.linkUrl}/s/${id}`;

function status(r: Row): SecretLinkStatus {
  if (r.revoked_at) return 'revoked';
  if (r.views >= r.max_views) return 'used';
  if (Date.parse(r.expires_at) <= Date.now() || !r.ciphertext) return 'expired';
  return 'active';
}

const toInfo = (r: Row): SecretLinkInfo => ({
  id: r.id,
  label: r.label,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  maxViews: r.max_views,
  views: r.views,
  lastOpenedAt: r.last_opened_at,
  status: status(r),
  url: linkUrl(r.id),
});

const createSchema = z.object({
  ciphertext: z.string().min(16).max(SECRET_MAX_CIPHERTEXT).regex(B64URL),
  iv: z.string().min(16).max(24).regex(B64URL),
  salt: z.string().min(16).max(64).regex(B64URL).nullable(),
  label: z.string().trim().max(120).default(''),
  expiresInHours: z.number().int().min(1).max(SECRET_MAX_HOURS),
  maxViews: z.number().int().min(1).max(SECRET_MAX_VIEWS),
});

/** Abgelaufene Chiffrate löschen, alte Angaben vergessen */
function cleanup(ctx: ModuleContext) {
  const db = ctx.db;
  db.prepare(`UPDATE secret_links SET ciphertext = NULL WHERE ciphertext IS NOT NULL AND expires_at <= ${NOW}`).run();
  db.prepare(`DELETE FROM secret_links WHERE expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now', '-${KEEP_DAYS} days')`).run();
}

const pub = (max: number, timeWindow: string) => ({ config: { public: true, external: true, rateLimit: { max, timeWindow, keyGenerator: byNet } } });

export default defineModule({
  id: 'secrets',
  name: 'Sichere Links',
  description: 'Zugangsdaten per verschlüsseltem Einmal-Link weitergeben – der Server kennt den Inhalt nicht',
  features: ['secrets'],
  migrations,

  init(ctx) {
    cleanup(ctx);
    setInterval(() => cleanup(ctx), 60 * 60_000).unref();
  },

  routes(app, ctx) {
    const db = ctx.db;
    const row = (id: string) => (ID.test(id) ? (db.prepare('SELECT * FROM secret_links WHERE id = ?').get(id) as Row | undefined) : undefined);

    /* ───────────── Eigene Links ───────────── */

    app.get('/', async (req): Promise<SecretLinkInfo[]> => {
      const rows = db.prepare('SELECT * FROM secret_links WHERE user_id = ? ORDER BY created_at DESC LIMIT 200').all(req.user.id) as Row[];
      return rows.map(toInfo);
    });

    app.post('/', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<SecretLinkInfo> => {
      const b = parse(createSchema, req.body);
      const { n } = db
        .prepare(`SELECT COUNT(*) AS n FROM secret_links WHERE user_id = ? AND ciphertext IS NOT NULL AND expires_at > ${NOW}`)
        .get(req.user.id) as { n: number };
      if (n >= MAX_ACTIVE_PER_USER) throw new BadRequestError(`Höchstens ${MAX_ACTIVE_PER_USER} aktive Links – bitte alte widerrufen`);
      const id = randomId(16);
      const expires = new Date(Date.now() + b.expiresInHours * 3_600_000).toISOString();
      db.prepare('INSERT INTO secret_links (id, user_id, label, ciphertext, iv, salt, max_views, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
        id,
        req.user.id,
        b.label,
        b.ciphertext,
        b.iv,
        b.salt,
        b.maxViews,
        expires,
      );
      audit.log('secrets.created', { req, details: { id, maxViews: b.maxViews, hours: b.expiresInHours, passphrase: !!b.salt } });
      return toInfo(row(id)!);
    });

    /** Widerrufen: Chiffrat sofort löschen */
    app.delete<{ Params: { id: string } }>('/:id', async (req) => {
      const r = row(req.params.id);
      if (!r || r.user_id !== req.user.id) throw new NotFoundError('Link');
      db.prepare(`UPDATE secret_links SET ciphertext = NULL, revoked_at = COALESCE(revoked_at, ${NOW}) WHERE id = ?`).run(r.id);
      audit.log('secrets.revoked', { req, details: { id: r.id } });
      return { ok: true };
    });

    /** Angaben ganz vergessen (nur nicht mehr aktive) */
    app.delete<{ Params: { id: string } }>('/:id/forget', async (req) => {
      const r = row(req.params.id);
      if (!r || r.user_id !== req.user.id) throw new NotFoundError('Link');
      if (status(r) === 'active') throw new BadRequestError('Aktive Links bitte zuerst widerrufen');
      db.prepare('DELETE FROM secret_links WHERE id = ?').run(r.id);
      return { ok: true };
    });

    /* ───────────── Öffentlich (Empfänger) ───────────── */

    const usable = (id: string) => {
      const r = row(id);
      // Einheitlich 404: unbekannt, abgelaufen, verbraucht, widerrufen
      if (!r || status(r) !== 'active') throw new NotFoundError('Link');
      return r;
    };

    app.get<{ Params: { id: string } }>('/public/:id', pub(60, '1 minute'), async (req): Promise<SecretLinkPublicMeta> => {
      const r = usable(req.params.id);
      const sender = db.prepare('SELECT name FROM users WHERE id = ?').get(r.user_id) as { name: string } | undefined;
      return { senderName: sender?.name || 'Tellr', hasPassphrase: !!r.salt, expiresAt: r.expires_at, remainingViews: r.max_views - r.views };
    });

    /** Abruf: zählt, löscht das Chiffrat beim letzten erlaubten Abruf und meldet den Abruf dem Absender */
    app.post<{ Params: { id: string } }>('/public/:id/open', pub(20, '10 minutes'), async (req): Promise<SecretLinkPayload> => {
      const result = db.transaction(() => {
        const r = usable(req.params.id);
        const views = r.views + 1;
        const last = views >= r.max_views;
        db.prepare(`UPDATE secret_links SET views = ?, last_opened_at = ${NOW}${last ? ', ciphertext = NULL' : ''} WHERE id = ?`).run(views, r.id);
        return { r, views };
      })();
      const { r, views } = result;
      ctx.bus.publish(r.user_id, { type: 'secret.opened', id: r.id, label: r.label, views, maxViews: r.max_views });
      if (ctx.registry.modules.some((m) => m.id === 'notifications') && pushStore.hasSubscriptions(r.user_id)) {
        void pushStore
          .send(r.user_id, {
            title: 'Sicherer Link abgerufen',
            body: `${r.label || 'Ohne Beschreibung'} – Abruf ${views} von ${r.max_views}`,
            url: '/settings/secrets',
            tag: `secret-${r.id}`,
          })
          .catch((err) => ctx.log.debug({ err }, 'Push für sicheren Link fehlgeschlagen'));
      }
      audit.log('secrets.opened', { userId: r.user_id, details: { id: r.id, views } });
      return { ciphertext: r.ciphertext!, iv: r.iv, salt: r.salt, remainingViews: r.max_views - views };
    });
  },
});
