/**
 * Datenhaltung des Team-Posteingangs: Team-Postfächer samt Mitgliedern (Benutzer und Gruppen),
 * Bearbeitungsstand je Nachricht (Schlüssel = Team-Postfach + Message-ID), Kommentare, Verlauf
 * und die Fundorte der Nachricht in den Postfächern der einzelnen Mitglieder.
 */
import crypto from 'node:crypto';
import type {
  TeamAutoOnReply,
  TeamComment,
  TeamHistoryAction,
  TeamHistoryEntry,
  TeamInboxAdmin,
  TeamInboxInfo,
  TeamMessageMeta,
  TeamOverviewFilter,
  TeamOverviewItem,
  TeamStatus,
} from '@tellr/shared';
import { uuid } from '../../core/crypto.js';
import { getDb } from '../../core/db.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const migrations = [
  {
    id: 'teaminbox-001',
    sql: `
      CREATE TABLE teaminbox_boxes (
        id TEXT PRIMARY KEY,
        address TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        auto_on_reply TEXT NOT NULL DEFAULT 'none',
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        updated_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE TABLE teaminbox_members (
        box_id TEXT NOT NULL REFERENCES teaminbox_boxes(id) ON DELETE CASCADE,
        kind TEXT NOT NULL CHECK (kind IN ('user', 'group')),
        ref_id TEXT NOT NULL,
        PRIMARY KEY (box_id, kind, ref_id)
      );
      CREATE TABLE teaminbox_items (
        box_id TEXT NOT NULL REFERENCES teaminbox_boxes(id) ON DELETE CASCADE,
        msg_key TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open',
        assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        subject TEXT,
        from_addr TEXT,
        from_name TEXT,
        msg_date TEXT,
        comments INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (${NOW}),
        PRIMARY KEY (box_id, msg_key)
      );
      CREATE INDEX teaminbox_items_assignee ON teaminbox_items(assignee_id, status);
      CREATE INDEX teaminbox_items_updated ON teaminbox_items(box_id, updated_at);
      CREATE TABLE teaminbox_comments (
        id TEXT PRIMARY KEY,
        box_id TEXT NOT NULL,
        msg_key TEXT NOT NULL,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        FOREIGN KEY (box_id, msg_key) REFERENCES teaminbox_items(box_id, msg_key) ON DELETE CASCADE
      );
      CREATE INDEX teaminbox_comments_item ON teaminbox_comments(box_id, msg_key, created_at);
      CREATE TABLE teaminbox_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        box_id TEXT NOT NULL,
        msg_key TEXT NOT NULL,
        user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
        action TEXT NOT NULL,
        from_value TEXT,
        to_value TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        FOREIGN KEY (box_id, msg_key) REFERENCES teaminbox_items(box_id, msg_key) ON DELETE CASCADE
      );
      CREATE INDEX teaminbox_history_item ON teaminbox_history(box_id, msg_key, id);
      CREATE TABLE teaminbox_locations (
        box_id TEXT NOT NULL REFERENCES teaminbox_boxes(id) ON DELETE CASCADE,
        msg_key TEXT NOT NULL,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        seen_at TEXT NOT NULL DEFAULT (${NOW}),
        PRIMARY KEY (box_id, msg_key, user_id)
      );
      CREATE INDEX teaminbox_locations_account ON teaminbox_locations(account_id);
      CREATE INDEX teaminbox_locations_seen ON teaminbox_locations(seen_at);
    `,
  },
  {
    // Mandanten: jedes Team-Postfach gehört zu einem Mandanten (Bestand: Standardmandant)
    id: 'teaminbox-mandanten-001',
    sql: `ALTER TABLE teaminbox_boxes ADD COLUMN tenant_id TEXT NOT NULL DEFAULT 'default';`,
  },
  {
    // IMAP-Server des Postfachs: IMAP-Konten zählen nur mit diesem Server als „eingebunden“
    id: 'teaminbox-002-imaphost',
    sql: `ALTER TABLE teaminbox_boxes ADD COLUMN imap_host TEXT;`,
  },
];

const db = () => getDb();

/* ───────────────────────────── Schlüssel ───────────────────────────── */

/** Höchstlänge eines Schlüssels (Message-IDs sind laut RFC kurz, Ausreißer kappen) */
export const MAX_KEY = 1000;

/** Message-ID normalisieren: ohne Leerraum, immer in spitzen Klammern */
export function normalizeMessageId(raw: string | null | undefined): string | null {
  const s = (raw ?? '').trim();
  if (s.length > MAX_KEY) return null; // vor dem Regex: />+$/ ist bei vielen „>“ quadratisch
  const v = s.replace(/^<+|>+$/g, '').trim();
  if (!v || /\s/.test(v) || v.length > MAX_KEY - 2) return null;
  return `<${v}>`;
}

/**
 * Benutzerübergreifender Schlüssel einer Nachricht. Ohne Message-ID (selten, z. B. kaputte Absender) ein Hash aus
 * Absender, Betreff und Datum (auf die Minute) – gleich bei allen, die dasselbe Postfach über denselben Dienst sehen.
 */
export function messageKey(m: { messageIdHeader?: string | null; from?: { address?: string } | null; subject?: string | null; date?: string | null }): string | null {
  const mid = normalizeMessageId(m.messageIdHeader);
  if (mid) return mid;
  if (!m.date) return null;
  const minute = Number.isNaN(Date.parse(m.date)) ? m.date : new Date(m.date).toISOString().slice(0, 16);
  const basis = [(m.from?.address ?? '').toLowerCase(), (m.subject ?? '').trim(), minute].join('\n');
  return `h:${crypto.createHash('sha256').update(basis).digest('hex').slice(0, 40)}`;
}

/* ───────────────────────────── Team-Postfächer ───────────────────────────── */

interface BoxRow {
  id: string;
  address: string;
  name: string;
  auto_on_reply: TeamAutoOnReply;
  created_at: string;
  tenant_id: string;
  imap_host: string | null;
}

export interface Box {
  id: string;
  address: string;
  name: string;
  autoOnReply: TeamAutoOnReply;
  tenantId: string;
  /** IMAP-Server (klein) – nur damit zählen IMAP-Konten als eingebunden */
  imapHost: string | null;
}

const toBox = (r: BoxRow): Box => ({
  id: r.id,
  address: r.address.toLowerCase(),
  name: r.name,
  autoOnReply: r.auto_on_reply,
  tenantId: r.tenant_id,
  imapHost: r.imap_host ? r.imap_host.toLowerCase() : null,
});

export const boxStore = {
  all(): Box[] {
    return (db().prepare('SELECT * FROM teaminbox_boxes ORDER BY name COLLATE NOCASE').all() as BoxRow[]).map(toBox);
  },

  get(id: string): Box | undefined {
    const r = db().prepare('SELECT * FROM teaminbox_boxes WHERE id = ?').get(id) as BoxRow | undefined;
    return r ? toBox(r) : undefined;
  },

  byAddress(address: string): Box | undefined {
    const r = db().prepare('SELECT * FROM teaminbox_boxes WHERE address = ?').get(address) as BoxRow | undefined;
    return r ? toBox(r) : undefined;
  },

  /** Verwaltung; mit tenantId nur Postfächer dieses Mandanten */
  adminList(tenantId?: string | null): TeamInboxAdmin[] {
    const rows = (
      tenantId
        ? db().prepare('SELECT * FROM teaminbox_boxes WHERE tenant_id = ? ORDER BY name COLLATE NOCASE').all(tenantId)
        : db().prepare('SELECT * FROM teaminbox_boxes ORDER BY name COLLATE NOCASE').all()
    ) as BoxRow[];
    const members = db().prepare('SELECT box_id, kind, ref_id FROM teaminbox_members').all() as { box_id: string; kind: 'user' | 'group'; ref_id: string }[];
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      address: r.address.toLowerCase(),
      imapHost: r.imap_host,
      autoOnReply: r.auto_on_reply,
      userIds: members.filter((m) => m.box_id === r.id && m.kind === 'user').map((m) => m.ref_id),
      groupIds: members.filter((m) => m.box_id === r.id && m.kind === 'group').map((m) => m.ref_id),
      createdAt: r.created_at,
      tenantId: r.tenant_id,
    }));
  },

  create(input: { name: string; address: string; imapHost?: string | null; autoOnReply: TeamAutoOnReply; userIds: string[]; groupIds: string[]; tenantId: string }): string {
    const id = uuid();
    db().transaction(() => {
      db()
        .prepare('INSERT INTO teaminbox_boxes (id, address, name, auto_on_reply, tenant_id, imap_host) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, input.address, input.name, input.autoOnReply, input.tenantId, input.imapHost ?? null);
      this.setMembers(id, input.userIds, input.groupIds);
    })();
    return id;
  },

  update(id: string, input: { name: string; address: string; imapHost?: string | null; autoOnReply: TeamAutoOnReply; userIds: string[]; groupIds: string[]; tenantId: string }) {
    db().transaction(() => {
      db()
        .prepare(`UPDATE teaminbox_boxes SET address = ?, name = ?, auto_on_reply = ?, tenant_id = ?, imap_host = ?, updated_at = ${NOW} WHERE id = ?`)
        .run(input.address, input.name, input.autoOnReply, input.tenantId, input.imapHost ?? null, id);
      this.setMembers(id, input.userIds, input.groupIds);
    })();
  },

  setMembers(id: string, userIds: string[], groupIds: string[]) {
    db().prepare('DELETE FROM teaminbox_members WHERE box_id = ?').run(id);
    const ins = db().prepare('INSERT OR IGNORE INTO teaminbox_members (box_id, kind, ref_id) VALUES (?, ?, ?)');
    for (const u of userIds) ins.run(id, 'user', u);
    for (const g of groupIds) ins.run(id, 'group', g);
  },

  delete(id: string) {
    db().prepare('DELETE FROM teaminbox_boxes WHERE id = ?').run(id);
  },

  /** Alle Mitglieder (direkt und über Gruppen) – nur aktive, nicht gesperrte Benutzer ohne Gaststatus aus dem Mandanten des Postfachs */
  memberIds(boxId: string): string[] {
    const rows = db()
      .prepare(
        `SELECT DISTINCT u.id FROM users u WHERE u.disabled = 0 AND u.is_guest = 0
           AND u.tenant_id = (SELECT tenant_id FROM teaminbox_boxes WHERE id = @box) AND (
           u.id IN (SELECT ref_id FROM teaminbox_members WHERE box_id = @box AND kind = 'user')
           OR u.id IN (SELECT gm.user_id FROM user_group_members gm
                       JOIN teaminbox_members m ON m.ref_id = gm.group_id AND m.kind = 'group' WHERE m.box_id = @box))`,
      )
      .all({ box: boxId }) as { id: string }[];
    return rows.map((r) => r.id);
  },

  /** Team-Postfächer, in denen der Benutzer Mitglied ist (ohne Prüfung, ob er sie eingebunden hat) */
  boxesOfMember(userId: string): Box[] {
    const rows = db()
      .prepare(
        `SELECT b.* FROM teaminbox_boxes b WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.disabled = 0 AND u.is_guest = 0 AND u.tenant_id = b.tenant_id) AND (
           EXISTS (SELECT 1 FROM teaminbox_members m WHERE m.box_id = b.id AND m.kind = 'user' AND m.ref_id = ?)
           OR EXISTS (SELECT 1 FROM teaminbox_members m JOIN user_group_members gm ON gm.group_id = m.ref_id
                      WHERE m.box_id = b.id AND m.kind = 'group' AND gm.user_id = ?))
         ORDER BY b.name COLLATE NOCASE`,
      )
      .all(userId, userId, userId) as BoxRow[];
    return rows.map(toBox);
  },
};

/* ───────────────────────────── Bearbeitungsstand ───────────────────────────── */

interface ItemRow {
  box_id: string;
  msg_key: string;
  status: TeamStatus;
  assignee_id: string | null;
  subject: string | null;
  from_addr: string | null;
  from_name: string | null;
  msg_date: string | null;
  comments: number;
  updated_at: string;
}

const toInfo = (r: ItemRow): TeamInboxInfo => ({ boxId: r.box_id, key: r.msg_key, status: r.status, assigneeId: r.assignee_id, comments: r.comments });

export const defaultInfo = (boxId: string, key: string): TeamInboxInfo => ({ boxId, key, status: 'open', assigneeId: null, comments: 0 });

const clip = (v: string | undefined, n: number) => (v ? v.slice(0, n) : null);

export const itemStore = {
  get(boxId: string, key: string): (TeamInboxInfo & { updatedAt: string; meta: TeamMessageMeta }) | undefined {
    const r = db().prepare('SELECT * FROM teaminbox_items WHERE box_id = ? AND msg_key = ?').get(boxId, key) as ItemRow | undefined;
    if (!r) return undefined;
    return {
      ...toInfo(r),
      updatedAt: r.updated_at,
      meta: { subject: r.subject ?? undefined, from: r.from_addr ?? undefined, fromName: r.from_name ?? undefined, date: r.msg_date ?? undefined },
    };
  },

  /** Zustände mehrerer Nachrichten eines Postfachs */
  lookup(boxId: string, keys: string[]): Map<string, TeamInboxInfo> {
    const out = new Map<string, TeamInboxInfo>();
    const unique = [...new Set(keys)];
    for (let i = 0; i < unique.length; i += 400) {
      const chunk = unique.slice(i, i + 400);
      const rows = db()
        .prepare(`SELECT * FROM teaminbox_items WHERE box_id = ? AND msg_key IN (${chunk.map(() => '?').join(',')})`)
        .all(boxId, ...chunk) as ItemRow[];
      for (const r of rows) out.set(r.msg_key, toInfo(r));
    }
    return out;
  },

  /** Zeile anlegen (falls nötig) und Angaben zur Nachricht ergänzen */
  ensure(boxId: string, key: string, meta?: TeamMessageMeta) {
    db()
      .prepare(
        `INSERT INTO teaminbox_items (box_id, msg_key, subject, from_addr, from_name, msg_date) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(box_id, msg_key) DO UPDATE SET
           subject = COALESCE(teaminbox_items.subject, excluded.subject),
           from_addr = COALESCE(teaminbox_items.from_addr, excluded.from_addr),
           from_name = COALESCE(teaminbox_items.from_name, excluded.from_name),
           msg_date = COALESCE(teaminbox_items.msg_date, excluded.msg_date)`,
      )
      .run(boxId, key, clip(meta?.subject, 500), clip(meta?.from, 320), clip(meta?.fromName, 200), clip(meta?.date, 40));
  },

  /** Zuweisung/Status ändern und im Verlauf festhalten; liefert den neuen Zustand und die Änderungen */
  update(
    boxId: string,
    key: string,
    patch: { assigneeId?: string | null; status?: TeamStatus },
    byUserId: string | null,
    opts: { auto?: boolean; meta?: TeamMessageMeta } = {},
  ): { info: TeamInboxInfo; assigned: boolean; statusChanged: boolean; previous: TeamInboxInfo } {
    return db().transaction(() => {
      this.ensure(boxId, key, opts.meta);
      const prev = this.get(boxId, key)!;
      const assigned = patch.assigneeId !== undefined && patch.assigneeId !== prev.assigneeId;
      const statusChanged = patch.status !== undefined && patch.status !== prev.status;
      if (assigned || statusChanged) {
        db()
          .prepare(`UPDATE teaminbox_items SET assignee_id = ?, status = ?, updated_at = ${NOW} WHERE box_id = ? AND msg_key = ?`)
          .run(assigned ? patch.assigneeId : prev.assigneeId, statusChanged ? patch.status : prev.status, boxId, key);
        if (assigned) historyStore.add(boxId, key, byUserId, 'assign', prev.assigneeId, patch.assigneeId ?? null);
        if (statusChanged) historyStore.add(boxId, key, byUserId, opts.auto ? 'auto' : 'status', prev.status, patch.status!);
      }
      const { updatedAt: _u, meta: _m, ...info } = this.get(boxId, key)!;
      const { updatedAt: _pu, meta: _pm, ...previous } = prev;
      return { info, assigned, statusChanged, previous };
    })();
  },

  overview(boxIds: string[], filter: TeamOverviewFilter, userId: string, limit: number): TeamOverviewItem[] {
    if (!boxIds.length) return [];
    const where: string[] = [`box_id IN (${boxIds.map(() => '?').join(',')})`];
    const args: unknown[] = [...boxIds];
    if (filter === 'mine') {
      where.push("assignee_id = ? AND status != 'done'");
      args.push(userId);
    } else if (filter === 'unassigned') where.push("assignee_id IS NULL AND status != 'done'");
    else if (filter === 'open') where.push("status != 'done'");
    else if (filter === 'done') where.push("status = 'done'");
    const rows = db()
      .prepare(`SELECT * FROM teaminbox_items WHERE ${where.join(' AND ')} ORDER BY updated_at DESC LIMIT ?`)
      .all(...args, limit) as ItemRow[];
    return rows.map((r) => ({
      ...toInfo(r),
      subject: r.subject ?? undefined,
      from: r.from_addr ?? undefined,
      fromName: r.from_name ?? undefined,
      date: r.msg_date ?? undefined,
      updatedAt: r.updated_at,
    }));
  },

  /** Mir zugewiesen und nicht erledigt, je Postfach */
  assignedOpenCounts(userId: string): Map<string, number> {
    const rows = db()
      .prepare("SELECT box_id, COUNT(*) AS n FROM teaminbox_items WHERE assignee_id = ? AND status != 'done' GROUP BY box_id")
      .all(userId) as { box_id: string; n: number }[];
    return new Map(rows.map((r) => [r.box_id, r.n]));
  },

  /** Erledigte Einträge ohne Änderung seit `days` Tagen entfernen (samt Kommentaren und Verlauf) */
  prune(days: number): number {
    return db()
      .prepare(`DELETE FROM teaminbox_items WHERE status = 'done' AND updated_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`)
      .run(`-${days} days`).changes;
  },
};

/* ───────────────────────────── Kommentare & Verlauf ───────────────────────────── */

interface CommentRow {
  id: string;
  box_id: string;
  msg_key: string;
  user_id: string | null;
  text: string;
  created_at: string;
}

const toComment = (r: CommentRow): TeamComment => ({ id: r.id, userId: r.user_id, text: r.text, createdAt: r.created_at });

export const commentStore = {
  list(boxId: string, key: string, limit = 500): TeamComment[] {
    return (
      db()
        .prepare('SELECT * FROM teaminbox_comments WHERE box_id = ? AND msg_key = ? ORDER BY created_at, rowid LIMIT ?')
        .all(boxId, key, limit) as CommentRow[]
    ).map(toComment);
  },

  count(boxId: string, key: string): number {
    return (db().prepare('SELECT COUNT(*) AS n FROM teaminbox_comments WHERE box_id = ? AND msg_key = ?').get(boxId, key) as { n: number }).n;
  },

  get(id: string): (TeamComment & { boxId: string; key: string }) | undefined {
    const r = db().prepare('SELECT * FROM teaminbox_comments WHERE id = ?').get(id) as CommentRow | undefined;
    return r ? { ...toComment(r), boxId: r.box_id, key: r.msg_key } : undefined;
  },

  add(boxId: string, key: string, userId: string, text: string, meta?: TeamMessageMeta): { comment: TeamComment; count: number } {
    return db().transaction(() => {
      itemStore.ensure(boxId, key, meta);
      const id = uuid();
      db().prepare('INSERT INTO teaminbox_comments (id, box_id, msg_key, user_id, text) VALUES (?, ?, ?, ?, ?)').run(id, boxId, key, userId, text);
      const count = this.count(boxId, key);
      db().prepare(`UPDATE teaminbox_items SET comments = ?, updated_at = ${NOW} WHERE box_id = ? AND msg_key = ?`).run(count, boxId, key);
      historyStore.add(boxId, key, userId, 'comment', null, null);
      const r = db().prepare('SELECT * FROM teaminbox_comments WHERE id = ?').get(id) as CommentRow;
      return { comment: toComment(r), count };
    })();
  },

  remove(id: string): number {
    return db().transaction(() => {
      const c = this.get(id);
      if (!c) return 0;
      db().prepare('DELETE FROM teaminbox_comments WHERE id = ?').run(id);
      const count = this.count(c.boxId, c.key);
      db().prepare('UPDATE teaminbox_items SET comments = ? WHERE box_id = ? AND msg_key = ?').run(count, c.boxId, c.key);
      return count;
    })();
  },
};

interface HistoryRow {
  id: number;
  user_id: string | null;
  action: TeamHistoryAction;
  from_value: string | null;
  to_value: string | null;
  created_at: string;
}

export const historyStore = {
  add(boxId: string, key: string, userId: string | null, action: TeamHistoryAction, from: string | null, to: string | null) {
    db()
      .prepare('INSERT INTO teaminbox_history (box_id, msg_key, user_id, action, from_value, to_value) VALUES (?, ?, ?, ?, ?, ?)')
      .run(boxId, key, userId, action, from, to);
  },

  /** Neueste zuerst */
  list(boxId: string, key: string, limit = 100): TeamHistoryEntry[] {
    return (
      db()
        .prepare('SELECT * FROM teaminbox_history WHERE box_id = ? AND msg_key = ? ORDER BY id DESC LIMIT ?')
        .all(boxId, key, limit) as HistoryRow[]
    ).map((r) => ({ id: r.id, userId: r.user_id, action: r.action, from: r.from_value, to: r.to_value, createdAt: r.created_at }));
  },
};

/* ───────────────────────────── Fundorte ───────────────────────────── */

export interface LocationRef {
  accountId: string;
  folderId: string;
  messageId: string;
}

export const locationStore = {
  /** Fundorte merken – nur schreiben, wenn sich etwas geändert hat oder der Eintrag älter als ein Tag ist */
  record(userId: string, boxId: string, entries: { key: string; ref: LocationRef }[]) {
    if (!entries.length) return;
    const stmt = db().prepare(
      `INSERT INTO teaminbox_locations (box_id, msg_key, user_id, account_id, folder_id, message_id) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(box_id, msg_key, user_id) DO UPDATE SET
         account_id = excluded.account_id, folder_id = excluded.folder_id, message_id = excluded.message_id, seen_at = ${NOW}
       WHERE teaminbox_locations.account_id != excluded.account_id OR teaminbox_locations.folder_id != excluded.folder_id
          OR teaminbox_locations.message_id != excluded.message_id
          OR teaminbox_locations.seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 day')`,
    );
    db().transaction(() => {
      for (const e of entries) stmt.run(boxId, e.key, userId, e.ref.accountId, e.ref.folderId, e.ref.messageId);
    })();
  },

  get(userId: string, boxId: string, key: string): LocationRef | undefined {
    const r = db()
      .prepare('SELECT account_id, folder_id, message_id FROM teaminbox_locations WHERE box_id = ? AND msg_key = ? AND user_id = ?')
      .get(boxId, key, userId) as { account_id: string; folder_id: string; message_id: string } | undefined;
    return r ? { accountId: r.account_id, folderId: r.folder_id, messageId: r.message_id } : undefined;
  },

  removeAccount(accountId: string) {
    db().prepare('DELETE FROM teaminbox_locations WHERE account_id = ?').run(accountId);
  },

  prune(days: number): number {
    return db().prepare(`DELETE FROM teaminbox_locations WHERE seen_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`).run(`-${days} days`).changes;
  },
};
