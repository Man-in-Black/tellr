import type { FastifyBaseLogger } from 'fastify';
import type { EmailAddress, MailIdentity, OutgoingMessage, ScheduledSend, SendResult } from '@tellr/shared';
import { getDb } from './db.js';
import { decryptJson, encryptJson, uuid } from './crypto.js';
import { AppError, BadRequestError, NotFoundError } from './errors.js';
import { buildMime, htmlToText } from './mime.js';
import { config } from '../config.js';
import { uploads } from './uploads.js';
import type { AccountService } from './accounts.js';
import type { EventBus } from './events.js';
import type { Hooks, RawSendTransformer } from './hooks.js';
import type { BinaryContent, ResolvedOutgoingMessage } from './providers.js';

interface ScheduledRow {
  id: string;
  user_id: string;
  account_id: string;
  payload_enc: string;
  subject: string;
  recipients_json: string;
  send_at: string;
  status: ScheduledSend['status'];
  error: string | null;
}

/**
 * Versand-Logik: Anhänge auflösen, Identität wählen, Rohversand bei S/MIME,
 * verzögerter Versand (Rückgängig/Später senden), Empfänger merken.
 */
/** Obergrenze der Rückgängig-Verzögerung beim Senden (Sekunden) */
const MAX_UNDO_SECONDS = 300;
/** Anhänge je Nachricht: Anzahl und Gesamtgröße (MB, mindestens 2× UPLOAD_MAX_MB) */
const MAX_ATTACHMENTS = 100;
const MAX_ATTACHMENT_TOTAL_MB = 100;

/**
 * Grenzen je Benutzer für offene Aufträge (geplant, in Arbeit, fehlgeschlagen – alle halten noch den Inhalt):
 * Anzahl und gespeicherte Größe (verschlüsselte Nutzlast inkl. eingebetteter contentBase64-Anhänge).
 */
const MAX_OPEN_JOBS = 100;
const MAX_OPEN_JOB_BYTES = 200 * 1024 * 1024;
/** Fällige Aufträge, deren Sendezeitpunkt länger zurückliegt (z. B. gesperrter Benutzer, Server lange aus), nicht mehr senden */
const STALE_AFTER_MS = 24 * 3600_000;
/** Erledigte, abgebrochene und fehlgeschlagene Aufträge so lange nach dem (letzten) Sendezeitpunkt löschen */
const KEEP_FINISHED_MS = 7 * 86_400_000;
/** Takt für das Aufräumen (Aufträge, abgelaufene entschlüsselte Uploads) */
const HOUSEKEEPING_MS = 10 * 60_000;
/** Nach „Rückgängig“/Bearbeiten bleiben die Anhänge für den wiederhergestellten Entwurf noch so lange erhalten */
const CANCEL_GRACE_MS = 2 * 3600_000;

const uploadIdsOf = (msg: Pick<OutgoingMessage, 'attachments'>) =>
  (msg.attachments ?? []).map((a) => a.uploadId).filter((x): x is string => !!x);

/** So viele geplante Mails gehen gleichzeitig hinaus (je Benutzer eine) */
const MAX_PARALLEL_SENDS = 20;
/** Danach gilt ein geplanter Versand als gescheitert (etwas über der Obergrenze einer SMTP-Verbindung) */
const SEND_DEADLINE_MS = 12 * 60_000;
/** So lange wartet das Herunterfahren auf laufende Sendungen (Docker beendet nach 10 s) */
const SHUTDOWN_WAIT_MS = 7000;
const SEND_LATE = 'Zeitüberschreitung beim Versand – bitte im Ordner „Gesendet“ prüfen, ob die Nachricht hinausging, bevor du sie erneut sendest';

export class MailService {
  private timer: NodeJS.Timeout | null = null;
  /** Benutzer mit gerade laufendem geplanten Versand (höchstens einer je Person) */
  private sending = new Set<string>();
  private jobs = new Set<Promise<void>>();
  private stopped = false;
  private lastHousekeeping = 0;

  constructor(
    private accounts: AccountService,
    private hooks: Hooks,
    private bus: EventBus,
    private log: FastifyBaseLogger,
  ) {}

  /* ───────────── Aufbereitung ───────────── */

  pickIdentity(identities: MailIdentity[], msg: OutgoingMessage): MailIdentity | undefined {
    const addr = msg.from?.address?.trim().toLowerCase();
    if (msg.identityId) {
      const byId = identities.find((i) => i.id === msg.identityId);
      // Identität und Absenderadresse müssen zusammenpassen (bei Microsoft bestimmt die Identität das Postfach)
      if (byId && (!addr || byId.address.toLowerCase() === addr)) return byId;
    }
    return identities.find((i) => i.address.toLowerCase() === addr) ?? identities[0];
  }

  /**
   * Prüft, ob die Absenderadresse zu einer Identität des Kontos gehört (Kontoadresse,
   * konfigurierte Aliasse, Gmail-„Senden als“, freigegebene Microsoft-Postfächer).
   * Sonst könnte über die API mit beliebiger From-Adresse über das Konto versendet werden.
   */
  assertSender(identities: MailIdentity[], msg: OutgoingMessage): void {
    this.assertFromNotBlank(msg);
    const addr = msg.from?.address?.trim().toLowerCase();
    if (!addr) return;
    if (!identities.length) throw new BadRequestError('Die Absenderadressen des Kontos konnten nicht ermittelt werden');
    if (!identities.some((i) => i.address.toLowerCase() === addr)) {
      throw new BadRequestError(`Die Absenderadresse ${msg.from!.address} gehört nicht zu diesem Konto`);
    }
  }

  /** Eine angegebene Absenderadresse nur aus Leerzeichen ist ungültig (sonst griffe still die Standard-Identität) */
  private assertFromNotBlank(msg: OutgoingMessage): void {
    if (msg.from && typeof msg.from.address === 'string' && !msg.from.address.trim()) throw new BadRequestError('Die Absenderadresse ist leer');
  }

  /**
   * S/MIME fail-closed: Ist Signieren/Verschlüsseln verlangt, muss der passende Transformer greifen –
   * sonst (Modul deaktiviert, OpenSSL fehlt) ginge die Nachricht still im Klartext bzw. unsigniert hinaus.
   * Verschlüsselung mit Bcc wird abgelehnt: Der gemeinsame CMS-Umschlag enthält je Empfänger einen
   * RecipientInfo-Eintrag (Aussteller + Seriennummer des Zertifikats) – jeder Empfänger sähe die
   * Bcc-Empfänger. Getrennte Kopien je Bcc scheiden aus, weil Gmail und Microsoft Graph die Empfänger
   * aus den Kopfzeilen der Rohnachricht nehmen (To/Cc bekämen jede Kopie erneut).
   */
  assertSmime(msg: OutgoingMessage, transformers: RawSendTransformer[] = this.hooks.rawSend.filter((t) => t.applies(msg))): void {
    // OpenPGP: ebenso fail-closed; nicht zusammen mit S/MIME, verschlüsselt nicht mit Bcc (Schlüssel-IDs aller
    // Empfänger stehen im gemeinsamen Umschlag)
    if (msg.pgp?.sign || msg.pgp?.encrypt) {
      if (msg.smime?.sign || msg.smime?.encrypt) throw new BadRequestError('Bitte entweder S/MIME oder PGP verwenden, nicht beides');
      if (msg.pgp.encrypt && msg.bcc?.length) {
        throw new BadRequestError('Verschlüsselt senden (PGP) ist mit Bcc-Empfängern nicht möglich – bitte Bcc entfernen oder separat senden.');
      }
      if (!transformers.some((t) => t.id === 'pgp')) {
        throw new BadRequestError('PGP ist auf diesem Server nicht verfügbar – die Nachricht wurde nicht gesendet');
      }
    }
    if (!msg.smime?.sign && !msg.smime?.encrypt) return;
    if (msg.smime.encrypt && msg.bcc?.length) {
      throw new BadRequestError(
        'Verschlüsselt senden ist mit Bcc-Empfängern nicht möglich – der S/MIME-Umschlag nennt alle Empfänger. Bitte Bcc entfernen oder separat senden.',
      );
    }
    const ids = new Set(transformers.map((t) => t.id));
    if (msg.smime.sign && !ids.has('smime-sign')) {
      throw new BadRequestError('Signieren (S/MIME) ist auf diesem Server nicht verfügbar – die Nachricht wurde nicht gesendet');
    }
    if (msg.smime.encrypt && !ids.has('smime-encrypt')) {
      throw new BadRequestError('Verschlüsseln (S/MIME) ist auf diesem Server nicht verfügbar – die Nachricht wurde nicht unverschlüsselt gesendet');
    }
  }

  /**
   * Gesamtgröße aller Anhänge begrenzen, bevor etwas gelesen wird: Derselbe Upload ließe sich sonst hundertfach
   * angeben (jede Angabe = eigene Kopie im Speicher) – mit „später senden“ als Absturzschleife beim Versand.
   */
  assertAttachmentBudget(userId: string, msg: OutgoingMessage): void {
    const list = msg.attachments ?? [];
    if (list.length > MAX_ATTACHMENTS) throw new BadRequestError(`Höchstens ${MAX_ATTACHMENTS} Anhänge je Nachricht`);
    const limit = Math.max(MAX_ATTACHMENT_TOTAL_MB, config.uploadMaxMb * 2) * 1024 * 1024;
    let total = 0;
    for (const a of list) {
      if (a.uploadId) total += uploads.sizeOf(userId, a.uploadId);
      else if (a.contentBase64) total += Math.floor((a.contentBase64.length * 3) / 4);
      if (total > limit) throw new AppError(413, 'attachments_too_large', `Anhänge zusammen größer als ${Math.round(limit / 1024 / 1024)} MB`);
    }
  }

  async resolve(userId: string, msg: OutgoingMessage, identities: MailIdentity[], opts: { strictFrom?: boolean } = {}): Promise<ResolvedOutgoingMessage> {
    this.assertAttachmentBudget(userId, msg);
    if (!msg.to?.length && !msg.cc?.length && !msg.bcc?.length) throw new BadRequestError('Mindestens ein Empfänger ist erforderlich');
    this.assertFromNotBlank(msg);
    if (opts.strictFrom) this.assertSender(identities, msg);
    const identity = this.pickIdentity(identities, msg);
    const from: EmailAddress = msg.from?.address
      ? { ...msg.from, address: msg.from.address.trim() }
      : identity
        ? { name: identity.name, address: identity.address }
        : (() => {
            throw new BadRequestError('Absender fehlt');
          })();

    const attachments: ResolvedOutgoingMessage['attachments'] = [];
    for (const a of msg.attachments ?? []) {
      if (a.uploadId) {
        const u = uploads.get(userId, a.uploadId);
        attachments.push({ filename: a.filename || u.filename, contentType: a.contentType || u.contentType, data: u.data, inline: a.inline, contentId: a.contentId });
      } else if (a.contentBase64) {
        attachments.push({
          filename: a.filename,
          contentType: a.contentType || 'application/octet-stream',
          data: Buffer.from(a.contentBase64, 'base64'),
          inline: a.inline,
          contentId: a.contentId,
        });
      }
    }

    return {
      from,
      to: msg.to ?? [],
      cc: msg.cc ?? [],
      bcc: msg.bcc ?? [],
      replyTo: msg.replyTo ?? [],
      subject: msg.subject ?? '',
      html: msg.html,
      text: msg.text ?? (msg.html ? htmlToText(msg.html) : ''),
      attachments,
      inReplyTo: msg.inReplyTo,
      references: msg.references,
      reference: msg.reference,
      importance: msg.importance,
      requestReadReceipt: msg.requestReadReceipt,
      identity,
    };
  }

  /* ───────────── Anhänge ───────────── */

  /**
   * Anhang einer Nachricht laden – zuerst über die Modul-Resolver (z. B. S/MIME: „smime:…“-IDs
   * entschlüsselter Nachrichten), sonst beim Provider. Das Konto wird über accounts.require
   * auf Zugehörigkeit zum Benutzer geprüft.
   */
  async getAttachment(userId: string, accountId: string, folderId: string, messageId: string, attachmentId: string): Promise<BinaryContent> {
    const mail = this.accounts.require(userId, accountId, 'mail');
    for (const resolver of this.hooks.attachmentResolvers) {
      const file = await resolver({ userId, accountId, folderId, mail }, messageId, attachmentId);
      if (file) return file;
    }
    return mail.getAttachment(folderId, messageId, attachmentId);
  }

  /* ───────────── Versand ───────────── */

  /**
   * Sendet sofort (ohne Verzögerung). recordRecipients: false bei automatischen Mails, deren Empfänger der Benutzer
   * nicht selbst gewählt hat – sonst landen fremde Namen und Adressen in seinen Vorschlägen.
   */
  async deliver(userId: string, accountId: string, msg: OutgoingMessage, opts: { recordRecipients?: boolean } = {}): Promise<void> {
    const mail = this.accounts.require(userId, accountId, 'mail');
    const identities = await mail.listIdentities().catch(() => [] as MailIdentity[]);
    const resolved = await this.resolve(userId, msg, identities, { strictFrom: true });

    const transformers = this.hooks.rawSend.filter((t) => t.applies(msg)).sort((a, b) => a.order - b.order);
    // Auch bei geplanten Sends erneut: das Modul kann inzwischen deaktiviert sein
    this.assertSmime(msg, transformers);
    if (transformers.length) {
      let raw = await buildMime(resolved);
      for (const t of transformers) raw = await t.transform({ userId, accountId, message: msg }, raw);
      await mail.sendRaw(raw, {
        from: resolved.from.address,
        to: [...resolved.to, ...resolved.cc, ...resolved.bcc].map((a) => a.address),
        identity: resolved.identity,
      });
    } else {
      await mail.send(resolved);
    }

    if (msg.draftId && msg.draftFolderId) {
      await mail.delete(msg.draftFolderId, [msg.draftId], true).catch((err) => this.log.warn({ err }, 'Entwurf konnte nicht gelöscht werden'));
    }
    // Entschlüsselte Anhänge (verschlüsselte Herkunft) nach dem Versand nicht liegen lassen; übrige Reservierungen aufheben
    try {
      uploads.finish(userId, uploadIdsOf(msg));
    } catch (err) {
      this.log.warn({ err }, 'Uploads konnten nach dem Versand nicht freigegeben werden');
    }
    if (opts.recordRecipients !== false) this.recordRecipients(userId, [...resolved.to, ...resolved.cc, ...resolved.bcc]);
    for (const h of this.hooks.afterSend) {
      try {
        await h({ userId, accountId, message: msg });
      } catch (err) {
        this.log.warn({ err }, 'afterSend-Hook fehlgeschlagen');
      }
    }
    this.bus.publish(userId, { type: 'mail.changed', accountId });
  }

  /** Sendet sofort oder plant (Undo-Verzögerung bzw. "später senden"). */
  async submit(userId: string, accountId: string, msg: OutgoingMessage, undoSeconds: number): Promise<SendResult> {
    const mail = this.accounts.require(userId, accountId, 'mail'); // Konto prüfen
    // S/MIME und Anhangsgröße schon beim Annehmen prüfen – nicht erst nach Ablauf der Rückgängig-Frist scheitern
    this.assertSmime(msg);
    this.assertAttachmentBudget(userId, msg);
    // Unabhängig von gespeicherten Einstellungen höchstens 5 Minuten zurückhalten
    undoSeconds = Number.isFinite(undoSeconds) ? Math.min(MAX_UNDO_SECONDS, Math.max(0, Math.floor(undoSeconds))) : 0;
    const now = Date.now();
    let sendAt: Date | null = null;
    if (msg.sendAt) {
      const t = new Date(msg.sendAt);
      if (Number.isNaN(t.getTime())) throw new BadRequestError('Ungültiger Sendezeitpunkt');
      // Begrenzt auch, wie lange Anhänge des geplanten Versands vor dem Aufräumen geschützt sind
      if (t.getTime() > now + 366 * 86_400_000) throw new BadRequestError('Der Sendezeitpunkt darf höchstens ein Jahr in der Zukunft liegen');
      if (t.getTime() > now + 1000) sendAt = t;
    }
    if (!sendAt && undoSeconds > 0) sendAt = new Date(now + undoSeconds * 1000);

    if (!sendAt) {
      await this.deliver(userId, accountId, msg);
      return { status: 'sent' };
    }

    // Absender schon beim Planen prüfen (beim Versand erneut, falls sich die Identitäten ändern)
    this.assertSender(await mail.listIdentities().catch(() => [] as MailIdentity[]), msg);

    const id = uuid();
    const recipients = [...(msg.to ?? []), ...(msg.cc ?? []), ...(msg.bcc ?? [])];
    const payload = encryptJson(msg);
    // Prüfen und Eintragen laufen synchron hintereinander – parallele Anfragen können die Grenzen nicht überholen
    this.assertJobQuota(userId, payload.length);
    getDb()
      .prepare(
        `INSERT INTO scheduled_sends (id, user_id, account_id, payload_enc, subject, recipients_json, send_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, userId, accountId, payload, msg.subject ?? '', JSON.stringify(recipients), sendAt.toISOString());
    const uploadIds = uploadIdsOf(msg);
    if (uploadIds.length) uploads.keepUntil(userId, uploadIds, new Date(sendAt.getTime() + 86_400_000));
    this.bus.publish(userId, { type: 'send.status', jobId: id, status: 'scheduled', subject: msg.subject });
    return { status: 'scheduled', jobId: id, sendAt: sendAt.toISOString() };
  }

  /** Wirft 429, wenn der Benutzer zu viele bzw. zu große offene Aufträge hätte */
  private assertJobQuota(userId: string, addBytes: number) {
    const open = getDb()
      .prepare(
        `SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(payload_enc)), 0) AS bytes FROM scheduled_sends
         WHERE user_id = ? AND status IN ('pending','sending','failed')`,
      )
      .get(userId) as { n: number; bytes: number };
    if (open.n >= MAX_OPEN_JOBS) {
      throw new AppError(
        429,
        'scheduled_quota',
        `Zu viele geplante bzw. fehlgeschlagene Sendungen (höchstens ${MAX_OPEN_JOBS}) – bitte erst abwarten oder fehlgeschlagene verwerfen`,
      );
    }
    if (open.bytes + addBytes > MAX_OPEN_JOB_BYTES) {
      throw new AppError(
        429,
        'scheduled_quota',
        `Geplante Sendungen belegen zu viel Speicher (höchstens ${Math.round(MAX_OPEN_JOB_BYTES / 1024 / 1024)} MB) – bitte erst abwarten oder fehlgeschlagene verwerfen`,
      );
    }
  }

  cancel(userId: string, jobId: string): OutgoingMessage {
    const row = getDb().prepare('SELECT * FROM scheduled_sends WHERE id = ? AND user_id = ?').get(jobId, userId) as ScheduledRow | undefined;
    if (!row) throw new NotFoundError('Geplanter Versand');
    // Fehlgeschlagene lassen sich ebenfalls zurückholen (zum Bearbeiten statt erneut senden)
    if (row.status !== 'pending' && row.status !== 'failed') throw new BadRequestError('Die Nachricht wurde bereits verarbeitet');
    const msg = decryptJson<OutgoingMessage>(row.payload_enc);
    // Inhalt geht mit dieser Antwort an den Client (Entwurf wiederherstellen) – auf dem Server nicht weiter aufbewahren.
    // Bedingung auf den gelesenen Status: Hat der Scheduler den Auftrag inzwischen übernommen, gilt er als verarbeitet.
    const r = getDb()
      // Abgebrochene Aufträge zählen nicht mehr zum Kontingent und bleiben bis 7 Tage nach send_at stehen → Betreff und
      // Empfängerliste kürzen, damit Planen + Abbrechen den Datenträger nicht füllen kann
      .prepare(
        `UPDATE scheduled_sends SET status = 'cancelled', payload_enc = ?, subject = substr(subject, 1, 300),
           recipients_json = CASE WHEN length(recipients_json) > 4000 THEN '[]' ELSE recipients_json END
         WHERE id = ? AND status = ?`,
      )
      .run(encryptJson({}), jobId, row.status);
    if (!r.changes) throw new BadRequestError('Die Nachricht wurde bereits verarbeitet');
    // Reservierung der Anhänge auf eine kurze Frist zum Weiterbearbeiten verkürzen
    const ids = uploadIdsOf(msg);
    if (ids.length) uploads.keepUntil(userId, ids, new Date(Date.now() + CANCEL_GRACE_MS));
    this.bus.publish(userId, { type: 'send.status', jobId, status: 'cancelled', subject: row.subject });
    // Nachricht zurückgeben, damit der Client den Entwurf wiederherstellen kann
    return msg;
  }

  /** Fehlgeschlagenen Auftrag endgültig verwerfen (Inhalt und Anhänge löschen) */
  discard(userId: string, jobId: string) {
    const row = getDb().prepare(`SELECT payload_enc FROM scheduled_sends WHERE id = ? AND user_id = ? AND status = 'failed'`).get(jobId, userId) as
      | { payload_enc: string }
      | undefined;
    if (!row) throw new NotFoundError('Fehlgeschlagener Versand');
    const r = getDb().prepare(`DELETE FROM scheduled_sends WHERE id = ? AND user_id = ? AND status = 'failed'`).run(jobId, userId);
    if (!r.changes) throw new NotFoundError('Fehlgeschlagener Versand');
    this.releaseUploads(userId, row.payload_enc);
    this.bus.publish(userId, { type: 'send.status', jobId, status: 'cancelled' });
  }

  /** Uploads eines (verworfenen bzw. gelöschten) Auftrags freigeben – entschlüsselte sofort löschen */
  private releaseUploads(userId: string, payloadEnc: string) {
    try {
      const ids = uploadIdsOf(decryptJson<OutgoingMessage>(payloadEnc));
      if (ids.length) uploads.finish(userId, ids);
    } catch (err) {
      this.log.warn({ err }, 'Anhänge eines geplanten Versands konnten nicht freigegeben werden');
    }
  }

  listScheduled(userId: string): ScheduledSend[] {
    // Nur Anzeigespalten – den verschlüsselten Inhalt (payload_enc) hier nicht laden
    const rows = getDb()
      .prepare(
        `SELECT id, account_id, subject, recipients_json, send_at, status, error FROM scheduled_sends
         WHERE user_id = ? AND (status IN ('pending','sending','failed') OR send_at > ?)
         ORDER BY send_at DESC LIMIT 200`,
      )
      .all(userId, new Date(Date.now() - 86_400_000).toISOString()) as Omit<ScheduledRow, 'payload_enc' | 'user_id'>[];
    return rows.map((r) => ({
      id: r.id,
      accountId: r.account_id,
      subject: r.subject,
      to: JSON.parse(r.recipients_json),
      sendAt: r.send_at,
      status: r.status,
      error: r.error,
    }));
  }

  private accountHandlerOn = false;

  /** Konto gelöscht → dessen offene geplante Sendungen samt Inhalt und Anhängen verwerfen (sonst bis zu einem Jahr gespeichert) */
  private onAccountDeleted = (acc: { id: string; userId: string }) => {
    const rows = getDb()
      .prepare(`SELECT id, payload_enc FROM scheduled_sends WHERE account_id = ? AND user_id = ? AND status IN ('pending', 'failed')`)
      .all(acc.id, acc.userId) as { id: string; payload_enc: string }[];
    for (const r of rows) {
      if (!getDb().prepare(`DELETE FROM scheduled_sends WHERE id = ? AND status IN ('pending', 'failed')`).run(r.id).changes) continue;
      this.releaseUploads(acc.userId, r.payload_enc);
      this.bus.publish(acc.userId, { type: 'send.status', jobId: r.id, status: 'cancelled' });
    }
  };

  startScheduler() {
    this.stopped = false;
    getDb().prepare(`UPDATE scheduled_sends SET status = 'pending' WHERE status = 'sending'`).run();
    if (!this.accountHandlerOn) {
      this.bus.internal.on('account.deleted', this.onAccountDeleted);
      this.accountHandlerOn = true;
    }
    this.timer = setInterval(() => this.tick(), 2000);
  }

  /** Keine neuen Aufträge mehr; laufende kurz abwarten – sonst gälten sie nach dem Neustart als offen und gingen doppelt hinaus */
  async stopScheduler() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (!this.jobs.size) return;
    let limit: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled(this.jobs), new Promise((resolve) => (limit = setTimeout(resolve, SHUTDOWN_WAIT_MS)))]);
    clearTimeout(limit);
  }

  /**
   * Aufräumen (im Scheduler-Takt, alle HOUSEKEEPING_MS):
   *  - erledigte/abgebrochene/fehlgeschlagene Aufträge nach KEEP_FINISHED_MS löschen (Anhänge freigeben)
   *  - abgelaufene entschlüsselte Uploads löschen (2 h – das stündliche uploads.cleanup wäre zu grob)
   */
  cleanupScheduled(now = Date.now()) {
    const cutoff = new Date(now - KEEP_FINISHED_MS).toISOString();
    const db = getDb();
    const old = db
      .prepare(`SELECT id, user_id, payload_enc, status FROM scheduled_sends WHERE status IN ('sent','cancelled','failed') AND send_at < ?`)
      .all(cutoff) as Pick<ScheduledRow, 'id' | 'user_id' | 'payload_enc' | 'status'>[];
    const del = db.prepare(`DELETE FROM scheduled_sends WHERE id = ? AND status IN ('sent','cancelled','failed')`);
    for (const row of old) {
      if (!del.run(row.id).changes) continue;
      // Gesendete/abgebrochene haben keinen Inhalt mehr; fehlgeschlagene noch (für „Erneut senden“)
      if (row.status === 'failed') this.releaseUploads(row.user_id, row.payload_enc);
    }
    uploads.cleanupSensitive();
  }

  /**
   * Fällige Aufträge, deren Sendezeitpunkt mehr als STALE_AFTER_MS zurückliegt, nicht mehr automatisch senden:
   * z. B. pausierte Aufträge gesperrter bzw. zum Gast herabgestufter Benutzer nach dem Entsperren oder nach
   * längerem Serverausfall. Sie gelten als fehlgeschlagen („abgelaufen“) – der Benutzer kann sie bewusst erneut
   * senden oder verwerfen.
   */
  private expireStale(now = Date.now()) {
    const stale = getDb()
      .prepare(`SELECT id, user_id, subject FROM scheduled_sends WHERE status = 'pending' AND send_at < ?`)
      .all(new Date(now - STALE_AFTER_MS).toISOString()) as Pick<ScheduledRow, 'id' | 'user_id' | 'subject'>[];
    const mark = getDb().prepare(`UPDATE scheduled_sends SET status = 'failed', error = ? WHERE id = ? AND status = 'pending'`);
    const error = 'Abgelaufen: Der Sendezeitpunkt liegt mehr als 24 Stunden zurück – die Nachricht wurde nicht gesendet';
    for (const row of stale) {
      if (!mark.run(error, row.id).changes) continue;
      this.bus.publish(row.user_id, { type: 'send.status', jobId: row.id, status: 'failed', error, subject: row.subject });
    }
  }

  /**
   * Fällige Aufträge starten: je Benutzer nacheinander, verschiedene Benutzer nebeneinander – ein langsamer Mailserver
   * hält so nur die Mails seines Besitzers auf.
   */
  private tick() {
    if (this.stopped) return;
    try {
      if (Date.now() - this.lastHousekeeping >= HOUSEKEEPING_MS) {
        this.lastHousekeeping = Date.now();
        try {
          this.cleanupScheduled();
        } catch (err) {
          this.log.warn({ err }, 'Aufräumen geplanter Sendungen fehlgeschlagen');
        }
      }
      this.expireStale();
      const due = getDb()
        // Geplante Sendungen gesperrter bzw. zum Gast herabgestufter Benutzer nicht ausführen (bleiben „pending“)
        .prepare(
          `SELECT s.id, s.user_id, MIN(s.send_at) FROM scheduled_sends s JOIN users u ON u.id = s.user_id
           WHERE s.status = 'pending' AND s.send_at <= ? AND u.disabled = 0 AND u.is_guest = 0
             AND s.user_id NOT IN (SELECT value FROM json_each(?))
           GROUP BY s.user_id ORDER BY s.send_at LIMIT ?`,
        )
        .all(new Date().toISOString(), JSON.stringify([...this.sending]), Math.max(0, MAX_PARALLEL_SENDS - this.sending.size)) as Pick<ScheduledRow, 'id' | 'user_id'>[];
      for (const row of due) {
        const job = this.runJob(row.id, row.user_id).finally(() => {
          this.jobs.delete(job);
          this.tick(); // nächster Auftrag derselben Person ohne Wartezeit
        });
        this.jobs.add(job);
        job.catch((err) => this.log.error({ err, jobId: row.id }, 'Geplanter Versand: Auftrag konnte nicht abgeschlossen werden'));
      }
    } catch (err) {
      this.log.error({ err }, 'Geplanter Versand: Aufträge konnten nicht geladen werden');
    }
  }

  private async runJob(id: string, userId: string) {
    const db = getDb();
    if (this.sending.has(userId)) return;
    if (!db.prepare(`UPDATE scheduled_sends SET status = 'sending' WHERE id = ? AND status = 'pending'`).run(id).changes) return;
    const row = db.prepare('SELECT * FROM scheduled_sends WHERE id = ?').get(id) as ScheduledRow;
    this.sending.add(row.user_id);
    const sent = () => {
      db.prepare(`UPDATE scheduled_sends SET status = 'sent', error = NULL, payload_enc = ? WHERE id = ?`).run(encryptJson({}), row.id);
      this.bus.publish(row.user_id, { type: 'send.status', jobId: row.id, status: 'sent', subject: row.subject });
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      const work = this.deliver(row.user_id, row.account_id, decryptJson<OutgoingMessage>(row.payload_enc));
      const late = new Promise<'late'>((resolve) => {
        timer = setTimeout(() => resolve('late'), SEND_DEADLINE_MS);
        timer.unref();
      });
      if ((await Promise.race([work, late])) === 'late') {
        // Klappt es doch noch, gilt die Nachricht nachträglich als gesendet (sofern niemand sie inzwischen erneut anstieß)
        work.then(
          () => {
            const r = db.prepare(`SELECT 1 FROM scheduled_sends WHERE id = ? AND status = 'failed' AND error = ?`).get(row.id, SEND_LATE);
            if (r) sent();
          },
          () => undefined,
        );
        throw new Error(SEND_LATE);
      }
      sent();
    } catch (err) {
      const message = (err as Error).message;
      this.log.error({ err, jobId: row.id }, 'Geplanter Versand fehlgeschlagen');
      db.prepare(`UPDATE scheduled_sends SET status = 'failed', error = ? WHERE id = ?`).run(message, row.id);
      this.bus.publish(row.user_id, { type: 'send.status', jobId: row.id, status: 'failed', error: message, subject: row.subject });
    } finally {
      clearTimeout(timer);
      this.sending.delete(row.user_id);
    }
  }

  /** Erneut versuchen (fehlgeschlagener Job) */
  retry(userId: string, jobId: string) {
    const r = getDb()
      .prepare(`UPDATE scheduled_sends SET status = 'pending', error = NULL, send_at = ? WHERE id = ? AND user_id = ? AND status = 'failed'`)
      .run(new Date().toISOString(), jobId, userId);
    if (!r.changes) throw new NotFoundError('Fehlgeschlagener Versand');
  }

  /* ───────────── Adress-Historie für Autovervollständigung ───────────── */

  recordRecipients(userId: string, addrs: EmailAddress[]) {
    const stmt = getDb().prepare(
      `INSERT INTO recent_addresses (user_id, address, name) VALUES (?, ?, ?)
       ON CONFLICT(user_id, address) DO UPDATE SET count = count + 1, last_used = datetime('now'), name = COALESCE(excluded.name, name)`,
    );
    getDb().transaction(() => {
      for (const a of addrs) if (a.address) stmt.run(userId, a.address.trim(), a.name ?? null);
    })();
  }
}
