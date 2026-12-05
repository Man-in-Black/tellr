/**
 * Nachfassen: nach dem Versand merken, wem zu welchem Betreff geschrieben wurde. Kommt eine Antwort
 * (gleiche Unterhaltung, In-Reply-To oder Betreff + Absender aus den Empfängern), ist die Erinnerung
 * erledigt; sonst wird sie zum gewählten Zeitpunkt fällig.
 */
import { randomUUID } from 'node:crypto';
import type { EmailAddress, FollowUp, MessageSummary } from '@tellr/shared';
import { getDb } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { cleanAddress, lower, normSubject, parseJson } from './store.js';

/** Offene Erinnerungen je Benutzer */
export const MAX_OPEN_FOLLOWUPS = 2000;
/** Erledigte bleiben so lange gespeichert (dann gelöscht) */
const DONE_KEEP_MS = 14 * 86_400_000;
/** Gesendete Nachricht im Ordner „Gesendet“ suchen: Wartezeit vor dem n-ten Versuch (ab Versand) */
export const LOCATE_DELAYS_MS = [45_000, 3 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 3600_000];

export interface FollowUpRow {
  id: string;
  user_id: string;
  account_id: string;
  subject: string;
  recipients_json: string;
  sent_at: string;
  due_at: string;
  status: 'pending' | 'due' | 'done';
  done_reason: 'reply' | 'manual' | null;
  done_at: string | null;
  folder_id: string | null;
  message_id: string | null;
  message_id_header: string | null;
  thread_id: string | null;
  ref_header: string | null;
  locate_attempts: number;
  create_task: number;
  task_json: string | null;
  created_at: string;
}

export interface TaskLink {
  listId: string;
  taskId: string;
}

export function toFollowUp(r: FollowUpRow): FollowUp {
  const task = parseJson<TaskLink | null>(r.task_json, null);
  return {
    id: r.id,
    accountId: r.account_id,
    subject: r.subject,
    to: parseJson<EmailAddress[]>(r.recipients_json, []),
    sentAt: r.sent_at,
    dueAt: r.due_at,
    status: r.status,
    doneReason: r.done_reason,
    folderId: r.folder_id,
    messageId: r.message_id,
    task: !!r.create_task,
    taskId: task?.taskId ?? null,
  };
}

/** Ist `m` eine Antwort auf die gemerkte Nachricht? */
export function isReply(f: FollowUpRow, m: MessageSummary, ownAddress?: string): boolean {
  const from = lower(m.from?.address);
  if (!from || (ownAddress && from === lower(ownAddress))) return false;
  if (m.date && m.date < f.sent_at) return false;
  if (f.thread_id && m.threadId && f.thread_id === m.threadId) return true;
  if (f.message_id_header && m.inReplyTo && m.inReplyTo.trim() === f.message_id_header) return true;
  const recipients = parseJson<EmailAddress[]>(f.recipients_json, []).map((a) => lower(a.address));
  return recipients.includes(from) && normSubject(m.subject) === normSubject(f.subject);
}

export const followupStore = {
  create(
    userId: string,
    data: {
      accountId: string;
      subject: string;
      recipients: EmailAddress[];
      sentAt: string;
      dueAt: string;
      task: boolean;
      refHeader?: string | null;
      folderId?: string | null;
      messageId?: string | null;
      messageIdHeader?: string | null;
      threadId?: string | null;
    },
  ): FollowUp {
    const db = getDb();
    const { n } = db.prepare(`SELECT COUNT(*) AS n FROM mail_followups WHERE user_id = ? AND status != 'done'`).get(userId) as { n: number };
    if (n >= MAX_OPEN_FOLLOWUPS) throw new AppError(413, 'followup_quota', `Höchstens ${MAX_OPEN_FOLLOWUPS} offene Erinnerungen`);
    const id = randomUUID();
    const recipients = data.recipients.map(cleanAddress).filter((a): a is EmailAddress => !!a).slice(0, 200);
    db.prepare(
      `INSERT INTO mail_followups (id, user_id, account_id, subject, recipients_json, sent_at, due_at, create_task, ref_header, folder_id, message_id, message_id_header, thread_id, locate_attempts)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      userId,
      data.accountId,
      data.subject.slice(0, 1000),
      JSON.stringify(recipients),
      data.sentAt,
      data.dueAt,
      data.task ? 1 : 0,
      data.refHeader?.slice(0, 1000) || null,
      data.folderId || null,
      data.messageId || null,
      data.messageIdHeader?.slice(0, 1000) || null,
      data.threadId?.slice(0, 1000) || null,
      // Schon bekannt (nachträglich gesetzt) → nicht mehr in „Gesendet“ suchen
      data.messageId ? LOCATE_DELAYS_MS.length : 0,
    );
    return toFollowUp(this.get(userId, id)!);
  },

  get(userId: string, id: string): FollowUpRow | undefined {
    return getDb().prepare('SELECT * FROM mail_followups WHERE id = ? AND user_id = ?').get(id, userId) as FollowUpRow | undefined;
  },

  /** Offene und fällige Erinnerungen (fällige zuerst) */
  list(userId: string): FollowUp[] {
    const rows = getDb()
      .prepare(`SELECT * FROM mail_followups WHERE user_id = ? AND status != 'done' ORDER BY status = 'due' DESC, due_at`)
      .all(userId) as FollowUpRow[];
    return rows.map(toFollowUp);
  },

  open(userId: string, accountId: string): FollowUpRow[] {
    return getDb().prepare(`SELECT * FROM mail_followups WHERE user_id = ? AND account_id = ? AND status != 'done'`).all(userId, accountId) as FollowUpRow[];
  },

  update(userId: string, id: string, patch: { dueAt?: string; task?: boolean }): FollowUp | undefined {
    const cur = this.get(userId, id);
    if (!cur) return undefined;
    const dueAt = patch.dueAt ?? cur.due_at;
    // Neuer Zeitpunkt → wieder offen (auch eine schon fällige)
    const status = patch.dueAt ? 'pending' : cur.status;
    getDb()
      .prepare('UPDATE mail_followups SET due_at = ?, status = ?, create_task = ?, done_reason = NULL, done_at = NULL WHERE id = ? AND user_id = ?')
      .run(dueAt, status, patch.task === undefined ? cur.create_task : patch.task ? 1 : 0, id, userId);
    return toFollowUp(this.get(userId, id)!);
  },

  markDone(id: string, reason: 'reply' | 'manual'): boolean {
    return (
      getDb()
        .prepare(`UPDATE mail_followups SET status = 'done', done_reason = ?, done_at = ? WHERE id = ? AND status != 'done'`)
        .run(reason, new Date().toISOString(), id).changes > 0
    );
  },

  /** Fällig geworden; false = inzwischen erledigt/geändert */
  markDue(id: string): boolean {
    return getDb().prepare(`UPDATE mail_followups SET status = 'due' WHERE id = ? AND status = 'pending'`).run(id).changes > 0;
  },

  setTask(id: string, link: TaskLink) {
    getDb().prepare('UPDATE mail_followups SET task_json = ? WHERE id = ?').run(JSON.stringify(link), id);
  },

  remove(userId: string, id: string): FollowUpRow | undefined {
    const row = this.get(userId, id);
    if (row) getDb().prepare('DELETE FROM mail_followups WHERE id = ? AND user_id = ?').run(id, userId);
    return row;
  },

  /** Fällige (Benutzer nicht gesperrt) */
  due(now: string, limit: number): FollowUpRow[] {
    return getDb()
      .prepare(
        `SELECT f.* FROM mail_followups f JOIN users u ON u.id = f.user_id
         WHERE f.status = 'pending' AND f.due_at <= ? AND u.disabled = 0 ORDER BY f.due_at LIMIT ?`,
      )
      .all(now, limit) as FollowUpRow[];
  },

  /** Gesendete Nachricht noch nicht gefunden */
  toLocate(limit: number): FollowUpRow[] {
    return getDb()
      .prepare(`SELECT * FROM mail_followups WHERE message_id IS NULL AND status != 'done' AND locate_attempts < ? ORDER BY created_at LIMIT ?`)
      .all(LOCATE_DELAYS_MS.length, limit) as FollowUpRow[];
  },

  located(id: string, data: { folderId: string; messageId: string; messageIdHeader?: string | null; threadId?: string | null }) {
    getDb()
      .prepare(
        `UPDATE mail_followups SET folder_id = ?, message_id = ?, message_id_header = COALESCE(?, message_id_header), thread_id = COALESCE(?, thread_id) WHERE id = ?`,
      )
      .run(data.folderId, data.messageId, data.messageIdHeader?.slice(0, 1000) || null, data.threadId?.slice(0, 1000) || null, id);
  },

  locateFailed(id: string) {
    getDb().prepare('UPDATE mail_followups SET locate_attempts = locate_attempts + 1 WHERE id = ?').run(id);
  },

  removeAccount(accountId: string) {
    getDb().prepare('DELETE FROM mail_followups WHERE account_id = ?').run(accountId);
  },

  prune(): number {
    return getDb()
      .prepare(`DELETE FROM mail_followups WHERE status = 'done' AND done_at < ?`)
      .run(new Date(Date.now() - DONE_KEEP_MS).toISOString()).changes;
  },
};
