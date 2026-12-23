/**
 * Datenhaltung des Team-Chats: Unterhaltungen (Direkt/Gruppe), Mitglieder mit
 * Lesestand, Nachrichten (fortlaufende seq), Reaktionen und Dateianhänge.
 * Dateien liegen unter <DATA_DIR>/chat-files/<id>.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  ChatAttachment,
  ChatCall,
  ChatConversation,
  ChatInvite,
  ChatMember,
  ChatMessage,
  ChatPollInput,
  ChatReaction,
  ChatRevokedConversation,
  ChatSystemEvent,
  ChatThreadPage,
  ChatThreadSummary,
  ChatUser,
  ChatVoiceInfo,
} from '@tellr/shared';
import { CHAT_VOICE_MAX_MS, CHAT_VOICE_WAVEFORM, MENTION_ALL_HANDLES, mentionHandle, mentionsHandle } from '@tellr/shared';
import { config } from '../../config.js';
import { randomId, uuid } from '../../core/crypto.js';
import { getDb } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { uploads } from '../../core/uploads.js';
import { userGroups } from '../../core/groups.js';
import { sameTenant, tenantOf, userMovedHandlers } from '../../core/tenants.js';
import { policies } from '../../core/policies.js';
import { toUser, type UserRow } from '../../core/users.js';
import { tellrCalls } from './calls.js';
import { chatMarks } from './marks.js';
import { chatPolls, normalizePollInput } from './polls.js';
import { chatStatus } from './status.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

/** Eingrenzung der Nachrichtensuche: in einer Unterhaltung und/oder mit einer Person */
export interface ChatSearchScope {
  conversationId?: string;
  userId?: string;
}

export const migrations = [
  {
    id: 'chat-001',
    sql: `
      CREATE TABLE chat_conversations (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT,
        description TEXT,
        direct_key TEXT UNIQUE,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        last_message_at TEXT NOT NULL DEFAULT (${ISO_NOW})
      );
      CREATE TABLE chat_members (
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL DEFAULT 'member',
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        muted INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        joined_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE INDEX chat_members_user ON chat_members(user_id);
      CREATE TABLE chat_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'text',
        body TEXT NOT NULL DEFAULT '',
        reply_to TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        edited_at TEXT,
        deleted_at TEXT
      );
      CREATE INDEX chat_messages_conv ON chat_messages(conversation_id, seq);
      CREATE TABLE chat_reactions (
        message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        emoji TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (message_id, user_id, emoji)
      );
      CREATE TABLE chat_files (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        message_id TEXT REFERENCES chat_messages(id) ON DELETE CASCADE,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW})
      );
      CREATE INDEX chat_files_message ON chat_files(message_id);
      CREATE INDEX chat_files_conv ON chat_files(conversation_id);
    `,
  },
  {
    id: 'chat-002-guest-invites',
    sql: `
      CREATE TABLE chat_invites (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT REFERENCES chat_conversations(id) ON DELETE SET NULL,
        direct INTEGER NOT NULL DEFAULT 1,
        group_ids_json TEXT NOT NULL DEFAULT '[]',
        note TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_by TEXT REFERENCES users(id) ON DELETE SET NULL
      );
      CREATE INDEX chat_invites_creator ON chat_invites(created_by);
    `,
  },
  {
    // Aus einer Gruppe entfernt: bleibt beim Betroffenen als „Zugriff entzogen“ in der Liste, bis er es ausblendet
    id: 'chat-003-revoked',
    sql: `
      CREATE TABLE chat_revoked (
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT,
        revoked_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (conversation_id, user_id)
      );
      CREATE INDEX chat_revoked_user ON chat_revoked(user_id);
    `,
  },
  {
    // Kontingent für Chat-Dateien je Benutzer (Summe bei jedem Senden mit Anhang)
    id: 'chat-005-files-user',
    sql: `CREATE INDEX IF NOT EXISTS chat_files_user ON chat_files(user_id);`,
  },
  {
    // Threads: Antworten verweisen auf ihre Ausgangsnachricht; wer folgt, hat einen eigenen Lesestand je Thread
    id: 'chat-007-threads',
    sql: `
      ALTER TABLE chat_messages ADD COLUMN thread_root TEXT;
      ALTER TABLE chat_messages ADD COLUMN thread_broadcast INTEGER NOT NULL DEFAULT 0;
      CREATE INDEX chat_messages_thread ON chat_messages(thread_root, seq);
      CREATE TABLE chat_thread_members (
        root_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        last_read_seq INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (root_id, user_id)
      );
      CREATE INDEX chat_thread_members_user ON chat_thread_members(user_id, conversation_id);
    `,
  },
  {
    // Sprachnachrichten: Audio-Anhang mit Dauer und Wellenform (JSON)
    id: 'chat-008-voice',
    sql: `ALTER TABLE chat_files ADD COLUMN voice_json TEXT;`,
  },
  {
    // Mandant einer Gruppe: Neue Mitglieder kommen nur aus ihm. Bestand: Mandant des dienstältesten Gruppen-Admins.
    id: 'chat-009-group-tenant',
    sql: `
      ALTER TABLE chat_conversations ADD COLUMN tenant_id TEXT;
      UPDATE chat_conversations SET tenant_id = (
        SELECT u.tenant_id FROM chat_members m JOIN users u ON u.id = m.user_id
        WHERE m.conversation_id = chat_conversations.id AND u.is_guest = 0
        ORDER BY u.disabled, m.role = 'owner' DESC, m.joined_at LIMIT 1
      ) WHERE kind = 'group';
    `,
  },
];

/** Nachricht steht im Verlauf der Unterhaltung (keine reine Thread-Antwort) – SQL-Bedingung für Tabellen-Alias */
const inMain = (alias: string) => `(${alias}.thread_root IS NULL OR ${alias}.thread_broadcast = 1)`;

/** Höchstzahl Antworten, die ein Thread auf einmal liefert */
const THREAD_LIMIT = 500;

const fileDir = path.join(config.dataDir, 'chat-files');

/** Freier Platz, der für Datenbank & Co. immer bleiben muss */
const MIN_FREE_BYTES = 512 * 1024 * 1024;

/**
 * Chat-Anhänge bleiben dauerhaft liegen (der Upload wird danach gelöscht und zählt nicht mehr zum Upload-Kontingent) –
 * ohne eigene Grenze ließe sich über Upload → Senden in einer Schleife der Datenträger füllen.
 */
function assertChatFileSpace(userId: string, bytes: number) {
  if (config.chatFileQuotaMb > 0) {
    const guest = (db().prepare('SELECT is_guest FROM users WHERE id = ?').get(userId) as { is_guest: number } | undefined)?.is_guest;
    const quota = Math.max(Math.round((config.chatFileQuotaMb * 1024 * 1024) / (guest ? 10 : 1)), config.uploadMaxMb * 1024 * 1024);
    const used = (db().prepare('SELECT COALESCE(SUM(size), 0) AS n FROM chat_files WHERE user_id = ?').get(userId) as { n: number }).n;
    if (used + bytes > quota) {
      throw new AppError(413, 'chat_file_quota', `Speicher für Chat-Dateien erschöpft (höchstens ${Math.round(quota / 1024 / 1024)} MB) – bitte alte Anhänge löschen`);
    }
  }
  try {
    fs.mkdirSync(fileDir, { recursive: true });
    const st = fs.statfsSync(fileDir);
    if (st.bavail * st.bsize - bytes < MIN_FREE_BYTES) throw new AppError(507, 'storage_full', 'Auf dem Server ist nicht genug Speicherplatz frei');
  } catch (err) {
    if (err instanceof AppError) throw err;
  }
}
fs.mkdirSync(fileDir, { recursive: true });

export const MAX_BODY = 10_000;
export const MAX_ATTACHMENTS = 10;
export const PAGE_SIZE = 50;

/* ───────────────────────────── Zeilentypen ───────────────────────────── */

interface ConvRow {
  id: string;
  kind: 'direct' | 'group';
  name: string | null;
  description: string | null;
  direct_key: string | null;
  created_by: string | null;
  created_at: string;
  last_message_at: string;
  /** Gruppen: Mandant, aus dem neue Mitglieder kommen dürfen (siehe groupTenant) */
  tenant_id: string | null;
}

interface MemberRow {
  conversation_id: string;
  user_id: string;
  role: 'owner' | 'member';
  last_read_seq: number;
  muted: number;
  pinned: number;
  joined_at: string;
}

interface MsgRow {
  seq: number;
  id: string;
  conversation_id: string;
  user_id: string | null;
  kind: 'text' | 'system';
  body: string;
  reply_to: string | null;
  created_at: string;
  edited_at: string | null;
  deleted_at: string | null;
  thread_root: string | null;
  thread_broadcast: number;
}

const db = () => getDb();

/**
 * Mandant einer Gruppe: Er wechselt nur, wenn die Administration das letzte aktive Mitglied (kein Gast) des bisherigen
 * Mandanten umzieht – dann ist das ganze Team umgezogen. Dass jemand Mitglieder entfernt, ändert ihn nie.
 */
userMovedHandlers.push((userId, { from, to }) => {
  // Auch bei abgeschaltetem Modul; ohne die Spalte ordnet später die Migration die Gruppen zu
  if (!db().prepare(`SELECT 1 FROM pragma_table_info('chat_conversations') WHERE name = 'tenant_id'`).get()) return;
  db()
    .prepare(
      `UPDATE chat_conversations SET tenant_id = @to
       WHERE kind = 'group' AND tenant_id = @from AND id IN (SELECT conversation_id FROM chat_members WHERE user_id = @userId)
         AND NOT EXISTS (
           SELECT 1 FROM chat_members m JOIN users u ON u.id = m.user_id
           WHERE m.conversation_id = chat_conversations.id AND u.tenant_id = @from AND u.is_guest = 0 AND u.disabled = 0
         )`,
    )
    .run({ to, from, userId });
});

/** Gespeicherte Sprachnachricht-Angaben lesen (fehlerhafte ignorieren) */
function parseVoice(json: string | null): ChatVoiceInfo | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as ChatVoiceInfo;
    return typeof v?.durationMs === 'number' ? { durationMs: v.durationMs, ...(Array.isArray(v.waveform) ? { waveform: v.waveform } : {}) } : null;
  } catch {
    return null;
  }
}

/** Personen, die die Nachricht namentlich erwähnt (ohne @all & Co.) */
function personallyMentioned(body: string, memberIds: string[]): string[] {
  if (!body.includes('@')) return [];
  const stripped = body.replace(new RegExp(`(?<![\\w@.])@(${MENTION_ALL_HANDLES.join('|')})(?![\\w-])`, 'gi'), '');
  if (!stripped.includes('@') || !memberIds.length) return [];
  const rows = db().prepare(`SELECT id, email FROM users WHERE id IN (${memberIds.map(() => '?').join(',')})`).all(...memberIds) as { id: string; email: string }[];
  return rows.filter((r) => {
    const h = mentionHandle(r.email);
    return !!h && mentionsHandle(stripped, h);
  }).map((r) => r.id);
}
const now = () => new Date().toISOString();
/** Gruppen, die eine Person anlegen kann (Mitglieder sehen jede davon in ihrer Liste) */
const MAX_GROUPS_PER_USER = 500;

const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

/* ───────────────────────────── Nachrichten aufbereiten ───────────────────────────── */

function hydrate(rows: MsgRow[]): ChatMessage[] {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const ph = placeholders(ids.length);

  const files = new Map<string, ChatAttachment[]>();
  for (const f of db()
    // rowid = Einfügereihenfolge → Anhänge erscheinen in der Reihenfolge des Hochladens
    .prepare(`SELECT id, message_id, filename, content_type, size, voice_json FROM chat_files WHERE message_id IN (${ph}) ORDER BY rowid`)
    .all(...ids) as { id: string; message_id: string; filename: string; content_type: string; size: number; voice_json: string | null }[]) {
    const list = files.get(f.message_id) ?? [];
    const voice = parseVoice(f.voice_json);
    list.push({ id: f.id, filename: f.filename, contentType: f.content_type, size: f.size, ...(voice ? { voice } : {}) });
    files.set(f.message_id, list);
  }

  const reactions = new Map<string, ChatReaction[]>();
  for (const r of db()
    .prepare(`SELECT message_id, emoji, user_id FROM chat_reactions WHERE message_id IN (${ph}) ORDER BY created_at`)
    .all(...ids) as { message_id: string; emoji: string; user_id: string }[]) {
    const list = reactions.get(r.message_id) ?? [];
    const existing = list.find((x) => x.emoji === r.emoji);
    if (existing) existing.userIds.push(r.user_id);
    else list.push({ emoji: r.emoji, userIds: [r.user_id] });
    reactions.set(r.message_id, list);
  }

  const replyIds = [...new Set(rows.map((r) => r.reply_to).filter((x): x is string => !!x))];
  const replies = new Map<string, NonNullable<ChatMessage['replyTo']>>();
  if (replyIds.length) {
    for (const r of db()
      .prepare(
        `SELECT m.id, m.user_id, m.kind, m.body, m.deleted_at,
           EXISTS(SELECT 1 FROM chat_files f WHERE f.message_id = m.id) AS has_files
         FROM chat_messages m WHERE m.id IN (${placeholders(replyIds.length)})`,
      )
      .all(...replyIds) as { id: string; user_id: string | null; kind: string; body: string; deleted_at: string | null; has_files: number }[]) {
      replies.set(r.id, {
        id: r.id,
        senderId: r.user_id,
        // Systemnachrichten (z. B. Anruf-Karte mit Teilnehmenden) nicht als Auszug weiterreichen – sie werden
        // für Gastkonten gefiltert ausgeliefert (messagesFor), ein Zitat ginge daran vorbei
        body: r.deleted_at || r.kind === 'system' ? '' : r.body.slice(0, 280),
        deleted: !!r.deleted_at,
        hasAttachments: !r.deleted_at && !!r.has_files,
      });
    }
  }

  const polls = chatPolls.forMessages(rows.filter((r) => r.kind === 'text' && !r.deleted_at).map((r) => r.id));

  // Threads: Zusammenfassung an jeder Ausgangsnachricht (nur Nachrichten im Verlauf können eine sein)
  const threads = new Map<string, ChatThreadSummary>();
  const roots = rows.filter((r) => !r.thread_root && r.kind === 'text').map((r) => r.id);
  if (roots.length) {
    const rph = placeholders(roots.length);
    for (const t of db()
      .prepare(
        `SELECT thread_root, COUNT(*) AS n, MAX(created_at) AS last_at FROM chat_messages
         WHERE thread_root IN (${rph}) AND deleted_at IS NULL GROUP BY thread_root`,
      )
      .all(...roots) as { thread_root: string; n: number; last_at: string | null }[]) {
      threads.set(t.thread_root, { count: t.n, lastAt: t.last_at, participantIds: [] });
    }
    if (threads.size) {
      const tids = [...threads.keys()];
      for (const p of db()
        .prepare(
          `SELECT thread_root, user_id, MAX(seq) AS last FROM chat_messages
           WHERE thread_root IN (${placeholders(tids.length)}) AND deleted_at IS NULL AND user_id IS NOT NULL
           GROUP BY thread_root, user_id ORDER BY last DESC`,
        )
        .all(...tids) as { thread_root: string; user_id: string }[]) {
        const t = threads.get(p.thread_root)!;
        if (t.participantIds.length < 5) t.participantIds.push(p.user_id);
      }
    }
  }

  return rows.map((r) => {
    const deleted = !!r.deleted_at;
    const poll = deleted ? null : (polls.get(r.id) ?? null);
    const thread = threads.get(r.id) ?? null;
    return {
      id: r.id,
      seq: r.seq,
      conversationId: r.conversation_id,
      senderId: r.user_id,
      kind: r.kind,
      body: deleted ? '' : r.body,
      createdAt: r.created_at,
      editedAt: r.edited_at,
      deleted,
      replyTo: r.reply_to ? (replies.get(r.reply_to) ?? { id: r.reply_to, senderId: null, body: '', deleted: true, hasAttachments: false }) : null,
      attachments: deleted ? [] : (files.get(r.id) ?? []),
      reactions: deleted ? [] : (reactions.get(r.id) ?? []),
      ...(poll ? { poll } : {}),
      ...(thread ? { thread } : {}),
      ...(r.thread_root ? { threadRootId: r.thread_root, threadBroadcast: !!r.thread_broadcast } : {}),
    };
  });
}

function messageRow(id: string): MsgRow | undefined {
  return db().prepare('SELECT * FROM chat_messages WHERE id = ?').get(id) as MsgRow | undefined;
}

/* ───────────────────────────── Dateien ───────────────────────────── */

function removeFiles(where: string, ...params: unknown[]) {
  const rows = db().prepare(`SELECT id FROM chat_files WHERE ${where}`).all(...params) as { id: string }[];
  for (const r of rows) fs.rmSync(path.join(fileDir, r.id), { force: true });
  db().prepare(`DELETE FROM chat_files WHERE ${where}`).run(...params);
}

/* ───────────────────────────── Store ───────────────────────────── */

export const chatStore = {
  /* ─────────── Benutzerverzeichnis ─────────── */

  /**
   * Wen darf viewerId im Chat sehen (Verzeichnis, neue Chats, Mitglieder hinzufügen, Anrufe)?
   * - immer sich selbst, Personen aus gemeinsamen Unterhaltungen und Gruppen (Admin) sowie
   *   die einladende bzw. selbst eingeladene Personen
   * - interne Benutzer zusätzlich alle anderen internen Benutzer (Gäste nur über die Punkte oben)
   * Mandanten: alles nur im eigenen Mandanten. Einzige Ausnahme sind Mitglieder bestehender gemeinsamer
   * Unterhaltungen (z. B. nach dem Verschieben in einen anderen Mandanten) – sie bleiben für Namen sichtbar.
   * Mit reach (neue Chats, Mitglieder, Anrufe) gilt auch für sie der eigene Mandant: über Mandantengrenzen
   * hinweg lässt sich niemand neu erreichen.
   */
  visibleUserIds(viewerId: string, opts: { reach?: boolean } = {}): Set<string> {
    const me = db().prepare('SELECT is_guest, invited_by, tenant_id FROM users WHERE id = ?').get(viewerId) as
      | { is_guest: number; invited_by: string | null; tenant_id: string }
      | undefined;
    if (!me) return new Set();
    const rows = db()
      .prepare(
        `SELECT u.id FROM users u
         WHERE u.id = @me
            OR (u.tenant_id = @tenant AND (
                 (@guest = 0 AND u.is_guest = 0)
              OR u.id = @invitedBy
              OR u.invited_by = @me
              OR EXISTS (SELECT 1 FROM user_group_members a JOIN user_group_members b ON b.group_id = a.group_id
                         WHERE a.user_id = @me AND b.user_id = u.id)))
            OR ((@reach = 0 OR u.tenant_id = @tenant)
                AND EXISTS (SELECT 1 FROM chat_members a JOIN chat_members b ON b.conversation_id = a.conversation_id
                            WHERE a.user_id = @me AND b.user_id = u.id))`,
      )
      .all({ me: viewerId, guest: me.is_guest ? 1 : 0, invitedBy: me.invited_by, tenant: me.tenant_id, reach: opts.reach ? 1 : 0 }) as { id: string }[];
    return new Set(rows.map((r) => r.id));
  },

  /**
   * Benutzerverzeichnis; mit viewerId nur die für diese Person sichtbaren Benutzer. Personen aus anderen Mandanten
   * (nur noch als Mitglied bestehender Unterhaltungen sichtbar) erscheinen ohne Online-Status und Statusnachricht
   * und als „foreign“ (nicht auswählbar). Ohne viewerId (Mitgliederliste einer Unterhaltung): viewerTenant = Mandant,
   * aus dessen Sicht „foreign“ markiert wird.
   */
  directory(online: Set<string>, viewerId?: string, opts: { viewerTenant?: string } = {}): ChatUser[] {
    const visible = viewerId ? this.visibleUserIds(viewerId) : null;
    const viewerTenant =
      opts.viewerTenant ?? (viewerId ? (db().prepare('SELECT tenant_id FROM users WHERE id = ?').get(viewerId) as { tenant_id: string } | undefined)?.tenant_id : undefined);
    const rows = (db().prepare('SELECT * FROM users ORDER BY name COLLATE NOCASE').all() as UserRow[]).filter((r) => !visible || visible.has(r.id));
    const statuses = chatStatus.effectiveMap();
    return rows.map((r) => {
      const u = toUser(r);
      const profile = JSON.parse(r.profile_json || '{}') as { jobTitle?: string; department?: string };
      const foreign = !!viewerTenant && r.tenant_id !== viewerTenant;
      return {
        id: u.id,
        name: u.name,
        email: u.email,
        avatarUrl: u.avatarUrl,
        online: !foreign && online.has(u.id),
        jobTitle: profile.jobTitle || undefined,
        department: profile.department || undefined,
        disabled: !!r.disabled || undefined,
        mention: foreign ? undefined : mentionHandle(u.email),
        guest: !!r.is_guest || undefined,
        // Gesperrte Konten und Personen anderer Mandanten zeigen keinen Status
        status: r.disabled || foreign ? null : (statuses.get(u.id) ?? null),
        ...(foreign ? { foreign: true } : {}),
      };
    });
  },

  /**
   * Aktive (nicht gesperrte) Benutzer-IDs aus einer Liste; mit viewerId nur die für diese Person erreichbaren
   * (sichtbar und im eigenen Mandanten – neue Chats, Mitglieder, Anrufe)
   */
  activeUserIds(ids: string[], viewerId?: string): string[] {
    if (!ids.length) return [];
    const rows = db()
      .prepare(`SELECT id FROM users WHERE disabled = 0 AND id IN (${placeholders(ids.length)})`)
      .all(...ids) as { id: string }[];
    const visible = viewerId ? this.visibleUserIds(viewerId, { reach: true }) : null;
    return rows.map((r) => r.id).filter((id) => !visible || visible.has(id));
  },

  /* ─────────── Mitgliedschaft ─────────── */

  member(conversationId: string, userId: string): MemberRow | undefined {
    return db().prepare('SELECT * FROM chat_members WHERE conversation_id = ? AND user_id = ?').get(conversationId, userId) as MemberRow | undefined;
  },

  /**
   * Gruppen verwalten (anlegen, umbenennen, Beschreibung, Mitglieder hinzufügen/entfernen, Rollen) nur ohne Gastkonto –
   * Gäste (per Einladung, auch zum Gast herabgestufte Konten) schreiben nur mit und können eine Gruppe verlassen
   */
  requireNotGuest(userId: string, message = 'Gäste können Gruppen nicht verwalten') {
    const u = db().prepare('SELECT is_guest FROM users WHERE id = ?').get(userId) as { is_guest: number } | undefined;
    if (!u || u.is_guest) throw new AppError(403, 'guest_forbidden', message);
  },

  /**
   * Schreiben (Nachrichten, Umfragen, neuer Anruf): Direktnachrichten mit einer Person, die inzwischen zu einem
   * anderen Mandanten gehört, bleiben lesbar, nehmen aber nichts Neues mehr an. Gruppen bleiben für ihre
   * bestehenden Mitglieder nutzbar (neue Mitglieder nur aus dem eigenen Mandanten, siehe activeUserIds).
   */
  requireWritable(conversationId: string, userId: string) {
    const conv = this.conversationRow(conversationId);
    if (conv.kind !== 'direct') return;
    const foreign = db()
      .prepare(
        `SELECT 1 FROM chat_members m JOIN users u ON u.id = m.user_id
         WHERE m.conversation_id = ? AND m.user_id != ? AND u.tenant_id != (SELECT tenant_id FROM users WHERE id = ?) LIMIT 1`,
      )
      .get(conversationId, userId, userId);
    if (foreign) throw new AppError(403, 'tenant_readonly', 'Diese Person gehört zu einem anderen Mandanten – die Unterhaltung ist nur noch lesbar');
  },

  /** Wirft 404, wenn der Benutzer kein Mitglied ist (Existenz wird nicht verraten) */
  requireMember(conversationId: string, userId: string): MemberRow {
    const m = this.member(conversationId, userId);
    if (!m) throw new NotFoundError('Unterhaltung');
    return m;
  },

  memberIds(conversationId: string): string[] {
    return (db().prepare('SELECT user_id FROM chat_members WHERE conversation_id = ?').all(conversationId) as { user_id: string }[]).map((r) => r.user_id);
  },

  conversationRow(id: string): ConvRow {
    const r = db().prepare('SELECT * FROM chat_conversations WHERE id = ?').get(id) as ConvRow | undefined;
    if (!r) throw new NotFoundError('Unterhaltung');
    return r;
  },

  /* ─────────── Unterhaltungen ─────────── */

  list(userId: string, onlyId?: string): ChatConversation[] {
    const rows = db()
      .prepare(
        `SELECT c.*, m.role, m.last_read_seq, m.muted, m.pinned,
           (SELECT MAX(x.seq) FROM chat_messages x WHERE x.conversation_id = c.id AND ${inMain('x')}) AS last_seq,
           (SELECT COUNT(*) FROM chat_messages x
              WHERE x.conversation_id = c.id AND x.seq > m.last_read_seq AND x.kind = 'text'
                AND x.deleted_at IS NULL AND x.user_id IS NOT m.user_id AND ${inMain('x')}) AS unread,
           (SELECT COUNT(*) FROM chat_thread_members t
              JOIN chat_messages x ON x.thread_root = t.root_id AND x.seq > t.last_read_seq
              WHERE t.user_id = m.user_id AND t.conversation_id = c.id AND x.deleted_at IS NULL
                AND x.user_id IS NOT m.user_id AND x.thread_broadcast = 0) AS thread_unread
         FROM chat_conversations c
         JOIN chat_members m ON m.conversation_id = c.id AND m.user_id = ?
         ${onlyId ? 'WHERE c.id = ?' : ''}
         ORDER BY c.last_message_at DESC`,
      )
      .all(...(onlyId ? [userId, onlyId] : [userId])) as (ConvRow & {
      role: 'owner' | 'member';
      last_read_seq: number;
      muted: number;
      pinned: number;
      last_seq: number | null;
      unread: number;
      thread_unread: number;
    })[];
    // Leere Direktnachrichten nur beim Ersteller anzeigen (sonst erscheint jede angeklickte Person beim Gegenüber)
    const visible = rows.filter((r) => onlyId || r.kind !== 'direct' || r.last_seq !== null || r.created_by === userId);
    if (!visible.length) return [];

    const ids = visible.map((r) => r.id);
    const members = new Map<string, ChatMember[]>();
    for (const m of db()
      .prepare(`SELECT * FROM chat_members WHERE conversation_id IN (SELECT value FROM json_each(?)) ORDER BY joined_at`)
      .all(JSON.stringify(ids)) as MemberRow[]) {
      const list = members.get(m.conversation_id) ?? [];
      list.push({ userId: m.user_id, role: m.role, lastReadSeq: m.last_read_seq, joinedAt: m.joined_at });
      members.set(m.conversation_id, list);
    }

    const lastSeqs = visible.map((r) => r.last_seq).filter((x): x is number => x !== null);
    const last = new Map<string, ChatMessage>();
    if (lastSeqs.length) {
      // In Teilen: SQLite nimmt höchstens 32 766 Werte je Abfrage an (auch in den Abfragen zu den Nachrichten)
      for (let i = 0; i < lastSeqs.length; i += 5000) {
        const msgRows = db()
          .prepare('SELECT * FROM chat_messages WHERE seq IN (SELECT value FROM json_each(?))')
          .all(JSON.stringify(lastSeqs.slice(i, i + 5000))) as MsgRow[];
        for (const m of this.messagesFor(hydrate(msgRows), userId)) last.set(m.conversationId, m);
      }
    }

    const callView = (conversationId: string): ChatCall | null => {
      const call = tellrCalls.get(conversationId);
      return call ? this.callFor(call, userId) : null;
    };

    const marks = chatMarks.all(userId);
    return visible.map((r) =>
      chatMarks.apply(
        {
          id: r.id,
          kind: r.kind,
          name: r.name,
          description: r.description,
          createdAt: r.created_at,
          lastMessageAt: r.last_message_at,
          members: members.get(r.id) ?? [],
          lastMessage: last.get(r.id) ?? null,
          unread: r.unread,
          muted: !!r.muted,
          pinned: !!r.pinned,
          myRole: r.role,
          call: callView(r.id),
          ...(r.thread_unread ? { threadUnread: r.thread_unread } : {}),
        },
        marks,
      ),
    );
  },

  /**
   * Laufender Anruf für eine Person: Gastkonten sehen nur Teilnehmende, die sie auch im Chat sehen (wie beim
   * Online-Status) – im Anruf können Eingeladene sein, die nicht zur Unterhaltung gehören.
   */
  callFor(call: ChatCall, viewerId: string): ChatCall {
    const me = db().prepare('SELECT is_guest FROM users WHERE id = ?').get(viewerId) as { is_guest: number } | undefined;
    if (me && !me.is_guest) return call;
    const visible = this.visibleUserIds(viewerId);
    return { ...call, participantIds: call.participantIds.filter((id) => visible.has(id)) };
  },

  /**
   * Nachrichten für eine Person: Gastkonten sehen auf Anruf-Karten (Systemnachricht „call“) nur Teilnehmende,
   * die sie auch im Chat sehen – im Anruf können Eingeladene gewesen sein, die nicht zur Unterhaltung gehören.
   * Alle anderen Nachrichten (und alle für interne Benutzer) bleiben unverändert.
   */
  messagesFor(items: ChatMessage[], viewerId: string): ChatMessage[] {
    return this.personalize(this.callCardsFor(items, viewerId), viewerId);
  },

  /**
   * Persönliche Angaben je Person: eigene Stimmen in Umfragen, ungelesene Antworten in Threads,
   * denen man folgt, und bei Thread-Antworten, ob man dem Thread folgt (Benachrichtigungen).
   */
  personalize(items: ChatMessage[], viewerId: string): ChatMessage[] {
    const pollIds = items.filter((m) => m.poll).map((m) => m.id);
    const rootIds = [...new Set(items.flatMap((m) => [...(m.thread ? [m.id] : []), ...(m.threadRootId ? [m.threadRootId] : [])]))];
    if (!pollIds.length && !rootIds.length) return items;
    const votes = chatPolls.myVotesFor(pollIds, viewerId);
    const follow = new Map<string, number>();
    const unread = new Map<string, number>();
    if (rootIds.length) {
      const ph = placeholders(rootIds.length);
      for (const r of db().prepare(`SELECT root_id, last_read_seq FROM chat_thread_members WHERE user_id = ? AND root_id IN (${ph})`).all(viewerId, ...rootIds) as {
        root_id: string;
        last_read_seq: number;
      }[])
        follow.set(r.root_id, r.last_read_seq);
      if (follow.size) {
        const fids = [...follow.keys()];
        for (const r of db()
          .prepare(
            `SELECT x.thread_root, COUNT(*) AS n FROM chat_messages x JOIN chat_thread_members t ON t.root_id = x.thread_root AND t.user_id = ?
             WHERE x.thread_root IN (${placeholders(fids.length)}) AND x.seq > t.last_read_seq AND x.deleted_at IS NULL
               AND x.user_id IS NOT ? AND x.thread_broadcast = 0
             GROUP BY x.thread_root`,
          )
          .all(viewerId, ...fids, viewerId) as { thread_root: string; n: number }[])
          unread.set(r.thread_root, r.n);
      }
    }
    return items.map((m) => {
      let out = m;
      if (m.poll) out = { ...out, poll: { ...m.poll, myVotes: votes.get(m.id) ?? [] } };
      if (m.thread) out = { ...out, thread: { ...m.thread, following: follow.has(m.id), unread: unread.get(m.id) ?? 0 } };
      if (m.threadRootId) out = { ...out, threadFollowing: follow.has(m.threadRootId) };
      return out;
    });
  },

  /** Anruf-Karten für Gastkonten auf sichtbare Teilnehmende beschränken (siehe messagesFor) */
  callCardsFor(items: ChatMessage[], viewerId: string): ChatMessage[] {
    if (!items.some((m) => m.kind === 'system' && m.body.includes('"call"'))) return items;
    const me = db().prepare('SELECT is_guest FROM users WHERE id = ?').get(viewerId) as { is_guest: number } | undefined;
    if (me && !me.is_guest) return items;
    let visible: Set<string> | null = null;
    return items.map((m) => {
      if (m.kind !== 'system' || m.deleted) return m;
      let event: ChatSystemEvent;
      try {
        event = JSON.parse(m.body) as ChatSystemEvent;
      } catch {
        return m;
      }
      if (event?.action !== 'call' || !event.call || !Array.isArray(event.call.participantIds)) return m;
      visible ??= this.visibleUserIds(viewerId);
      const call = { ...event.call, participantIds: event.call.participantIds.filter((id) => visible!.has(id)) };
      return { ...m, body: JSON.stringify({ ...event, call }) };
    });
  },

  /** Eine Nachricht für eine Person (siehe messagesFor) */
  messageFor(m: ChatMessage, viewerId: string): ChatMessage {
    return this.messagesFor([m], viewerId)[0]!;
  },

  get(conversationId: string, userId: string): ChatConversation {
    this.requireMember(conversationId, userId);
    const c = this.list(userId, conversationId)[0];
    if (!c) throw new NotFoundError('Unterhaltung');
    return c;
  },

  /** Direktnachricht holen oder anlegen. created = neu angelegt · trusted = ohne Sichtbarkeitsprüfung (Einladungslink) */
  openDirect(userId: string, otherId: string, opts: { trusted?: boolean } = {}): { id: string; created: boolean } {
    if (userId === otherId) throw new BadRequestError('Wähle eine andere Person aus');
    if (!this.activeUserIds([otherId], opts.trusted ? undefined : userId).length) throw new NotFoundError('Benutzer');
    const key = [userId, otherId].sort().join(':');
    const existing = db().prepare('SELECT id FROM chat_conversations WHERE direct_key = ?').get(key) as { id: string } | undefined;
    if (existing) {
      // Falls ein Mitglied (z. B. nach Löschen/Neuanlage) fehlt, wieder aufnehmen
      for (const id of [userId, otherId]) {
        db().prepare('INSERT OR IGNORE INTO chat_members (conversation_id, user_id, role) VALUES (?, ?, ?)').run(existing.id, id, 'member');
      }
      return { id: existing.id, created: false };
    }
    const id = uuid();
    db().transaction(() => {
      db().prepare('INSERT INTO chat_conversations (id, kind, direct_key, created_by) VALUES (?, ?, ?, ?)').run(id, 'direct', key, userId);
      const ins = db().prepare('INSERT INTO chat_members (conversation_id, user_id, role) VALUES (?, ?, ?)');
      ins.run(id, userId, 'member');
      ins.run(id, otherId, 'member');
    })();
    return { id, created: true };
  },

  createGroup(userId: string, input: { name: string; description?: string | null; memberIds: string[] }): string {
    this.requireNotGuest(userId, 'Gäste können keine Gruppen anlegen');
    const name = input.name.trim();
    if (!name) throw new BadRequestError('Bitte einen Gruppennamen angeben');
    const { n } = db().prepare(`SELECT COUNT(*) AS n FROM chat_conversations WHERE kind = 'group' AND created_by = ?`).get(userId) as { n: number };
    if (n >= MAX_GROUPS_PER_USER) throw new BadRequestError(`Du hast schon ${n} Gruppen angelegt – bitte nicht mehr benötigte löschen`);
    const others = this.activeUserIds([...new Set(input.memberIds)].filter((id) => id !== userId), userId);
    const id = uuid();
    db().transaction(() => {
      db()
        .prepare('INSERT INTO chat_conversations (id, kind, name, description, created_by, tenant_id) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, 'group', name, input.description?.trim() || null, userId, tenantOf(userId));
      const ins = db().prepare('INSERT INTO chat_members (conversation_id, user_id, role) VALUES (?, ?, ?)');
      ins.run(id, userId, 'owner');
      for (const o of others) ins.run(id, o, 'member');
      this.addSystemMessage(id, { action: 'created', actorId: userId, name });
      if (others.length) this.addSystemMessage(id, { action: 'added', actorId: userId, userIds: others });
    })();
    return id;
  },

  update(conversationId: string, userId: string, patch: { name?: string; description?: string | null }): ChatMessage | null {
    this.requireMember(conversationId, userId);
    const c = this.conversationRow(conversationId);
    if (c.kind !== 'group') throw new BadRequestError('Direktnachrichten haben keinen Namen');
    this.requireNotGuest(userId, 'Gäste können Name und Beschreibung der Gruppe nicht ändern');
    let sys: ChatMessage | null = null;
    db().transaction(() => {
      if (patch.name !== undefined) {
        const name = patch.name.trim();
        if (!name) throw new BadRequestError('Bitte einen Gruppennamen angeben');
        if (name !== c.name) {
          db().prepare('UPDATE chat_conversations SET name = ? WHERE id = ?').run(name, conversationId);
          sys = this.addSystemMessage(conversationId, { action: 'renamed', actorId: userId, name });
        }
      }
      if (patch.description !== undefined) {
        db().prepare('UPDATE chat_conversations SET description = ? WHERE id = ?').run(patch.description?.trim() || null, conversationId);
      }
    })();
    return sys;
  },

  setPrefs(conversationId: string, userId: string, prefs: { muted?: boolean; pinned?: boolean }) {
    const m = this.requireMember(conversationId, userId);
    db()
      .prepare('UPDATE chat_members SET muted = ?, pinned = ? WHERE conversation_id = ? AND user_id = ?')
      .run(prefs.muted === undefined ? m.muted : prefs.muted ? 1 : 0, prefs.pinned === undefined ? m.pinned : prefs.pinned ? 1 : 0, conversationId, userId);
  },

  /** Mandant einer Gruppe; ohne Eintrag (z. B. bisher nur Gäste) der des dienstältesten Gruppen-Admins */
  groupTenant(conversationId: string): string | null {
    const c = this.conversationRow(conversationId);
    if (c.tenant_id) return c.tenant_id;
    const row = db()
      .prepare(
        `SELECT u.tenant_id FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.conversation_id = ? AND u.is_guest = 0
         ORDER BY m.role = 'owner' DESC, m.joined_at LIMIT 1`,
      )
      .get(conversationId) as { tenant_id: string } | undefined;
    if (row) db().prepare('UPDATE chat_conversations SET tenant_id = ? WHERE id = ?').run(row.tenant_id, conversationId);
    return row?.tenant_id ?? null;
  },

  /** Personen in eine Gruppe holen (hinzufügen, einladen) nur, wer selbst zum Mandanten der Gruppe gehört – nicht nach einem Umzug */
  mayInviteTo(conversationId: string, userId: string): boolean {
    return this.groupTenant(conversationId) === tenantOf(userId);
  },

  requireInviteTo(conversationId: string, userId: string) {
    if (!this.mayInviteTo(conversationId, userId)) {
      throw new AppError(403, 'tenant_mismatch', 'Die Gruppe gehört zu einem anderen Mandanten – du kannst niemanden hinzufügen');
    }
  },

  addMembers(conversationId: string, actorId: string, userIds: string[]): { added: string[]; message: ChatMessage | null } {
    this.requireMember(conversationId, actorId);
    const c = this.conversationRow(conversationId);
    if (c.kind !== 'group') throw new BadRequestError('Mitglieder lassen sich nur zu Gruppen hinzufügen');
    this.requireNotGuest(actorId, 'Gäste können keine Mitglieder hinzufügen');
    this.requireInviteTo(conversationId, actorId);
    const current = new Set(this.memberIds(conversationId));
    const added = this.activeUserIds([...new Set(userIds)].filter((id) => !current.has(id)), actorId);
    if (!added.length) return { added, message: null };
    let message: ChatMessage | null = null;
    db().transaction(() => {
      // Neue Mitglieder sehen den Verlauf, starten aber ohne ungelesene Nachrichten
      const maxSeq = this.maxSeq(conversationId);
      const ins = db().prepare('INSERT INTO chat_members (conversation_id, user_id, role, last_read_seq) VALUES (?, ?, ?, ?)');
      for (const id of added) ins.run(conversationId, id, 'member', maxSeq);
      const unrevoke = db().prepare('DELETE FROM chat_revoked WHERE conversation_id = ? AND user_id = ?');
      for (const id of added) unrevoke.run(conversationId, id);
      message = this.addSystemMessage(conversationId, { action: 'added', actorId, userIds: added });
    })();
    return { added, message };
  },

  /**
   * Mitglied entfernen bzw. Gruppe verlassen (actor === target).
   * Ergebnis: deleted = Gruppe ohne Mitglieder wurde gelöscht.
   */
  removeMember(conversationId: string, actorId: string, targetId: string): { deleted: boolean; message: ChatMessage | null } {
    const actor = this.requireMember(conversationId, actorId);
    const c = this.conversationRow(conversationId);
    if (c.kind !== 'group') throw new BadRequestError('Direktnachrichten können nicht verlassen werden');
    const leaving = actorId === targetId;
    if (!leaving && actor.role !== 'owner') throw new AppError(403, 'forbidden', 'Nur Gruppen-Admins können Mitglieder entfernen');
    // Auch als Gruppen-Admin (z. B. vor der Herabstufung zum Gast) – verlassen dürfen Gäste
    if (!leaving) this.requireNotGuest(actorId, 'Gäste können keine Mitglieder entfernen');
    if (!this.member(conversationId, targetId)) throw new NotFoundError('Mitglied');

    let deleted = false;
    let message: ChatMessage | null = null;
    db().transaction(() => {
      db().prepare('DELETE FROM chat_members WHERE conversation_id = ? AND user_id = ?').run(conversationId, targetId);
      chatMarks.forgetConversation(conversationId, targetId);
      if (!leaving) {
        db()
          .prepare(`INSERT OR REPLACE INTO chat_revoked (conversation_id, user_id, name, revoked_at) VALUES (?, ?, ?, ${ISO_NOW})`)
          .run(conversationId, targetId, c.name);
      }
      const rest = db().prepare('SELECT * FROM chat_members WHERE conversation_id = ? ORDER BY joined_at').all(conversationId) as MemberRow[];
      if (!rest.length) {
        this.deleteConversation(conversationId);
        deleted = true;
        return;
      }
      // Ohne Admin bleibt keine Gruppe zurück: dienstältestes Mitglied ohne Gastkonto übernimmt (nur Gäste übrig → ältester Gast)
      if (!rest.some((m) => m.role === 'owner')) {
        const guests = new Set(
          (db()
            .prepare(`SELECT id FROM users WHERE is_guest = 1 AND id IN (${placeholders(rest.length)})`)
            .all(...rest.map((m) => m.user_id)) as { id: string }[]).map((r) => r.id),
        );
        const heir = rest.find((m) => !guests.has(m.user_id)) ?? rest[0]!;
        db().prepare(`UPDATE chat_members SET role = 'owner' WHERE conversation_id = ? AND user_id = ?`).run(conversationId, heir.user_id);
      }
      message = this.addSystemMessage(conversationId, leaving ? { action: 'left', actorId } : { action: 'removed', actorId, userIds: [targetId] });
    })();
    return { deleted, message };
  },

  /** Gruppen, aus denen der Benutzer entfernt wurde (Name zum Zeitpunkt der Entfernung) */
  revoked(userId: string): ChatRevokedConversation[] {
    return (
      db().prepare('SELECT conversation_id, name, revoked_at FROM chat_revoked WHERE user_id = ? ORDER BY revoked_at DESC').all(userId) as {
        conversation_id: string;
        name: string | null;
        revoked_at: string;
      }[]
    ).map((r) => ({ id: r.conversation_id, name: r.name, revokedAt: r.revoked_at }));
  },

  /** Hinweis „Zugriff entzogen“ ausblenden */
  dismissRevoked(userId: string, conversationId: string) {
    db().prepare('DELETE FROM chat_revoked WHERE conversation_id = ? AND user_id = ?').run(conversationId, userId);
  },

  setRole(conversationId: string, actorId: string, targetId: string, role: 'owner' | 'member') {
    const actor = this.requireMember(conversationId, actorId);
    if (actor.role !== 'owner') throw new AppError(403, 'forbidden', 'Nur Gruppen-Admins können Rollen ändern');
    this.requireNotGuest(actorId, 'Gäste können keine Rollen ändern');
    if (!this.member(conversationId, targetId)) throw new NotFoundError('Mitglied');
    if (role === 'owner') {
      const guest = (db().prepare('SELECT is_guest FROM users WHERE id = ?').get(targetId) as { is_guest: number } | undefined)?.is_guest;
      if (guest) throw new BadRequestError('Gäste können keine Gruppen-Admins werden');
    }
    if (role === 'member') {
      const owners = (db().prepare(`SELECT COUNT(*) AS n FROM chat_members WHERE conversation_id = ? AND role = 'owner'`).get(conversationId) as { n: number }).n;
      const target = this.member(conversationId, targetId)!;
      if (target.role === 'owner' && owners <= 1) throw new BadRequestError('Eine Gruppe braucht mindestens einen Admin');
    }
    db().prepare('UPDATE chat_members SET role = ? WHERE conversation_id = ? AND user_id = ?').run(role, conversationId, targetId);
  },

  deleteConversation(conversationId: string) {
    removeFiles('conversation_id = ?', conversationId);
    db().prepare('DELETE FROM chat_conversations WHERE id = ?').run(conversationId);
    chatMarks.forgetConversation(conversationId);
  },

  /** Gruppen ohne Mitglieder (z. B. nach dem Löschen von Benutzern) entfernen */
  cleanupOrphans(): number {
    const rows = db()
      .prepare('SELECT id FROM chat_conversations c WHERE NOT EXISTS (SELECT 1 FROM chat_members m WHERE m.conversation_id = c.id)')
      .all() as { id: string }[];
    for (const r of rows) this.deleteConversation(r.id);
    return rows.length;
  },

  /* ─────────── Nachrichten ─────────── */

  maxSeq(conversationId: string): number {
    return (db().prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM chat_messages WHERE conversation_id = ?').get(conversationId) as { s: number }).s;
  },

  messages(conversationId: string, opts: { before?: number; limit?: number }): { items: ChatMessage[]; hasMore: boolean } {
    const limit = Math.min(Math.max(opts.limit ?? PAGE_SIZE, 1), 200);
    const rows = db()
      .prepare(
        `SELECT * FROM chat_messages m WHERE conversation_id = ? AND ${inMain('m')} ${opts.before ? 'AND seq < ?' : ''} ORDER BY seq DESC LIMIT ?`,
      )
      .all(...(opts.before ? [conversationId, opts.before, limit + 1] : [conversationId, limit + 1])) as MsgRow[];
    const hasMore = rows.length > limit;
    return { items: hydrate(rows.slice(0, limit).reverse()), hasMore };
  },

  message(id: string): ChatMessage {
    const r = messageRow(id);
    if (!r) throw new NotFoundError('Nachricht');
    return hydrate([r])[0]!;
  },

  addSystemMessage(conversationId: string, event: ChatSystemEvent): ChatMessage {
    const id = uuid();
    const ts = now();
    db()
      .prepare(`INSERT INTO chat_messages (id, conversation_id, user_id, kind, body, created_at) VALUES (?, ?, NULL, 'system', ?, ?)`)
      .run(id, conversationId, JSON.stringify(event), ts);
    db().prepare('UPDATE chat_conversations SET last_message_at = ? WHERE id = ?').run(ts, conversationId);
    return this.message(id);
  },

  /** Systemnachricht nachträglich ändern (z. B. Anruf-Karte bei Anrufende) */
  updateSystemMessage(id: string, event: ChatSystemEvent): ChatMessage {
    db().prepare(`UPDATE chat_messages SET body = ? WHERE id = ? AND kind = 'system'`).run(JSON.stringify(event), id);
    return this.message(id);
  },

  send(
    conversationId: string,
    userId: string,
    input: { body: string; replyToId?: string | null; uploadIds?: string[]; threadRootId?: string | null; threadBroadcast?: boolean; voice?: ChatVoiceInfo | null },
  ): ChatMessage {
    this.requireMember(conversationId, userId);
    this.requireWritable(conversationId, userId);
    const body = input.body.replace(/(?<!\s)\s+$/, '').replace(/^\s*\n/, '');
    const uploadIds = [...new Set(input.uploadIds ?? [])];
    if (!body.trim() && !uploadIds.length) throw new BadRequestError('Leere Nachricht');
    if (body.length > MAX_BODY) throw new BadRequestError(`Nachricht zu lang (max. ${MAX_BODY} Zeichen)`);
    if (uploadIds.length > MAX_ATTACHMENTS) throw new BadRequestError(`Höchstens ${MAX_ATTACHMENTS} Dateien pro Nachricht`);
    let replyTo: string | null = null;
    if (input.replyToId) {
      const target = messageRow(input.replyToId);
      if (!target || target.conversation_id !== conversationId) throw new BadRequestError('Bezugsnachricht nicht gefunden');
      replyTo = target.id;
    }
    // Thread: Antwort auf eine Antwort landet im Thread der Ausgangsnachricht
    let threadRoot: string | null = null;
    if (input.threadRootId) {
      let root = messageRow(input.threadRootId);
      if (root?.thread_root) root = messageRow(root.thread_root);
      if (!root || root.conversation_id !== conversationId || root.kind !== 'text') throw new BadRequestError('Ausgangsnachricht des Threads nicht gefunden');
      threadRoot = root.id;
    }
    const broadcast = !!threadRoot && !!input.threadBroadcast;
    const inMainView = !threadRoot || broadcast;
    // Uploads vorab lesen (wirft 404 bei fremden/abgelaufenen IDs, bevor etwas gespeichert wird)
    const files = uploadIds.map((id) => ({ uploadId: id, ...uploads.get(userId, id) }));
    // Sprachnachricht: genau eine Audio-Aufnahme mit plausibler Dauer
    let voiceJson: string | null = null;
    if (input.voice) {
      const f = files[0];
      if (files.length !== 1 || !f || !/^(audio\/|video\/(webm|mp4|ogg)\b)/i.test(f.contentType)) throw new BadRequestError('Eine Sprachnachricht besteht aus genau einer Audio-Aufnahme');
      const durationMs = Math.round(input.voice.durationMs);
      if (!Number.isFinite(durationMs) || durationMs < 0 || durationMs > CHAT_VOICE_MAX_MS + 5_000) throw new BadRequestError('Sprachnachrichten dürfen höchstens 5 Minuten lang sein');
      const waveform = (input.voice.waveform ?? []).slice(0, CHAT_VOICE_WAVEFORM).map((v) => Math.max(0, Math.min(100, Math.round(Number(v) || 0))));
      voiceJson = JSON.stringify({ durationMs, ...(waveform.length ? { waveform } : {}) });
    }
    if (files.length) assertChatFileSpace(userId, files.reduce((n, f) => n + f.data.length, 0));

    const id = uuid();
    const ts = now();
    const written: string[] = [];
    try {
      db().transaction(() => {
        const res = db()
          .prepare(
            `INSERT INTO chat_messages (id, conversation_id, user_id, kind, body, reply_to, created_at, thread_root, thread_broadcast) VALUES (?, ?, ?, 'text', ?, ?, ?, ?, ?)`,
          )
          .run(id, conversationId, userId, body, replyTo, ts, threadRoot, broadcast ? 1 : 0);
        const seq = Number(res.lastInsertRowid);
        for (const f of files) {
          const fileId = uuid();
          fs.writeFileSync(path.join(fileDir, fileId), f.data);
          written.push(fileId);
          db()
            .prepare('INSERT INTO chat_files (id, conversation_id, message_id, user_id, filename, content_type, size, voice_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
            .run(fileId, conversationId, id, userId, f.filename, f.contentType, f.data.length, voiceJson);
        }
        if (inMainView) {
          db().prepare('UPDATE chat_conversations SET last_message_at = ? WHERE id = ?').run(ts, conversationId);
          // Eigene Nachricht gilt als gelesen
          db().prepare('UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?').run(seq, conversationId, userId);
        }
        if (threadRoot) {
          // Wer folgt: Verfasser der Ausgangsnachricht, alle Antwortenden und namentlich Erwähnte (sofern Mitglied)
          const members = this.memberIds(conversationId);
          const rootAuthor = messageRow(threadRoot)?.user_id;
          const follow = db().prepare('INSERT OR IGNORE INTO chat_thread_members (root_id, conversation_id, user_id, last_read_seq) VALUES (?, ?, ?, 0)');
          for (const uid of new Set([...(rootAuthor ? [rootAuthor] : []), ...personallyMentioned(body, members)])) {
            if (uid !== userId && members.includes(uid)) follow.run(threadRoot, conversationId, uid);
          }
          db()
            .prepare(
              `INSERT INTO chat_thread_members (root_id, conversation_id, user_id, last_read_seq) VALUES (?, ?, ?, ?)
               ON CONFLICT(root_id, user_id) DO UPDATE SET last_read_seq = MAX(last_read_seq, excluded.last_read_seq)`,
            )
            .run(threadRoot, conversationId, userId, seq);
        }
      })();
    } catch (err) {
      for (const f of written) fs.rmSync(path.join(fileDir, f), { force: true });
      throw err;
    }
    for (const f of files) uploads.delete(userId, f.uploadId);
    return this.message(id);
  },

  /** Prüft, ob der Benutzer die Nachricht ändern/löschen darf */
  editable(messageId: string, userId: string, mode: 'edit' | 'delete'): MsgRow {
    const r = messageRow(messageId);
    if (!r) throw new NotFoundError('Nachricht');
    const member = this.requireMember(r.conversation_id, userId);
    if (r.kind !== 'text' || r.deleted_at) throw new BadRequestError('Diese Nachricht kann nicht geändert werden');
    if (mode === 'edit' && chatPolls.isPoll(r.id)) throw new BadRequestError('Umfragen können nicht bearbeitet werden');
    const own = r.user_id === userId;
    // Gruppen-Admins dürfen fremde Nachrichten löschen (Moderation), aber nicht bearbeiten
    if (!own && !(mode === 'delete' && member.role === 'owner')) throw new AppError(403, 'forbidden', 'Nur eigene Nachrichten können geändert werden');
    // Moderation nur für interne Benutzer (Owner-Rolle kann von vor einer Herabstufung zum Gast stammen)
    if (!own) this.requireNotGuest(userId, 'Gäste können keine fremden Nachrichten löschen');
    return r;
  },

  edit(messageId: string, userId: string, body: string): ChatMessage {
    const r = this.editable(messageId, userId, 'edit');
    // Nur-lesbare Direktnachricht (anderer Mandant): auch nicht nachträglich ändern (Löschen eigener bleibt möglich)
    this.requireWritable(r.conversation_id, userId);
    const text = body.replace(/(?<!\s)\s+$/, '');
    if (text.length > MAX_BODY) throw new BadRequestError(`Nachricht zu lang (max. ${MAX_BODY} Zeichen)`);
    const hasFiles = !!db().prepare('SELECT 1 FROM chat_files WHERE message_id = ?').get(r.id);
    if (!text.trim() && !hasFiles) throw new BadRequestError('Leere Nachricht – zum Entfernen bitte löschen');
    if (text !== r.body) db().prepare('UPDATE chat_messages SET body = ?, edited_at = ? WHERE id = ?').run(text, now(), r.id);
    return this.message(r.id);
  },

  delete(messageId: string, userId: string): ChatMessage {
    const r = this.editable(messageId, userId, 'delete');
    db().transaction(() => {
      removeFiles('message_id = ?', r.id);
      db().prepare('DELETE FROM chat_reactions WHERE message_id = ?').run(r.id);
      chatPolls.remove(r.id);
      db().prepare(`UPDATE chat_messages SET body = '', deleted_at = ? WHERE id = ?`).run(now(), r.id);
    })();
    return this.message(r.id);
  },

  toggleReaction(messageId: string, userId: string, emoji: string): ChatMessage {
    const r = messageRow(messageId);
    if (!r) throw new NotFoundError('Nachricht');
    this.requireMember(r.conversation_id, userId);
    this.requireWritable(r.conversation_id, userId);
    if (r.deleted_at || r.kind !== 'text') throw new BadRequestError('Auf diese Nachricht kann nicht reagiert werden');
    const exists = db().prepare('SELECT 1 FROM chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').get(r.id, userId, emoji);
    if (exists) db().prepare('DELETE FROM chat_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?').run(r.id, userId, emoji);
    else {
      const count = (db().prepare('SELECT COUNT(DISTINCT emoji) AS n FROM chat_reactions WHERE message_id = ?').get(r.id) as { n: number }).n;
      if (count >= 20) throw new BadRequestError('Zu viele verschiedene Reaktionen');
      db().prepare('INSERT INTO chat_reactions (message_id, user_id, emoji) VALUES (?, ?, ?)').run(r.id, userId, emoji);
    }
    return this.message(r.id);
  },

  /** Lesestand setzen (nur vorwärts). Liefert den neuen Stand oder null, wenn unverändert. */
  markRead(conversationId: string, userId: string, seq?: number): number | null {
    const m = this.requireMember(conversationId, userId);
    const max = this.maxSeq(conversationId);
    const target = Math.min(seq ?? max, max);
    if (target <= m.last_read_seq) return null;
    db().prepare('UPDATE chat_members SET last_read_seq = ? WHERE conversation_id = ? AND user_id = ?').run(target, conversationId, userId);
    return target;
  },

  /* ─────────── Threads ─────────── */

  /** Thread einer Nachricht (auch über eine Antwort darin aufrufbar): Ausgangsnachricht + Antworten */
  thread(messageId: string, userId: string): ChatThreadPage {
    let root = messageRow(messageId);
    if (root?.thread_root) root = messageRow(root.thread_root);
    if (!root || !this.member(root.conversation_id, userId)) throw new NotFoundError('Nachricht');
    const rows = db()
      .prepare('SELECT * FROM chat_messages WHERE thread_root = ? ORDER BY seq DESC LIMIT ?')
      .all(root.id, THREAD_LIMIT) as MsgRow[];
    const [rootMsg, ...items] = this.messagesFor(hydrate([root, ...rows.reverse()]), userId);
    return { root: rootMsg!, items };
  },

  /** Ausgangsnachricht eines Threads, zu dem die Nachricht gehört (sie selbst, falls keine Antwort) */
  threadRootOf(messageId: string): string | null {
    const r = messageRow(messageId);
    return r ? (r.thread_root ?? r.id) : null;
  },

  /** Alle gefolgten Threads der Unterhaltung als gelesen markieren. Liefert true bei Änderung. */
  markAllThreadsRead(conversationId: string, userId: string): boolean {
    this.requireMember(conversationId, userId);
    const max = '(SELECT COALESCE(MAX(x.seq), 0) FROM chat_messages x WHERE x.thread_root = chat_thread_members.root_id)';
    return (
      db()
        .prepare(`UPDATE chat_thread_members SET last_read_seq = ${max} WHERE conversation_id = ? AND user_id = ? AND last_read_seq < ${max}`)
        .run(conversationId, userId).changes > 0
    );
  },

  /** Folgende eines Threads (Benachrichtigungen) */
  threadFollowerIds(rootId: string): string[] {
    return (db().prepare('SELECT user_id FROM chat_thread_members WHERE root_id = ?').all(rootId) as { user_id: string }[]).map((r) => r.user_id);
  },

  /** Lesestand im Thread setzen (nur für Folgende, nur vorwärts). Liefert true bei Änderung. */
  markThreadRead(rootId: string, userId: string, seq?: number): boolean {
    const root = messageRow(rootId);
    if (!root || !this.member(root.conversation_id, userId)) throw new NotFoundError('Nachricht');
    const max = (db().prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM chat_messages WHERE thread_root = ?').get(root.id) as { s: number }).s;
    const target = Math.min(seq ?? max, max);
    return (
      db().prepare('UPDATE chat_thread_members SET last_read_seq = ? WHERE root_id = ? AND user_id = ? AND last_read_seq < ?').run(target, root.id, userId, target).changes > 0
    );
  },

  /** Thread folgen bzw. nicht mehr folgen */
  setThreadFollow(rootId: string, userId: string, follow: boolean) {
    const root = messageRow(rootId);
    if (!root || root.thread_root || !this.member(root.conversation_id, userId)) throw new NotFoundError('Nachricht');
    if (follow) {
      const max = (db().prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM chat_messages WHERE thread_root = ?').get(root.id) as { s: number }).s;
      db().prepare('INSERT OR IGNORE INTO chat_thread_members (root_id, conversation_id, user_id, last_read_seq) VALUES (?, ?, ?, ?)').run(root.id, root.conversation_id, userId, max);
    } else db().prepare('DELETE FROM chat_thread_members WHERE root_id = ? AND user_id = ?').run(root.id, userId);
  },

  /* ─────────── Umfragen ─────────── */

  /** Umfrage als Nachricht anlegen (Text = Frage mit Symbol, für Vorschau, Suche und Benachrichtigungen) */
  createPoll(conversationId: string, userId: string, input: ChatPollInput): ChatMessage {
    this.requireMember(conversationId, userId);
    this.requireWritable(conversationId, userId);
    const n = normalizePollInput(input);
    const id = uuid();
    const ts = now();
    db().transaction(() => {
      const res = db()
        .prepare(`INSERT INTO chat_messages (id, conversation_id, user_id, kind, body, created_at) VALUES (?, ?, ?, 'text', ?, ?)`)
        .run(id, conversationId, userId, `${input.kind === 'schedule' ? '📅' : '📊'} ${n.question}`, ts);
      chatPolls.insert(id, conversationId, userId, input, n);
      db().prepare('UPDATE chat_conversations SET last_message_at = ? WHERE id = ?').run(ts, conversationId);
      db().prepare('UPDATE chat_members SET last_read_seq = MAX(last_read_seq, ?) WHERE conversation_id = ? AND user_id = ?').run(Number(res.lastInsertRowid), conversationId, userId);
    })();
    return this.message(id);
  },

  /** Abstimmen (nur Mitglieder) */
  votePoll(messageId: string, userId: string, optionIds: string[]): ChatMessage {
    const r = messageRow(messageId);
    if (!r || !this.member(r.conversation_id, userId) || r.deleted_at) throw new NotFoundError('Umfrage');
    this.requireWritable(r.conversation_id, userId);
    chatPolls.vote(r.id, userId, optionIds);
    return this.message(r.id);
  },

  closePoll(messageId: string, userId: string): ChatMessage {
    const r = messageRow(messageId);
    if (!r || !this.member(r.conversation_id, userId) || r.deleted_at) throw new NotFoundError('Umfrage');
    chatPolls.close(r.id, userId);
    return this.message(r.id);
  },

  /**
   * Volltextsuche in meinen Unterhaltungen. Eingrenzen auf eine Unterhaltung (`conversationId`) und/oder
   * eine Person (`userId`: ihre Nachrichten überall plus unsere Direktnachricht, also auch meine Antworten).
   */
  search(userId: string, q: string, limit = 40, scope: ChatSearchScope = {}): ChatMessage[] {
    const term = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const where: string[] = [];
    const args: string[] = [];
    if (scope.conversationId) {
      where.push('AND x.conversation_id = ?');
      args.push(scope.conversationId);
    }
    if (scope.userId) {
      // Direktnachricht: die äußere Verknüpfung stellt schon sicher, dass ich ebenfalls Mitglied bin
      where.push(
        `AND (x.user_id = ? OR x.conversation_id IN (
           SELECT c.id FROM chat_conversations c JOIN chat_members p ON p.conversation_id = c.id AND p.user_id = ? WHERE c.kind = 'direct'))`,
      );
      args.push(scope.userId, scope.userId);
    }
    const rows = db()
      .prepare(
        `SELECT x.* FROM chat_messages x
         JOIN chat_members m ON m.conversation_id = x.conversation_id AND m.user_id = ?
         WHERE x.kind = 'text' AND x.deleted_at IS NULL AND x.body LIKE ? ESCAPE '\\'
         ${where.join(' ')}
         ORDER BY x.seq DESC LIMIT ?`,
      )
      .all(userId, term, ...args, limit) as MsgRow[];
    return this.messagesFor(hydrate(rows), userId);
  },

  /* ─────────── Dateien ─────────── */

  file(fileId: string, userId: string): { filename: string; contentType: string; data: Buffer } {
    const f = db().prepare('SELECT * FROM chat_files WHERE id = ?').get(fileId) as
      | { id: string; conversation_id: string; filename: string; content_type: string }
      | undefined;
    if (!f || !this.member(f.conversation_id, userId)) throw new NotFoundError('Datei');
    const file = path.join(fileDir, f.id);
    if (!fs.existsSync(file)) throw new NotFoundError('Datei');
    return { filename: f.filename, contentType: f.content_type, data: fs.readFileSync(file) };
  },

  /** Wie file(), aber ohne den Inhalt zu lesen (Pfad und Größe, z. B. für die Spracherkennung) */
  filePath(fileId: string, userId: string): { filename: string; contentType: string; path: string; size: number; userId: string | null } {
    const f = db().prepare('SELECT id, conversation_id, user_id, filename, content_type FROM chat_files WHERE id = ?').get(fileId) as
      | { id: string; conversation_id: string; user_id: string | null; filename: string; content_type: string }
      | undefined;
    if (!f || !this.member(f.conversation_id, userId)) throw new NotFoundError('Datei');
    const file = path.join(fileDir, f.id);
    let size: number;
    try {
      size = fs.statSync(file).size;
    } catch {
      throw new NotFoundError('Datei');
    }
    return { filename: f.filename, contentType: f.content_type, path: file, size, userId: f.user_id };
  },
};

/* ───────────────────────────── Gast-Einladungen ───────────────────────────── */

interface InviteRow {
  id: string;
  token_hash: string;
  created_by: string;
  conversation_id: string | null;
  direct: number;
  group_ids_json: string;
  note: string | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
  used_by: string | null;
}

const hashToken = (token: string) => crypto.createHash('sha256').update(token).digest('hex');

/** Fehler für abgelaufene, benutzte oder widerrufene Links (Existenz wird nicht weiter erklärt) */
const inviteGone = () => new AppError(410, 'invite_invalid', 'Diese Einladung ist ungültig, abgelaufen oder wurde bereits verwendet');

export const chatInvites = {
  /** Einladungslink anlegen – das Token ist nur in der Antwort sichtbar, gespeichert wird sein Hash */
  create(input: { createdBy: string; conversationId: string | null; direct: boolean; groupIds: string[]; note?: string | null; days: number }): {
    invite: ChatInvite;
    token: string;
  } {
    const token = randomId(24);
    const id = uuid();
    const expires = new Date(Date.now() + input.days * 86_400_000).toISOString();
    db()
      .prepare(
        'INSERT INTO chat_invites (id, token_hash, created_by, conversation_id, direct, group_ids_json, note, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        hashToken(token),
        input.createdBy,
        input.conversationId,
        input.direct ? 1 : 0,
        // Nur Gruppen aus dem Mandanten der einladenden Person (Gäste gehören zu deren Mandanten)
        JSON.stringify(userGroups.existingIds(input.groupIds, tenantOf(input.createdBy))),
        input.note?.trim() || null,
        expires,
      );
    return { invite: this.get(id), token };
  },

  toInvites(rows: InviteRow[]): ChatInvite[] {
    const names = new Map(
      (db().prepare('SELECT id, name FROM users').all() as { id: string; name: string }[]).map((u) => [u.id, u.name] as const),
    );
    return rows.map((r) => ({
      id: r.id,
      createdBy: r.created_by,
      createdByName: names.get(r.created_by) ?? 'Unbekannt',
      conversationId: r.conversation_id,
      conversationName: r.conversation_id
        ? ((db().prepare('SELECT name FROM chat_conversations WHERE id = ?').get(r.conversation_id) as { name: string | null } | undefined)?.name ?? null)
        : null,
      direct: !!r.direct,
      groupIds: JSON.parse(r.group_ids_json || '[]') as string[],
      note: r.note,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
      usedAt: r.used_at,
      usedBy: r.used_by,
      usedByName: r.used_by ? (names.get(r.used_by) ?? null) : null,
    }));
  },

  get(id: string): ChatInvite {
    const r = db().prepare('SELECT * FROM chat_invites WHERE id = ?').get(id) as InviteRow | undefined;
    if (!r) throw new NotFoundError('Einladung');
    return this.toInvites([r])[0]!;
  },

  /** Eigene (oder mit all: alle) Einladungen der letzten 30 Tage, neueste zuerst */
  list(userId: string | null): ChatInvite[] {
    const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const rows = db()
      .prepare(
        `SELECT * FROM chat_invites WHERE (created_at > ? OR (used_at IS NULL AND expires_at > ${ISO_NOW}))
         ${userId ? 'AND created_by = ?' : ''} ORDER BY created_at DESC LIMIT 300`,
      )
      .all(...(userId ? [since, userId] : [since])) as InviteRow[];
    return this.toInvites(rows);
  },

  revoke(id: string, userId: string, isAdmin: boolean) {
    const r = db().prepare('SELECT created_by FROM chat_invites WHERE id = ?').get(id) as { created_by: string } | undefined;
    if (!r || (r.created_by !== userId && !isAdmin)) throw new NotFoundError('Einladung');
    db().prepare('DELETE FROM chat_invites WHERE id = ?').run(id);
  },

  /**
   * Gültige Einladung zum Token – sonst 410. Prüft auch, ob die einladende Person noch einladen darf
   * und (bei Gruppen-Chats) noch Mitglied der Gruppe und im selben Mandanten wie sie ist.
   */
  validate(token: string): InviteRow {
    if (!/^[\w-]{20,64}$/.test(token)) throw inviteGone();
    const r = db().prepare('SELECT * FROM chat_invites WHERE token_hash = ?').get(hashToken(token)) as InviteRow | undefined;
    if (!r || r.used_at || r.expires_at <= now()) throw inviteGone();
    const inviter = db().prepare('SELECT is_admin, is_guest, disabled FROM users WHERE id = ?').get(r.created_by) as
      | { is_admin: number; is_guest: number; disabled: number }
      | undefined;
    if (!inviter || inviter.disabled || inviter.is_guest) throw inviteGone();
    if (!inviter.is_admin && !policies.get().usersCanInviteGuests) throw inviteGone();
    if (r.conversation_id && (!chatStore.member(r.conversation_id, r.created_by) || !chatStore.mayInviteTo(r.conversation_id, r.created_by))) throw inviteGone();
    return r;
  },

  /** Öffentliche Angaben für die Beitrittsseite */
  publicInfo(r: InviteRow): { inviterName: string; conversationName: string | null; note: string | null; expiresAt: string } {
    const i = this.toInvites([r])[0]!;
    return { inviterName: i.createdByName, conversationName: i.conversationName, note: i.note, expiresAt: i.expiresAt };
  },

  /**
   * Einladung einlösen (einmalig): Gruppen-Chat beitreten, Sichtbarkeitsgruppen, Direktnachricht mit der
   * einladenden Person. Liefert die zu öffnende Unterhaltung und die neuen Systemnachrichten.
   */
  accept(r: InviteRow, userId: string): { conversationId: string | null; messages: ChatMessage[]; directCreated: string | null } {
    const messages: ChatMessage[] = [];
    let conversationId: string | null = null;
    let directCreated: string | null = null;
    // Mandanten: nur Konten aus dem Mandanten der einladenden Person (neue Gäste werden dort angelegt)
    if (!sameTenant(userId, r.created_by)) throw new AppError(403, 'tenant_mismatch', 'Diese Einladung stammt aus einem anderen Mandanten');
    db().transaction(() => {
      const res = db().prepare(`UPDATE chat_invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL`).run(now(), userId, r.id);
      if (res.changes !== 1) throw inviteGone();
      // Sichtbarkeitsgruppen nur für Gastkonten (an Gruppen können Rollen hängen – ein Vollbenutzer mit dem
      // weitergegebenen Link bekäme sonst deren Rechte) und nur, solange die einladende Person noch Admin ist
      const flags = db().prepare('SELECT u.is_guest, c.is_admin AS creator_admin FROM users u, users c WHERE u.id = ? AND c.id = ?').get(userId, r.created_by) as
        | { is_guest: number; creator_admin: number }
        | undefined;
      if (flags?.is_guest && flags.creator_admin) userGroups.addUser(userId, JSON.parse(r.group_ids_json || '[]') as string[]);
      if (r.conversation_id && !this.isMemberAlready(r.conversation_id, userId)) {
        db()
          .prepare('INSERT INTO chat_members (conversation_id, user_id, role, last_read_seq) VALUES (?, ?, ?, ?)')
          .run(r.conversation_id, userId, 'member', chatStore.maxSeq(r.conversation_id));
        messages.push(chatStore.addSystemMessage(r.conversation_id, { action: 'joined', actorId: userId, userIds: [r.created_by] }));
      }
      if (r.conversation_id) conversationId = r.conversation_id;
      if (r.direct && r.created_by !== userId) {
        const d = chatStore.openDirect(userId, r.created_by, { trusted: true });
        // Systemnachricht: Direktnachricht erscheint so auch bei der einladenden Person
        messages.push(chatStore.addSystemMessage(d.id, { action: 'joined', actorId: userId, userIds: [r.created_by] }));
        if (d.created) directCreated = d.id;
        conversationId ??= d.id;
      }
    })();
    return { conversationId, messages, directCreated };
  },

  isMemberAlready(conversationId: string, userId: string): boolean {
    return !!chatStore.member(conversationId, userId);
  },

  /** Abgelaufene bzw. eingelöste Einladungen nach 90 Tagen entfernen */
  cleanup(): number {
    const cutoff = new Date(Date.now() - 90 * 86_400_000).toISOString();
    return db().prepare('DELETE FROM chat_invites WHERE expires_at < ? OR used_at < ?').run(cutoff, cutoff).changes;
  },
};
