/**
 * Gemeinsame Bausteine der Chat-Brücken (Mattermost, Nextcloud Talk):
 * ID-Schema, Verbindungsspeicher, persönliche Einstellungen und die Schnittstelle,
 * über die eine Brücke ihre Unterhaltungen in die Typen des Tellr-Chats übersetzt.
 *
 * IDs externer Objekte beginnen mit "x~" und enthalten die Verbindung sowie die
 * entfernten IDs (base64url), z. B. x~<verbindung>~<kanal> oder x~<verbindung>~<kanal>~<nachricht>.
 * Der eigene Benutzer des Dienstes wird auf die Tellr-Benutzer-ID abgebildet –
 * so funktionieren "eigene Nachricht", Reaktionen und Lesestand im Client unverändert.
 */
import type { FastifyBaseLogger } from 'fastify';
import {
  cardsText,
  emojiForShortcode,
  shortcodeForEmoji,
  type ChatBridgeType,
  type ChatCapabilities,
  type ChatCategory,
  type ChatConnection,
  type ChatConversation,
  type ChatMessage,
  type ChatMessagePage,
  type ChatRing,
  type ChatUser,
  type ServerEvent,
} from '@tellr/shared';
import { decryptJson, encryptJson } from '../../../core/crypto.js';
import { getDb } from '../../../core/db.js';
import { chatMarks } from '../marks.js';
import { BadRequestError, NotFoundError } from '../../../core/errors.js';

/** Höchstgröße heruntergeladener Chat-Dateien (Talk, Mattermost); JSON-Antworten bleiben beim Standard von safeFetch (5 MB) */
export const CHAT_FILE_MAX_BYTES = 50 * 1024 * 1024;

/* ───────────────────────────── IDs ───────────────────────────── */

export const EXT_PREFIX = 'x~';

const b64e = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const b64d = (s: string) => Buffer.from(s, 'base64url').toString('utf8');

export const isExternalId = (id: string | null | undefined): id is string => typeof id === 'string' && id.startsWith(EXT_PREFIX);

export function extId(connectionId: string, ...parts: string[]): string {
  return [EXT_PREFIX.slice(0, -1), connectionId, ...parts.map(b64e)].join('~');
}

/** Zerlegt eine externe ID (wirft 404 bei ungültigem Format) */
export function parseExtId(id: string, expectedParts: number): { connectionId: string; parts: string[] } {
  const segs = id.split('~');
  if (segs[0] !== 'x' || segs.length !== expectedParts + 2 || !segs[1]) throw new NotFoundError('Unterhaltung');
  // Nur die kanonische Schreibweise (wie extId sie erzeugt): base64url ignoriert sonst Leerzeichen/Zeilenumbrüche,
  // nimmt +/= an und beliebige Restbits – dieselbe Unterhaltung hätte unendlich viele IDs (je eine Zeile in Tellr)
  const parts = segs.slice(2).map((seg) => {
    const d = b64d(seg);
    if (b64e(d) !== seg) throw new NotFoundError('Unterhaltung');
    return d;
  });
  return { connectionId: segs[1], parts };
}

/** Verbindungs-ID aus einer beliebigen externen ID */
export function connectionOf(id: string): string {
  const segs = id.split('~');
  if (segs[0] !== 'x' || !segs[1]) throw new NotFoundError('Unterhaltung');
  return segs[1];
}

/* ───────────────────────────── Speicher ───────────────────────────── */

export const bridgeMigrations = [
  {
    id: 'chat-002',
    sql: `
      CREATE TABLE chat_connections (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type TEXT NOT NULL,
        label TEXT NOT NULL,
        base_url TEXT NOT NULL,
        username TEXT NOT NULL,
        display_name TEXT,
        remote_user_id TEXT NOT NULL,
        config_json TEXT NOT NULL DEFAULT '{}',
        secrets_enc TEXT,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE INDEX chat_connections_user ON chat_connections(user_id);
      CREATE TABLE chat_ext_prefs (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        muted INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (user_id, conversation_id)
      );
    `,
  },
  {
    // Lesestand nur in Tellr, falls der Dienst das Markieren ablehnt (z. B. Teams-Chats fremder Organisationen)
    id: 'chat-003',
    sql: `ALTER TABLE chat_ext_prefs ADD COLUMN read_until TEXT;`,
  },
];

export interface ConnectionRecord {
  id: string;
  userId: string;
  type: ChatBridgeType;
  label: string;
  baseUrl: string;
  username: string;
  displayName: string | null;
  /** ID des eigenen Benutzers beim Dienst */
  remoteUserId: string;
  config: Record<string, unknown>;
  secrets: Record<string, string>;
  createdAt: string;
}

interface ConnRow {
  id: string;
  user_id: string;
  type: ChatBridgeType;
  label: string;
  base_url: string;
  username: string;
  display_name: string | null;
  remote_user_id: string;
  config_json: string;
  secrets_enc: string | null;
  created_at: string;
}

/** JSON-Objekt lesen; alles andere (kaputt, Liste, null) gilt als leer – die Verbindung bleibt so sichtbar und löschbar */
function readObject(read: () => unknown): Record<string, unknown> {
  try {
    const v = read();
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Zugangsdaten einer Verbindung: JSON-Objekt mit Textwerten */
export function isConnectionSecrets(v: unknown): v is Record<string, string> {
  return !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((x) => typeof x === 'string');
}

const toRecord = (r: ConnRow): ConnectionRecord => ({
  id: r.id,
  userId: r.user_id,
  type: r.type,
  label: r.label,
  baseUrl: r.base_url,
  username: r.username,
  displayName: r.display_name,
  remoteUserId: r.remote_user_id,
  config: readObject(() => JSON.parse(r.config_json || '{}')),
  secrets: Object.fromEntries(
    Object.entries(readObject(() => decryptJson<unknown>(r.secrets_enc))).filter((e): e is [string, string] => typeof e[1] === 'string'),
  ),
  createdAt: r.created_at,
});

export const connectionStore = {
  all(): ConnectionRecord[] {
    return (getDb().prepare('SELECT * FROM chat_connections').all() as ConnRow[]).map(toRecord);
  },
  list(userId: string): ConnectionRecord[] {
    return (getDb().prepare('SELECT * FROM chat_connections WHERE user_id = ? ORDER BY created_at').all(userId) as ConnRow[]).map(toRecord);
  },
  get(id: string): ConnectionRecord | undefined {
    const r = getDb().prepare('SELECT * FROM chat_connections WHERE id = ?').get(id) as ConnRow | undefined;
    return r ? toRecord(r) : undefined;
  },
  insert(rec: Omit<ConnectionRecord, 'createdAt'>) {
    getDb()
      .prepare(
        `INSERT INTO chat_connections (id, user_id, type, label, base_url, username, display_name, remote_user_id, config_json, secrets_enc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(rec.id, rec.userId, rec.type, rec.label, rec.baseUrl, rec.username, rec.displayName, rec.remoteUserId, JSON.stringify(rec.config), encryptJson(rec.secrets));
  },
  setLabel(id: string, label: string) {
    getDb().prepare('UPDATE chat_connections SET label = ? WHERE id = ?').run(label, id);
  },
  setSecrets(id: string, secrets: Record<string, string>) {
    getDb().prepare('UPDATE chat_connections SET secrets_enc = ? WHERE id = ?').run(encryptJson(secrets), id);
  },
  delete(id: string) {
    getDb().prepare('DELETE FROM chat_connections WHERE id = ?').run(id);
    getDb().prepare(`DELETE FROM chat_ext_prefs WHERE conversation_id LIKE ? ESCAPE '\\'`).run(`x~${id.replace(/[\\%_]/g, (c) => `\\${c}`)}~%`);
  chatMarks.forgetConnection(id);
  },
};

/** Alle Bridges zusammen; darüber gibt jede ihren Zwischenspeicher bis auf einen kleinen Rest frei */
const CACHE_TOTAL_BYTES = 128 * 1024 * 1024;
const CACHE_MIN_BYTES = 1024 * 1024;
let cacheTotal = 0;

/** Zwischenspeicher für Nachrichten einer Verbindung: nach Anzahl und Größe begrenzt, älteste fallen heraus */
export class MessageCache<T> {
  private map = new Map<string, { value: T; size: number }>();
  private bytes = 0;

  constructor(
    private maxEntries = 3000,
    private maxBytes = 8 * 1024 * 1024,
  ) {}

  get(key: string): T | undefined {
    return this.map.get(key)?.value;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  set(key: string, value: T) {
    this.delete(key);
    const size = 400 + JSON.stringify(value).length * 2;
    if (size > this.maxBytes / 4) return; // wird bei Bedarf erneut geladen
    this.map.set(key, { value, size });
    this.bytes += size;
    cacheTotal += size;
    for (const old of this.map.keys()) {
      const full = this.map.size > this.maxEntries || this.bytes > this.maxBytes || (cacheTotal > CACHE_TOTAL_BYTES && this.bytes > CACHE_MIN_BYTES);
      if (!full) break;
      this.delete(old);
    }
  }

  delete(key: string) {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    this.bytes -= e.size;
    cacheTotal -= e.size;
  }

  clear() {
    for (const k of [...this.map.keys()]) this.delete(k);
  }
}

export interface ExtPrefs {
  muted: boolean;
  pinned: boolean;
  /** In Tellr als gelesen markiert bis (ISO), wenn der Dienst das Markieren ablehnt */
  readUntil: string | null;
}

interface ExtPrefsRow {
  conversation_id: string;
  muted: number;
  pinned: number;
  read_until: string | null;
}

const toPrefs = (r: ExtPrefsRow | undefined): ExtPrefs => ({ muted: !!r?.muted, pinned: !!r?.pinned, readUntil: r?.read_until ?? null });

/** Stummschalten/Anheften externer Unterhaltungen – nur in Tellr, der Dienst bleibt unberührt */
export const extPrefs = {
  all(userId: string): Map<string, ExtPrefs> {
    const rows = getDb().prepare('SELECT conversation_id, muted, pinned, read_until FROM chat_ext_prefs WHERE user_id = ?').all(userId) as ExtPrefsRow[];
    return new Map(rows.map((r) => [r.conversation_id, toPrefs(r)]));
  },
  get(userId: string, conversationId: string): ExtPrefs {
    const r = getDb()
      .prepare('SELECT conversation_id, muted, pinned, read_until FROM chat_ext_prefs WHERE user_id = ? AND conversation_id = ?')
      .get(userId, conversationId) as ExtPrefsRow | undefined;
    return toPrefs(r);
  },
  set(userId: string, conversationId: string, patch: Partial<ExtPrefs>) {
    const cur = this.get(userId, conversationId);
    const next = { muted: patch.muted ?? cur.muted, pinned: patch.pinned ?? cur.pinned, readUntil: patch.readUntil !== undefined ? patch.readUntil : cur.readUntil };
    getDb()
      .prepare(
        `INSERT INTO chat_ext_prefs (user_id, conversation_id, muted, pinned, read_until) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, conversation_id) DO UPDATE SET muted = excluded.muted, pinned = excluded.pinned, read_until = excluded.read_until`,
      )
      .run(userId, conversationId, next.muted ? 1 : 0, next.pinned ? 1 : 0, next.readUntil);
  },
};

/* ───────────────────────────── Schnittstelle ───────────────────────────── */

export interface BinaryFile {
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Was eine Brücke von ihrem Besitzer bekommt */
export interface BridgeHost {
  log: FastifyBaseLogger;
  /** Ereignis an den Tellr-Benutzer der Verbindung (SSE) */
  publish(event: ServerEvent): void;
  /** Neue fremde Nachricht – Web Push, sofern nicht stummgeschaltet */
  incoming(message: ChatMessage, info: { kind: 'direct' | 'group'; title: string; sender: string }): void;
  /** Ist der Benutzer gerade mit einem Browser verbunden? */
  online(): boolean;
  setStatus(status: ChatConnection['status'], error?: string | null): void;
  /** Online-Status fehlt, weil die Berechtigung dafür nicht erteilt ist (Hinweis in der Verbindungsübersicht) */
  setPresenceConsent(missing: boolean): void;
  /** Geänderte Zugangsdaten (z. B. neues Sitzungstoken) dauerhaft speichern */
  saveSecrets(secrets: Record<string, string>): void;
  /** Jemand ruft mich an bzw. hat mich verpasst angerufen – Web Push, sofern nicht stummgeschaltet */
  ringing(conversationId: string, info: ChatRing): void;
}

/** Eingrenzung einer Suche mit entfernten IDs: in einer Unterhaltung bzw. mit einer Person */
export interface BridgeSearchScope {
  remoteConversationId?: string;
  remoteUserId?: string;
}

export interface ChatBridge {
  readonly conn: ConnectionRecord;
  readonly capabilities: ChatCapabilities;
  /** Entfernte Kanal-ID → Tellr-ID */
  convId(remote: string): string;
  /** Tellr-Benutzer-ID (eigene oder x~…) → entfernte ID */
  remoteUid(id: string): string;
  /** Echtzeit/Abfrage starten bzw. beenden */
  start(): void;
  stop(): void;
  /** Benutzer hat einen Browser geöffnet/geschlossen (Abfrageintervall anpassen) */
  presence?(online: boolean): void;

  listConversations(): Promise<ChatConversation[]>;
  getConversation(remoteId: string): Promise<ChatConversation>;
  members(remoteId: string): Promise<ChatUser[]>;
  messages(remoteId: string, opts: { beforeId?: string; limit: number }): Promise<ChatMessagePage>;
  send(remoteId: string, input: { body: string; replyTo?: string | null; files: BinaryFile[] }): Promise<ChatMessage>;
  edit(remoteId: string, messageId: string, body: string): Promise<ChatMessage>;
  delete(remoteId: string, messageId: string): Promise<ChatMessage>;
  react(remoteId: string, messageId: string, emoji: string): Promise<ChatMessage>;
  markRead(remoteId: string): Promise<void>;
  typing(remoteId: string): Promise<void>;
  /** Volltextsuche; `scope` ist nur ein Hinweis zum Eingrenzen (der Aufrufer filtert selbst nach) */
  search(q: string, scope?: BridgeSearchScope): Promise<ChatMessage[]>;
  file(ref: string, inline: boolean): Promise<BinaryFile>;
  avatar(remoteUserId: string): Promise<BinaryFile>;
  searchUsers(q: string): Promise<ChatUser[]>;
  openDirect(remoteUserId: string): Promise<ChatConversation>;
  createGroup(name: string, remoteUserIds: string[]): Promise<ChatConversation>;
  /** Favoriten werden beim Dienst gespeichert (statt lokal "angeheftet") */
  setFavorite?(remoteId: string, favorite: boolean): Promise<void>;
  /** Abschnitte der Seitenleiste wie im Dienst */
  categories?(): Promise<ChatCategory[]>;
}

/** Basisklasse: ID-Abbildung und Hilfen für beide Dienste */
export abstract class BridgeBase {
  constructor(
    public conn: ConnectionRecord,
    protected host: BridgeHost,
  ) {}

  protected get me(): string {
    return this.conn.userId;
  }

  convId(remote: string): string {
    return extId(this.conn.id, remote);
  }

  msgId(conv: string, msg: string): string {
    return extId(this.conn.id, conv, msg);
  }

  fileId(ref: string): string {
    return extId(this.conn.id, ref);
  }

  /** Entfernte Benutzer-ID → Tellr-Sicht (eigener Benutzer = Tellr-ID) */
  uid(remote: string | null | undefined): string | null {
    if (!remote) return null;
    return remote === this.conn.remoteUserId ? this.me : extId(this.conn.id, remote);
  }

  /** Tellr-Sicht → entfernte Benutzer-ID */
  remoteUid(id: string): string {
    if (id === this.me) return this.conn.remoteUserId;
    const { connectionId, parts } = parseExtId(id, 1);
    if (connectionId !== this.conn.id) throw new BadRequestError('Person gehört zu einer anderen Verbindung');
    return parts[0]!;
  }

  avatarUrl(remote: string): string {
    return `/api/chat/ext/avatar/${encodeURIComponent(extId(this.conn.id, remote))}`;
  }

  source(context?: string | null, webUrl?: string | null, callUrl?: string | null) {
    return { connectionId: this.conn.id, type: this.conn.type, label: this.conn.label, context: context ?? null, webUrl: webUrl ?? null, callUrl: callUrl ?? null };
  }
}

/** Kurztext einer Nachricht für Push-Benachrichtigungen */
export function previewText(m: ChatMessage): string {
  const text = (m.body.trim() || cardsText(m.cards))
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text;
  if (m.attachments.length === 1) return `📎 ${m.attachments[0]!.filename}`;
  if (m.attachments.length > 1) return `📎 ${m.attachments.length} Dateien`;
  return '';
}

export const msToIso = (ms: number) => new Date(ms).toISOString();

/** Einfache Wiederholung mit wachsender Pause (für Echtzeit-Verbindungen) */
export function backoffMs(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** Math.min(attempt, 6)) + Math.floor(Math.random() * 1000);
}

/* ───────────────────────────── Emojis ───────────────────────────── */

/** Mattermost speichert Reaktionen als Namen (+1, heart …) – Abbildung über die gemeinsame Emoji-Tabelle */
export function emojiFromName(name: string): string {
  return emojiForShortcode(name) ?? `:${name}:`;
}

export function nameFromEmoji(emoji: string): string | undefined {
  const m = /^:([\w+-]+):$/.exec(emoji);
  if (m) return m[1];
  return shortcodeForEmoji(emoji);
}
