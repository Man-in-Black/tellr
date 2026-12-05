/**
 * Wiedervorlage: Nachrichten bzw. ganze Unterhaltungen bis zu einem Zeitpunkt ausblenden.
 * Bei Fälligkeit werden sie (falls der Anbieter es kann) als ungelesen markiert, per Echtzeit-Ereignis
 * und Web Push gemeldet und in der Liste als „Wiedervorlage“ gekennzeichnet.
 */
import { randomUUID } from 'node:crypto';
import type { MessageSummary, SnoozedItem, SnoozeInfo, SnoozeTarget } from '@tellr/shared';
import { getDb } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { cleanAddress, parseJson } from './store.js';

/** Offene Wiedervorlagen (Nachrichten) je Benutzer */
export const MAX_PENDING_SNOOZES = 5000;
/** Fällig gewordene bleiben so lange gekennzeichnet bzw. in der Übersicht */
const WOKEN_KEEP_MS = 3 * 86_400_000;
/** Kennzeichnung „Wiedervorlage“ auch für bereits gelesene Nachrichten so lange nach dem Fälligwerden */
const WOKEN_BADGE_MS = 12 * 3600_000;

interface Row {
  id: string;
  user_id: string;
  group_id: string;
  account_id: string;
  folder_id: string;
  message_id: string;
  message_id_header: string | null;
  thread_id: string | null;
  subject: string;
  sender_json: string | null;
  msg_date: string | null;
  until: string;
  status: 'pending' | 'woken';
  woken_at: string | null;
}

/** Gruppe (Nachricht bzw. Unterhaltung) → Übersichtseintrag; die neueste Nachricht vertritt die Gruppe */
function toItems(rows: Row[]): SnoozedItem[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const list = groups.get(r.group_id) ?? [];
    list.push(r);
    groups.set(r.group_id, list);
  }
  const out: SnoozedItem[] = [];
  for (const [groupId, list] of groups) {
    const latest = [...list].sort((a, b) => (b.msg_date ?? '').localeCompare(a.msg_date ?? ''))[0]!;
    out.push({
      groupId,
      accountId: latest.account_id,
      folderId: latest.folder_id,
      id: latest.message_id,
      subject: latest.subject,
      from: parseJson(latest.sender_json, undefined),
      date: latest.msg_date ?? undefined,
      until: latest.until,
      state: latest.status,
      wokenAt: latest.woken_at,
      count: list.length,
    });
  }
  return out.sort((a, b) => a.until.localeCompare(b.until));
}

export const snoozeStore = {
  /** Wiedervorlage anlegen; vorhandene Wiedervorlagen derselben Nachrichten werden ersetzt */
  add(userId: string, targets: SnoozeTarget[], until: string): string {
    const db = getDb();
    const groupId = randomUUID();
    // IDs sind je Ordner eindeutig (IMAP: UIDs)
    const del = db.prepare('DELETE FROM mail_snoozes WHERE user_id = ? AND account_id = ? AND folder_id = ? AND message_id = ?');
    const ins = db.prepare(
      `INSERT INTO mail_snoozes (id, user_id, group_id, account_id, folder_id, message_id, message_id_header, thread_id, subject, sender_json, msg_date, until)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    db.transaction(() => {
      for (const t of targets) del.run(userId, t.accountId, t.folderId, t.id);
      const { n } = db.prepare(`SELECT COUNT(*) AS n FROM mail_snoozes WHERE user_id = ? AND status = 'pending'`).get(userId) as { n: number };
      if (n + targets.length > MAX_PENDING_SNOOZES) throw new AppError(413, 'snooze_quota', `Höchstens ${MAX_PENDING_SNOOZES} Wiedervorlagen gleichzeitig`);
      for (const t of targets) {
        const from = cleanAddress(t.from);
        ins.run(
          randomUUID(),
          userId,
          groupId,
          t.accountId,
          t.folderId,
          t.id,
          t.messageIdHeader || null,
          t.threadId || null,
          (t.subject ?? '').slice(0, 1000),
          from ? JSON.stringify(from) : null,
          t.date || null,
          until,
        );
      }
    })();
    return groupId;
  },

  /** Geplante und kürzlich fällig gewordene Wiedervorlagen */
  list(userId: string): SnoozedItem[] {
    const rows = getDb()
      .prepare(`SELECT * FROM mail_snoozes WHERE user_id = ? AND (status = 'pending' OR woken_at > ?) ORDER BY until`)
      .all(userId, new Date(Date.now() - WOKEN_KEEP_MS).toISOString()) as Row[];
    return toItems(rows);
  },

  groupRows(userId: string, groupId: string): Row[] {
    return getDb().prepare('SELECT * FROM mail_snoozes WHERE user_id = ? AND group_id = ?').all(userId, groupId) as Row[];
  },

  /** Zeitpunkt ändern (auch für bereits fällig gewordene: erneut wiedervorlegen) */
  reschedule(userId: string, groupId: string, until: string): number {
    return getDb()
      .prepare(`UPDATE mail_snoozes SET until = ?, status = 'pending', woken_at = NULL WHERE user_id = ? AND group_id = ?`)
      .run(until, userId, groupId).changes;
  },

  remove(userId: string, groupId: string): number {
    return getDb().prepare('DELETE FROM mail_snoozes WHERE user_id = ? AND group_id = ?').run(userId, groupId).changes;
  },

  /**
   * Wiedervorlage-Infos für eine Liste. Treffer über (Konto, Ordner, ID) – bei IMAP sind IDs nur je Ordner
   * eindeutig –, sonst über den Message-ID-Header (nach dem Verschieben neue ID bzw. UID).
   */
  lookup(
    userId: string,
    items: Pick<MessageSummary, 'accountId' | 'folderId' | 'id' | 'messageIdHeader' | 'seen'>[],
    defaults: { accountId?: string; folderId?: string },
  ): (SnoozeInfo | undefined)[] {
    if (!items.length) return [];
    const rows = getDb()
      .prepare(
        `SELECT account_id, folder_id, message_id, message_id_header, until, status, woken_at FROM mail_snoozes
         WHERE user_id = ? AND (status = 'pending' OR woken_at > ?)`,
      )
      .all(userId, new Date(Date.now() - WOKEN_KEEP_MS).toISOString()) as Pick<Row, 'account_id' | 'folder_id' | 'message_id' | 'message_id_header' | 'until' | 'status' | 'woken_at'>[];
    if (!rows.length) return items.map(() => undefined);
    const byId = new Map<string, (typeof rows)[number]>();
    const byHeader = new Map<string, (typeof rows)[number]>();
    for (const r of rows) {
      byId.set(`${r.account_id}\u0000${r.folder_id}\u0000${r.message_id}`, r);
      if (r.message_id_header) byHeader.set(`${r.account_id}\u0000${r.message_id_header}`, r);
    }
    const badgeSince = new Date(Date.now() - WOKEN_BADGE_MS).toISOString();
    return items.map((m) => {
      const acc = m.accountId || defaults.accountId || '';
      const folder = m.folderId || defaults.folderId || '';
      const r = byId.get(`${acc}\u0000${folder}\u0000${m.id}`) ?? (m.messageIdHeader ? byHeader.get(`${acc}\u0000${m.messageIdHeader}`) : undefined);
      if (!r) return undefined;
      if (r.status === 'woken' && m.seen && (r.woken_at ?? '') < badgeSince) return undefined;
      return { until: r.until, state: r.status };
    });
  },

  /** Fällige Gruppen (Benutzer nicht gesperrt) */
  dueGroups(now: string, limit: number): { group_id: string; user_id: string }[] {
    return getDb()
      .prepare(
        `SELECT DISTINCT s.group_id, s.user_id FROM mail_snoozes s JOIN users u ON u.id = s.user_id
         WHERE s.status = 'pending' AND s.until <= ? AND u.disabled = 0 LIMIT ?`,
      )
      .all(now, limit) as { group_id: string; user_id: string }[];
  },

  /** Gruppe als fällig markieren; false = schon von anderer Stelle erledigt */
  claim(groupId: string): boolean {
    return (
      getDb()
        .prepare(`UPDATE mail_snoozes SET status = 'woken', woken_at = ? WHERE group_id = ? AND status = 'pending'`)
        .run(new Date().toISOString(), groupId).changes > 0
    );
  },

  /** Offene Wiedervorlagen einer Unterhaltung (neue Antwort weckt sie vorzeitig) */
  pendingGroupsForThreads(userId: string, accountId: string, threadIds: string[]): string[] {
    if (!threadIds.length) return [];
    const rows = getDb()
      .prepare(
        `SELECT DISTINCT group_id FROM mail_snoozes WHERE user_id = ? AND account_id = ? AND status = 'pending'
         AND thread_id IN (${threadIds.map(() => '?').join(',')})`,
      )
      .all(userId, accountId, ...threadIds) as { group_id: string }[];
    return rows.map((r) => r.group_id);
  },

  /** Nachricht gelöscht/verschoben (durch Tellr): Wiedervorlage folgt nicht – beim Löschen entfernen */
  removeMessages(userId: string, accountId: string, folderId: string, ids: string[]) {
    const del = getDb().prepare('DELETE FROM mail_snoozes WHERE user_id = ? AND account_id = ? AND folder_id = ? AND message_id = ?');
    getDb().transaction(() => {
      for (const id of ids) del.run(userId, accountId, folderId, id);
    })();
  },

  removeAccount(accountId: string) {
    getDb().prepare('DELETE FROM mail_snoozes WHERE account_id = ?').run(accountId);
  },

  prune(): number {
    return getDb()
      .prepare(`DELETE FROM mail_snoozes WHERE status = 'woken' AND woken_at < ?`)
      .run(new Date(Date.now() - WOKEN_KEEP_MS).toISOString()).changes;
  },

  toItems,
};

export type SnoozeRow = Row;
