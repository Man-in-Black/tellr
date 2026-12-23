/**
 * Datenhaltung der Mail-Werkzeuge: Wiedervorlagen, Nachfassen, Regeln und Newsletter-Absender.
 * Nachrichten werden über (Konto, Ordner, ID) und – für verschobene Nachrichten bzw. Anbieter mit
 * ordnerabhängigen IDs (IMAP) – zusätzlich über den Message-ID-Header wiedererkannt.
 */
import type { EmailAddress } from '@tellr/shared';
import { replyPrefixStripper } from '../../core/text.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const migrations = [
  {
    id: 'mailtools-001-snooze',
    sql: `
      CREATE TABLE mail_snoozes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        group_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        folder_id TEXT NOT NULL,
        message_id TEXT NOT NULL,
        message_id_header TEXT,
        thread_id TEXT,
        subject TEXT NOT NULL DEFAULT '',
        sender_json TEXT,
        msg_date TEXT,
        until TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        woken_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX mail_snoozes_user ON mail_snoozes(user_id, account_id, folder_id, message_id);
      CREATE INDEX mail_snoozes_group ON mail_snoozes(group_id);
      CREATE INDEX mail_snoozes_due ON mail_snoozes(status, until);
    `,
  },
  {
    id: 'mailtools-002-followup',
    sql: `
      CREATE TABLE mail_followups (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        recipients_json TEXT NOT NULL DEFAULT '[]',
        sent_at TEXT NOT NULL,
        due_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        done_reason TEXT,
        done_at TEXT,
        folder_id TEXT,
        message_id TEXT,
        message_id_header TEXT,
        thread_id TEXT,
        ref_header TEXT,
        locate_attempts INTEGER NOT NULL DEFAULT 0,
        create_task INTEGER NOT NULL DEFAULT 0,
        task_json TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX mail_followups_user ON mail_followups(user_id, status);
      CREATE INDEX mail_followups_due ON mail_followups(status, due_at);
    `,
  },
  {
    id: 'mailtools-003-rules',
    sql: `
      CREATE TABLE mail_rules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0,
        match_all INTEGER NOT NULL DEFAULT 1,
        conditions_json TEXT NOT NULL DEFAULT '[]',
        actions_json TEXT NOT NULL DEFAULT '[]',
        stop INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX mail_rules_user ON mail_rules(user_id, sort);
    `,
  },
  {
    id: 'mailtools-004-newsletter',
    sql: `
      CREATE TABLE mail_newsletter_senders (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        account_id TEXT NOT NULL,
        address TEXT NOT NULL,
        name TEXT,
        list_unsubscribe TEXT,
        one_click INTEGER NOT NULL DEFAULT 0,
        checked_at TEXT,
        unsubscribed_at TEXT,
        unsubscribe_method TEXT,
        PRIMARY KEY (user_id, account_id, address)
      );
    `,
  },
  {
    id: 'mailtools-005-rule-account',
    sql: `ALTER TABLE mail_rules ADD COLUMN account_id TEXT;`,
  },
];

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const lower = (s: string | undefined | null) => (s ?? '').trim().toLowerCase();

const withoutReplyPrefix = replyPrefixStripper(['re', 'aw', 'wg', 'fw', 'fwd', 'antw', 'sv', 'vs', 'tr', 'rif', 'ref']);

/** Betreff ohne Antwort-/Weiterleitungs-Präfixe (Re:, AW:, WG:, Fwd: …), klein geschrieben */
export function normSubject(s: string | undefined | null): string {
  return withoutReplyPrefix(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Adresse kürzen/bereinigen für die Ablage */
export function cleanAddress(a: EmailAddress | undefined | null): EmailAddress | undefined {
  if (!a?.address) return undefined;
  return { address: String(a.address).slice(0, 320), ...(a.name ? { name: String(a.name).slice(0, 200) } : {}) };
}

/** Link in den Web-Client (gleiches Format wie web/src/features/mail/links.ts) */
export function messageUrl(accountId: string, folderId: string, id: string): string {
  const b = (v: string) => Buffer.from(v, 'utf8').toString('base64url');
  return `/mail/f/${accountId}/${b(folderId)}?m=${[accountId, folderId, id].map(b).join('.')}`;
}
