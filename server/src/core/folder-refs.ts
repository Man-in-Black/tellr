import { getDb } from './db.js';
import type { FolderIdChange } from './events.js';

type FolderTable = 'mail_snoozes' | 'mail_followups' | 'triage' | 'triage_failed' | 'teaminbox_locations';

/**
 * Gespeicherte Nachrichtenverweise auf die neuen Ordner-IDs umschreiben (Spalten user_id, account_id, folder_id).
 * In einem Schritt je Zeile, damit sich überschneidende Pfade nicht doppelt ersetzt werden.
 */
export function moveFolderRefs(tables: FolderTable[], { userId, accountId, moved }: FolderIdChange) {
  const db = getDb();
  const map = JSON.stringify(moved);
  db.transaction(() => {
    for (const t of tables) {
      db.prepare(
        `UPDATE OR REPLACE ${t} SET folder_id = (SELECT value ->> 'to' FROM json_each(@map) WHERE value ->> 'from' = ${t}.folder_id)
         WHERE user_id = @userId AND account_id = @accountId AND folder_id IN (SELECT value ->> 'from' FROM json_each(@map))`,
      ).run({ map, userId, accountId });
    }
  })();
}
