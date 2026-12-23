/**
 * OpenPGP-Modul (neben S/MIME):
 *  - Versand: PGP/MIME signieren und/oder verschlüsseln (Hook rawSend, fail-closed über MailService)
 *  - Empfang: PGP/MIME und Inline-PGP entschlüsseln bzw. Signaturen prüfen (Hook messageView), Anhänge
 *    entschlüsselter Nachrichten als „pgp:…“
 *  - Eigene Schlüssel erzeugen oder importieren, Schlüssel von Empfängern importieren bzw. per WKD
 *    (beim Versand automatisch) oder keys.openpgp.org (auf Wunsch) suchen, Schlüssel aus Mail-Anhängen übernehmen
 *
 * Abschalten: TELLR_DISABLED_MODULES=pgp
 */
import * as openpgp from 'openpgp';
import { z } from 'zod';
import type { PgpLookupResult } from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { BadRequestError } from '../../core/errors.js';
import { parseRawMessage, type ParsedAttachment } from '../../core/mime.js';
import { defineModule } from '../../core/module.js';
import type { BinaryContent, MailProvider } from '../../core/providers.js';
import { parse } from '../../routes/util.js';
import { lookupKeyserver, lookupWkd } from './lookup.js';
import { looksLikePgp, pgpTransform, processIncoming, processInline } from './ops.js';
import { emailsOf, migrations, pgpStore, usable } from './store.js';

/* ───────────── Zwischenspeicher für Anhänge entschlüsselter Nachrichten ───────────── */

const MAX_CACHE_BYTES = 64 * 1024 * 1024;
const cache = new Map<string, { atts: ParsedAttachment[]; size: number }>();
let cacheBytes = 0;

function remember(key: string, atts: ParsedAttachment[]) {
  const size = atts.reduce((n, a) => n + a.content.length, 0);
  const old = cache.get(key);
  if (old) {
    cacheBytes -= old.size;
    cache.delete(key);
  }
  if (size > 25 * 1024 * 1024) return;
  cache.set(key, { atts, size });
  cacheBytes += size;
  while ((cacheBytes > MAX_CACHE_BYTES || cache.size > 50) && cache.size) {
    const [k, v] = cache.entries().next().value as [string, { size: number }];
    cache.delete(k);
    cacheBytes -= v.size;
  }
}

const cacheKey = (userId: string, accountId: string, folderId: string, messageId: string) => `${userId}|${accountId}|${folderId}|${messageId}`;

const isSecurityPart = (a: ParsedAttachment) =>
  /application\/pgp-(signature|encrypted)/i.test(a.info.contentType) || ['signature.asc', 'encrypted.asc'].includes(a.info.filename.toLowerCase());

async function decode(userId: string, mail: MailProvider, folderId: string, messageId: string, from?: string) {
  const raw = await mail.getRawMessage(folderId, messageId);
  const r = await processIncoming(userId, raw, from);
  const parsed = await parseRawMessage(r.message);
  const attachments = parsed.attachments.filter((a) => !isSecurityPart(a)).map((a) => ({ ...a, info: { ...a.info, id: `pgp:${a.info.id}` } }));
  return { parsed, attachments, security: r.security, changed: r.changed };
}

/** Nutzbare Schlüssel einer Datei (höchstens 20), nur der öffentliche Teil */
async function usablePublic(keys: openpgp.Key[]): Promise<openpgp.Key[]> {
  const out: openpgp.Key[] = [];
  for (const k of keys.slice(0, 20)) if (await usable(k)) out.push(k.isPrivate() ? k.toPublic() : k);
  return out;
}

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const generateSchema = z.object({ email: z.string().trim().toLowerCase().email().max(254), name: z.string().trim().max(200).optional() });
const importSchema = z.object({ armored: z.string().min(50).max(200_000), passphrase: z.string().max(1000).optional() });
/** Fingerabdrücke, deren Übernahme anstelle eines anderen Schlüssels die Person bestätigt hat */
const confirmedSchema = z.array(z.string().max(100)).max(100).default([]);
const contactImportSchema = z.object({ armored: z.string().min(50).max(500_000), email: z.string().trim().toLowerCase().email().max(254).optional(), confirmed: confirmedSchema });

export default defineModule({
  id: 'pgp',
  name: 'OpenPGP',
  description: 'Mails mit PGP signieren und verschlüsseln, PGP-Nachrichten lesen und prüfen',
  features: ['pgp'],
  migrations,

  init(ctx) {
    /* Anzeige: PGP/MIME und Inline-PGP */
    ctx.hooks.messageView.push(async (vctx, msg) => {
      const ct = msg.headers?.['content-type'] ?? '';
      if (!looksLikePgp(ct, msg.text ?? msg.html, msg.attachments)) return msg;
      try {
        const pgpMime = /multipart\/(encrypted|signed)/i.test(ct) || msg.attachments.some((a) => /pgp-(encrypted|signature)/i.test(a.contentType));
        if (pgpMime) {
          const { parsed, attachments, security, changed } = await decode(vctx.userId, vctx.mail, vctx.folderId, msg.id, msg.from?.address);
          if (!changed) return { ...msg, security };
          remember(cacheKey(vctx.userId, vctx.accountId, vctx.folderId, msg.id), attachments);
          return {
            ...msg,
            html: parsed.detail.html,
            text: parsed.detail.text,
            preview: parsed.detail.preview,
            attachments: attachments.map((a) => a.info),
            hasAttachments: attachments.some((a) => !a.info.inline),
            security,
          };
        }
        // Inline-PGP: Klartext entschlüsseln bzw. prüfen; HTML-Fassung aus dem Text (eingebettete Blöcke im HTML
        // wären nach dem Entschlüsseln ungefiltert)
        const source = msg.text ?? '';
        const r = await processInline(vctx.userId, source, msg.from?.address, msg.attachments.length > 0);
        if (!r) return msg;
        return { ...msg, text: r.text, html: `<pre style="white-space:pre-wrap;font-family:inherit">${escapeHtml(r.text)}</pre>`, security: r.security };
      } catch (err) {
        ctx.log.warn({ err }, 'PGP-Verarbeitung fehlgeschlagen');
        return { ...msg, security: { scheme: 'pgp' as const, error: `PGP-Verarbeitung fehlgeschlagen${err instanceof BadRequestError ? `: ${err.message}` : ''}` } };
      }
    });

    /* Anhänge entschlüsselter Nachrichten */
    ctx.hooks.attachmentResolvers.push(async (vctx, messageId, attachmentId): Promise<BinaryContent | undefined> => {
      if (!attachmentId.startsWith('pgp:')) return undefined;
      const key = cacheKey(vctx.userId, vctx.accountId, vctx.folderId, messageId);
      let atts = cache.get(key)?.atts;
      if (!atts) {
        const msg = await vctx.mail.getMessage(vctx.folderId, messageId);
        atts = (await decode(vctx.userId, vctx.mail, vctx.folderId, messageId, msg.from?.address)).attachments;
        remember(key, atts);
      }
      const a = atts.find((x) => x.info.id === attachmentId);
      if (!a) throw new BadRequestError('Anhang nicht gefunden');
      return { filename: a.info.filename, contentType: a.info.contentType, data: a.content };
    });

    /* Versand */
    ctx.hooks.rawSend.push({
      id: 'pgp',
      order: 15,
      applies: (m) => !!(m.pgp?.sign || m.pgp?.encrypt),
      transform: (c, raw) =>
        pgpTransform(c.userId, raw, {
          sign: !!c.message.pgp?.sign,
          encrypt: !!c.message.pgp?.encrypt,
          from: c.message.from.address,
          recipients: [...(c.message.to ?? []), ...(c.message.cc ?? [])].map((a) => a.address),
        }),
    });
  },

  routes(app, ctx) {
    /* ───────────── Eigene Schlüssel ───────────── */

    app.get('/keys', async (req) => pgpStore.list(req.user.id));

    /** Neues Schlüsselpaar (Curve25519) für eine eigene Adresse */
    app.post('/keys/generate', { config: { rateLimit: { max: 5, timeWindow: '1 minute' } } }, async (req) => {
      const b = parse(generateSchema, req.body);
      const own = new Set([req.user.email.toLowerCase(), ...ctx.accounts.withCapability(req.user.id, 'mail').map((a) => (a.email ?? '').toLowerCase())]);
      if (!own.has(b.email)) throw new BadRequestError('Schlüssel lassen sich nur für eigene Adressen (Konten) erzeugen');
      const { privateKey } = await openpgp.generateKey({ userIDs: [{ name: b.name || req.user.name, email: b.email }], format: 'object' });
      const info = await pgpStore.addPrivate(req.user.id, privateKey);
      audit.log('pgp.key_generated', { req, details: { fingerprint: info.fingerprint, email: b.email } });
      return info;
    });

    /** Privaten Schlüssel importieren (gesperrt → mit Passphrase entsperren; gespeichert wird er entsperrt) */
    app.post('/keys/import', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
      const b = parse(importSchema, req.body);
      let key: openpgp.PrivateKey;
      try {
        key = await openpgp.readPrivateKey({ armoredKey: b.armored });
      } catch {
        throw new BadRequestError('Kein privater PGP-Schlüssel (ASCII-armored, „-----BEGIN PGP PRIVATE KEY BLOCK-----“) erkannt');
      }
      if (!key.isDecrypted()) {
        if (!b.passphrase) throw new BadRequestError('Der Schlüssel ist mit einer Passphrase geschützt – bitte angeben');
        try {
          key = await openpgp.decryptKey({ privateKey: key, passphrase: b.passphrase });
        } catch {
          throw new BadRequestError('Passphrase falsch');
        }
      }
      const info = await pgpStore.addPrivate(req.user.id, key);
      audit.log('pgp.key_imported', { req, details: { fingerprint: info.fingerprint } });
      return info;
    });

    app.delete<{ Params: { id: string } }>('/keys/:id', async (req) => {
      pgpStore.delete(req.user.id, req.params.id);
      audit.log('pgp.key_deleted', { req, details: { id: req.params.id } });
      return { ok: true };
    });

    /** Öffentlichen Schlüssel herunterladen (zum Weitergeben, z. B. als Mail-Anhang) */
    app.get<{ Params: { id: string } }>('/keys/:id/public', async (req, reply) => {
      const k = pgpStore.publicArmored(req.user.id, req.params.id);
      return reply
        .header('Content-Type', 'application/pgp-keys; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="0x${k.fingerprint.slice(-16).toUpperCase()}.asc"`)
        .send(k.armored);
    });

    /* ───────────── Schlüssel von Empfängern ───────────── */

    app.get('/contacts', async (req) => pgpStore.contacts(req.user.id));

    app.post('/contacts', async (req) => {
      const b = parse(contactImportSchema, req.body);
      let keys: openpgp.Key[];
      try {
        keys = await openpgp.readKeys({ armoredKeys: b.armored });
      } catch {
        throw new BadRequestError('Kein öffentlicher PGP-Schlüssel („-----BEGIN PGP PUBLIC KEY BLOCK-----“) erkannt');
      }
      const saved = await pgpStore.saveContacts(req.user.id, await usablePublic(keys), 'import', b.email, b.confirmed);
      if (!saved.length) throw new BadRequestError('Kein nutzbarer Schlüssel (abgelaufen, widerrufen oder ohne passende Adresse)');
      return saved;
    });

    /** Schlüssel aus einem Mail-Anhang (application/pgp-keys bzw. .asc) übernehmen */
    app.post('/contacts/from-attachment', async (req) => {
      const b = parse(z.object({ accountId: z.string().max(200), folderId: z.string().max(2000), messageId: z.string().max(2000), attachmentId: z.string().max(2000), confirmed: confirmedSchema }), req.body);
      // Über die Anhang-Resolver (auch Anhänge entschlüsselter Nachrichten); prüft die Kontozugehörigkeit
      const file = await ctx.mail.getAttachment(req.user.id, b.accountId, b.folderId, b.messageId, b.attachmentId);
      if (file.data.length > 500_000) throw new BadRequestError('Anhang zu groß für einen Schlüssel');
      let keys: openpgp.Key[];
      try {
        const text = file.data.toString('utf8');
        keys = text.includes('-----BEGIN PGP') ? await openpgp.readKeys({ armoredKeys: text }) : await openpgp.readKeys({ binaryKeys: new Uint8Array(file.data) });
      } catch {
        throw new BadRequestError('Der Anhang enthält keinen PGP-Schlüssel');
      }
      // Nur für die Adresse des Absenders: Ein Schlüssel kann beliebige weitere Adressen nennen
      const from = (await ctx.accounts.require(req.user.id, b.accountId, 'mail').getMessage(b.folderId, b.messageId)).from?.address?.toLowerCase();
      if (!from) throw new BadRequestError('Die Nachricht hat keinen Absender – der Schlüssel lässt sich nicht zuordnen');
      const saved = await pgpStore.saveContacts(req.user.id, await usablePublic(keys), 'mail', from, b.confirmed);
      if (!saved.length) throw new BadRequestError(`Kein nutzbarer Schlüssel für ${from} im Anhang – Schlüssel anderer Personen bitte unter Einstellungen → PGP einfügen`);
      return saved;
    });

    app.delete<{ Params: { email: string } }>('/contacts/:email', async (req) => {
      pgpStore.deleteContact(req.user.id, req.params.email);
      return { ok: true };
    });

    /** Schlüssel suchen: WKD, auf Wunsch zusätzlich keys.openpgp.org – Treffer werden gespeichert */
    app.post('/lookup', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req): Promise<PgpLookupResult> => {
      const b = parse(z.object({ email: z.string().trim().toLowerCase().email().max(254), keyserver: z.boolean().default(false), confirmed: confirmedSchema }), req.body);
      const searched = ['Web Key Directory'];
      let key = await lookupWkd(b.email);
      let source: 'wkd' | 'keyserver' = 'wkd';
      if (!key && b.keyserver) {
        searched.push('keys.openpgp.org');
        key = await lookupKeyserver(b.email);
        source = 'keyserver';
      }
      if (!key) return { found: [], searched };
      return { found: await pgpStore.saveContacts(req.user.id, [key], source, b.email, b.confirmed), searched };
    });

    /**
     * Welche Empfänger haben einen Schlüssel? lookup: fehlende per WKD suchen → { "a@b.de": true, … }
     * POST, weil die Suche fremde Server abfragt und Schlüssel speichert – ein GET ließe sich per Bildverweis aus einer Mail auslösen.
     */
    app.post('/recipients', async (req) => {
      const b = parse(z.object({ emails: z.array(z.string().max(320)).max(500), lookup: z.boolean().optional() }), req.body);
      const out: Record<string, boolean> = {};
      const emails = b.emails.map((s) => s.trim().toLowerCase()).filter((e) => e.includes('@')).slice(0, 50);
      await Promise.all(
        emails.map(async (e) => {
          if (pgpStore.hasContact(req.user.id, e)) {
            out[e] = true;
            return;
          }
          if (b.lookup) {
            const key = await lookupWkd(e);
            if (key && emailsOf(key).includes(e)) {
              await pgpStore.saveContact(req.user.id, key, 'wkd', e).catch(() => undefined);
              out[e] = true;
              return;
            }
          }
          out[e] = false;
        }),
      );
      return out;
    });

    app.get<{ Querystring: { address?: string } }>('/can-sign', async (req) => ({
      canSign: !!(req.query.address && pgpStore.canSign(req.user.id, req.query.address)),
    }));
  },
});
