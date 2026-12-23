/**
 * Dokumente des Office-Editors: welche Datei (Konto + Element-ID) zu einer Tellr-Kennung gehört und wer sie außer
 * dem Besitzer bearbeiten darf. Gleiche Datei aus demselben Konto = gleiche Kennung = gleiche WOPISrc – nur so landen
 * mehrere Personen in derselben Collabora-Sitzung und sehen sich gegenseitig tippen.
 */
import crypto from 'node:crypto';
import { getDb } from '../../core/db.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const migrations = [
  {
    id: 'office-001',
    sql: `
      CREATE TABLE office_files (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        updated_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        UNIQUE (account_id, item_id)
      );
      CREATE TABLE office_grants (
        file_id TEXT NOT NULL REFERENCES office_files(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        granted_by TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (file_id, user_id)
      );
      CREATE INDEX office_grants_user ON office_grants(user_id);
    `,
  },
  {
    id: 'office-002-shares',
    sql: `
      ALTER TABLE office_files ADD COLUMN link_access INTEGER NOT NULL DEFAULT 0;
      CREATE TABLE office_conv_grants (
        file_id TEXT NOT NULL REFERENCES office_files(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL,
        granted_by TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (file_id, conversation_id)
      );
      CREATE TABLE office_call_grants (
        file_id TEXT NOT NULL REFERENCES office_files(id) ON DELETE CASCADE,
        call_id TEXT NOT NULL,
        granted_by TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (file_id, call_id)
      );
    `,
  },
];

export interface OfficeFile {
  id: string;
  owner_id: string;
  account_id: string;
  item_id: string;
  name: string;
  /** 1 = alle aus dem Mandanten des Besitzers dürfen über den Link mitbearbeiten */
  link_access: number;
  updated_at: string;
}

const FILE_COLS = 'id, owner_id, account_id, item_id, name, link_access, updated_at';

/** Höchstzahl freigegebener Personen je Dokument */
export const MAX_GRANTS = 50;

const db = () => getDb();

export const officeStore = {
  get(id: string): OfficeFile | undefined {
    return db().prepare(`SELECT ${FILE_COLS} FROM office_files WHERE id = ?`).get(id) as OfficeFile | undefined;
  },

  /** Kennung für Konto + Element anlegen bzw. die bestehende liefern (Name wird aktualisiert) */
  ensure(ownerId: string, accountId: string, itemId: string, name: string): OfficeFile {
    const existing = db().prepare('SELECT id FROM office_files WHERE account_id = ? AND item_id = ?').get(accountId, itemId) as { id: string } | undefined;
    if (existing) {
      db().prepare(`UPDATE office_files SET name = ?, owner_id = ?, updated_at = ${ISO_NOW} WHERE id = ?`).run(name, ownerId, existing.id);
      return this.get(existing.id)!;
    }
    const id = crypto.randomBytes(16).toString('base64url');
    db().prepare('INSERT INTO office_files (id, owner_id, account_id, item_id, name) VALUES (?, ?, ?, ?, ?)').run(id, ownerId, accountId, itemId, name);
    return this.get(id)!;
  },

  rename(id: string, name: string) {
    db().prepare(`UPDATE office_files SET name = ?, updated_at = ${ISO_NOW} WHERE id = ? AND name <> ?`).run(name, id, name);
  },

  /** Zuletzt geöffnete eigene und ausdrücklich freigegebene Dokumente */
  recent(userId: string, limit = 30): OfficeFile[] {
    return db()
      .prepare(
        `SELECT ${FILE_COLS} FROM office_files WHERE owner_id = ? OR id IN (SELECT file_id FROM office_grants WHERE user_id = ?)
         ORDER BY updated_at DESC LIMIT ?`,
      )
      .all(userId, userId, limit) as OfficeFile[];
  },

  setLinkAccess(id: string, enabled: boolean) {
    db().prepare('UPDATE office_files SET link_access = ? WHERE id = ?').run(enabled ? 1 : 0, id);
  },

  convGrants(fileId: string): string[] {
    return (db().prepare('SELECT conversation_id FROM office_conv_grants WHERE file_id = ?').all(fileId) as { conversation_id: string }[]).map((r) => r.conversation_id);
  },

  addConvGrant(fileId: string, conversationId: string, by: string) {
    db().prepare('INSERT OR IGNORE INTO office_conv_grants (file_id, conversation_id, granted_by) VALUES (?, ?, ?)').run(fileId, conversationId, by);
  },

  removeConvGrant(fileId: string, conversationId: string): boolean {
    return db().prepare('DELETE FROM office_conv_grants WHERE file_id = ? AND conversation_id = ?').run(fileId, conversationId).changes > 0;
  },

  callGrants(fileId: string): string[] {
    return (db().prepare('SELECT call_id FROM office_call_grants WHERE file_id = ?').all(fileId) as { call_id: string }[]).map((r) => r.call_id);
  },

  addCallGrant(fileId: string, callId: string, by: string) {
    db().prepare('INSERT OR IGNORE INTO office_call_grants (file_id, call_id, granted_by) VALUES (?, ?, ?)').run(fileId, callId, by);
  },

  grants(fileId: string): string[] {
    return (db().prepare('SELECT user_id FROM office_grants WHERE file_id = ? ORDER BY created_at').all(fileId) as { user_id: string }[]).map((r) => r.user_id);
  },

  hasGrant(fileId: string, userId: string): boolean {
    return !!db().prepare('SELECT 1 FROM office_grants WHERE file_id = ? AND user_id = ?').get(fileId, userId);
  },

  /** Freigaben ersetzen; liefert die neu hinzugekommenen Personen */
  setGrants(fileId: string, userIds: string[], by: string): string[] {
    const before = new Set(this.grants(fileId));
    const tx = db().transaction(() => {
      db().prepare('DELETE FROM office_grants WHERE file_id = ?').run(fileId);
      const ins = db().prepare('INSERT INTO office_grants (file_id, user_id, granted_by) VALUES (?, ?, ?)');
      for (const u of userIds) ins.run(fileId, u, by);
    });
    tx();
    return userIds.filter((u) => !before.has(u));
  },
};
