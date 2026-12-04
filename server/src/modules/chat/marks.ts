/**
 * Persönliche Markierungen im Chat – nur in Tellr gespeichert, für den Tellr-Chat und verbundene Dienste gleich:
 *  - Unterhaltung „als ungelesen markiert“ (zählt als ungelesen, bis man sie wieder öffnet bzw. gelesen meldet)
 *  - Unterhaltung „wichtig“
 *  - einzelne Nachrichten „wichtig“ (mit Kopie der Eckdaten für die Liste „Wichtig“)
 */
import type { ChatConversation, ChatFlaggedMessage, ChatMessage } from '@tellr/shared';
import { getDb } from '../../core/db.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

/** Höchstzahl markierter Nachrichten je Benutzer (älteste fallen heraus) */
const MAX_FLAGS = 1000;
export const MAX_FLAG_EXCERPT = 500;

export const markMigrations = [
  {
    id: 'chat-004-marks',
    sql: `
      CREATE TABLE chat_conv_marks (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        marked_unread INTEGER NOT NULL DEFAULT 0,
        important INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, conversation_id)
      );
      CREATE TABLE chat_message_marks (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        seq INTEGER NOT NULL DEFAULT 0,
        sender_name TEXT,
        excerpt TEXT NOT NULL DEFAULT '',
        message_at TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (user_id, message_id)
      );
      CREATE INDEX chat_message_marks_conv ON chat_message_marks(user_id, conversation_id);
    `,
  },
];

export interface ConvMarks {
  markedUnread: boolean;
  important: boolean;
  flaggedCount: number;
}

interface ConvMarkRow {
  conversation_id: string;
  marked_unread: number;
  important: number;
}

interface FlagRow {
  message_id: string;
  conversation_id: string;
  seq: number;
  sender_name: string | null;
  excerpt: string;
  message_at: string;
  created_at: string;
}

const db = () => getDb();

export const chatMarks = {
  /** Markierungen aller Unterhaltungen eines Benutzers */
  all(userId: string): Map<string, ConvMarks> {
    const out = new Map<string, ConvMarks>();
    const get = (id: string) => {
      let m = out.get(id);
      if (!m) out.set(id, (m = { markedUnread: false, important: false, flaggedCount: 0 }));
      return m;
    };
    for (const r of db().prepare('SELECT conversation_id, marked_unread, important FROM chat_conv_marks WHERE user_id = ?').all(userId) as ConvMarkRow[]) {
      const m = get(r.conversation_id);
      m.markedUnread = !!r.marked_unread;
      m.important = !!r.important;
    }
    for (const r of db()
      .prepare('SELECT conversation_id, COUNT(*) AS n FROM chat_message_marks WHERE user_id = ? GROUP BY conversation_id')
      .all(userId) as { conversation_id: string; n: number }[]) {
      get(r.conversation_id).flaggedCount = r.n;
    }
    return out;
  },

  /** Markierungen an Unterhaltungen anbringen */
  apply<T extends ChatConversation>(c: T, marks: Map<string, ConvMarks>): T {
    const m = marks.get(c.id);
    if (!m) return c;
    return { ...c, markedUnread: m.markedUnread || undefined, important: m.important || undefined, flaggedCount: m.flaggedCount || undefined };
  },

  set(userId: string, conversationId: string, patch: { markedUnread?: boolean; important?: boolean }) {
    if (patch.markedUnread === undefined && patch.important === undefined) return;
    const cur = db().prepare('SELECT marked_unread, important FROM chat_conv_marks WHERE user_id = ? AND conversation_id = ?').get(userId, conversationId) as
      | ConvMarkRow
      | undefined;
    const unread = patch.markedUnread ?? !!cur?.marked_unread;
    const important = patch.important ?? !!cur?.important;
    if (!unread && !important) {
      db().prepare('DELETE FROM chat_conv_marks WHERE user_id = ? AND conversation_id = ?').run(userId, conversationId);
      return;
    }
    db()
      .prepare(
        `INSERT INTO chat_conv_marks (user_id, conversation_id, marked_unread, important) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET marked_unread = excluded.marked_unread, important = excluded.important`,
      )
      .run(userId, conversationId, unread ? 1 : 0, important ? 1 : 0);
  },

  /** Gelesen gemeldet → Markierung „ungelesen“ fällt weg. true = war markiert */
  clearUnread(userId: string, conversationId: string): boolean {
    const r = db().prepare('SELECT marked_unread FROM chat_conv_marks WHERE user_id = ? AND conversation_id = ?').get(userId, conversationId) as
      | { marked_unread: number }
      | undefined;
    if (!r?.marked_unread) return false;
    this.set(userId, conversationId, { markedUnread: false });
    return true;
  },

  /* ─────────── Einzelne Nachrichten ─────────── */

  flaggedIds(userId: string, conversationId: string): Set<string> {
    const rows = db().prepare('SELECT message_id FROM chat_message_marks WHERE user_id = ? AND conversation_id = ?').all(userId, conversationId) as {
      message_id: string;
    }[];
    return new Set(rows.map((r) => r.message_id));
  },

  /** Markierung an Nachrichten anbringen (immer gesetzt, damit der Client zwischen „nein“ und „unbekannt“ unterscheidet) */
  applyToMessages(userId: string, conversationId: string, items: ChatMessage[]): ChatMessage[] {
    if (!items.length) return items;
    const ids = this.flaggedIds(userId, conversationId);
    return items.map((m) => ({ ...m, flagged: ids.has(m.id) }));
  },

  flag(userId: string, f: Omit<ChatFlaggedMessage, 'flaggedAt'>) {
    db()
      .prepare(
        `INSERT INTO chat_message_marks (user_id, message_id, conversation_id, seq, sender_name, excerpt, message_at) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, message_id) DO UPDATE SET seq = excluded.seq, sender_name = excluded.sender_name, excerpt = excluded.excerpt, message_at = excluded.message_at`,
      )
      .run(userId, f.messageId, f.conversationId, f.seq, f.senderName, f.excerpt.slice(0, MAX_FLAG_EXCERPT), f.messageAt);
    // Obergrenze: älteste Markierungen fallen heraus
    db()
      .prepare(
        `DELETE FROM chat_message_marks WHERE user_id = ? AND message_id NOT IN
           (SELECT message_id FROM chat_message_marks WHERE user_id = ? ORDER BY created_at DESC LIMIT ${MAX_FLAGS})`,
      )
      .run(userId, userId);
  },

  unflag(userId: string, messageId: string) {
    db().prepare('DELETE FROM chat_message_marks WHERE user_id = ? AND message_id = ?').run(userId, messageId);
  },

  flagged(userId: string): ChatFlaggedMessage[] {
    const rows = db().prepare('SELECT * FROM chat_message_marks WHERE user_id = ? ORDER BY message_at DESC').all(userId) as FlagRow[];
    return rows.map((r) => ({
      messageId: r.message_id,
      conversationId: r.conversation_id,
      seq: r.seq,
      senderName: r.sender_name,
      excerpt: r.excerpt,
      messageAt: r.message_at,
      flaggedAt: r.created_at,
    }));
  },

  /** Alles zu einer Unterhaltung entfernen (gelöscht/verlassen) */
  forgetConversation(conversationId: string, userId?: string) {
    const where = userId ? 'conversation_id = ? AND user_id = ?' : 'conversation_id = ?';
    const args = userId ? [conversationId, userId] : [conversationId];
    db().prepare(`DELETE FROM chat_conv_marks WHERE ${where}`).run(...args);
    db().prepare(`DELETE FROM chat_message_marks WHERE ${where}`).run(...args);
  },

  /** Alles zu einer Verbindung entfernen (Präfix der externen IDs) */
  forgetConnection(connectionId: string) {
    const like = `x~${connectionId.replace(/[\\%_]/g, (c) => `\\${c}`)}~%`;
    db().prepare(`DELETE FROM chat_conv_marks WHERE conversation_id LIKE ? ESCAPE '\\'`).run(like);
    db().prepare(`DELETE FROM chat_message_marks WHERE conversation_id LIKE ? ESCAPE '\\'`).run(like);
  },
};
