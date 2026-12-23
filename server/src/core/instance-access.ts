/**
 * Zuweisung von Instanzen angebundener Dienste (Paperless, Mail-Archiver, BookStack, mailcow, 3CX …) an alle
 * Benutzer, einzelne Benutzer oder Gruppen.
 *
 * Jede Instanz-Tabelle hat eine Spalte `all_users`; zugewiesene Benutzer und Gruppen liegen in zwei Tabellen
 * des Moduls (Spalten `instance_id` + `user_id` bzw. `instance_id` + `group_id`, mit ON DELETE CASCADE).
 * „Alle Benutzer“ schließt Gäste aus; einzeln zugewiesen sehen auch Gäste die Instanz.
 * Delegierte Verwalter (tenantScope) ändern nur Zuweisungen innerhalb ihres Mandanten, fremde bleiben erhalten.
 */
import { z } from 'zod';
import type { ServicePrincipals } from '@tellr/shared';
import { getDb } from './db.js';
import { groupRefSchema, userGroups, type GroupRef } from './groups.js';
import { userMoveHandlers } from './tenants.js';

const db = () => getDb();

export interface AccessTables {
  /** Tabelle instance_id ↔ user_id */
  users: string;
  /** Tabelle instance_id ↔ group_id */
  groups: string;
}

/** Felder der Zuweisung in Admin-Eingaben */
export const assignmentFields = {
  allUsers: z.boolean().default(true),
  userIds: z.array(z.string().max(100)).max(5000).default([]),
  groupIds: z.array(z.string().max(100)).max(1000).default([]),
};

/** Zuweisung im Export: Adressen statt Benutzer-IDs, Namen statt Gruppen-IDs */
export const assignmentExportFields = {
  allUsers: z.boolean().default(true),
  users: z.array(z.string().max(320)).max(5000).default([]),
  groups: z.array(z.string().max(200)).max(1000).default([]),
  /** Eindeutige Verweise (ID, Mandant); fehlen in älteren Dateien */
  groupRefs: z.array(groupRefSchema).max(1000).optional(),
};

const inList = (ids: string[]) => ids.map(() => '?').join(',');

/** Benutzer und Gruppen, die ein Verwalter zuweisen darf (delegiert: nur eigener Mandant) */
export function principals(scope: string | null): ServicePrincipals {
  const users = db()
    .prepare(`SELECT id, name, email FROM users ${scope ? 'WHERE tenant_id = ?' : ''} ORDER BY name COLLATE NOCASE`)
    .all(...(scope ? [scope] : [])) as { id: string; name: string | null; email: string }[];
  const groups = db()
    .prepare(`SELECT id, name FROM user_groups ${scope ? 'WHERE tenant_id = ?' : ''} ORDER BY name COLLATE NOCASE`)
    .all(...(scope ? [scope] : [])) as { id: string; name: string }[];
  return { users: users.map((u) => ({ id: u.id, name: u.name || u.email, email: u.email })), groups };
}

export function instanceAccess(t: AccessTables) {
  // Einzelne Zuweisungen gelten im Mandanten, in dem sie vergeben wurden (Tabelle fehlt, wenn das Modul abgeschaltet ist)
  userMoveHandlers.push((userId) => {
    if (!db().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(t.users)) return { removed: 0 };
    return { removed: db().prepare(`DELETE FROM ${t.users} WHERE user_id = ?`).run(userId).changes };
  });
  const userIdsOf = (id: string) => (db().prepare(`SELECT user_id FROM ${t.users} WHERE instance_id = ?`).all(id) as { user_id: string }[]).map((r) => r.user_id);
  const groupIdsOf = (id: string) => (db().prepare(`SELECT group_id FROM ${t.groups} WHERE instance_id = ?`).all(id) as { group_id: string }[]).map((r) => r.group_id);

  const inScope = (table: 'users' | 'user_groups', ids: string[], scope: string | null): string[] =>
    ids.length
      ? (db()
          .prepare(`SELECT id FROM ${table} WHERE id IN (${inList(ids)}) ${scope ? 'AND tenant_id = ?' : ''}`)
          .all(...ids, ...(scope ? [scope] : [])) as { id: string }[]).map((r) => r.id)
      : [];

  return {
    /**
     * SQL-Bedingung „der Benutzer darf die Instanz <alias> nutzen“ (Instanz-Tabelle mit Spalte all_users).
     * Parameter: params(userId).
     */
    cond(alias = 'i'): string {
      return `((${alias}.all_users = 1 AND EXISTS (SELECT 1 FROM users acc_u WHERE acc_u.id = ? AND acc_u.is_guest = 0))
        OR EXISTS (SELECT 1 FROM ${t.users} acc_iu WHERE acc_iu.instance_id = ${alias}.id AND acc_iu.user_id = ?)
        OR EXISTS (SELECT 1 FROM ${t.groups} acc_ig JOIN user_group_members acc_m ON acc_m.group_id = acc_ig.group_id
                   WHERE acc_ig.instance_id = ${alias}.id AND acc_m.user_id = ?))`;
    },

    params(userId: string): string[] {
      return [userId, userId, userId];
    },

    /** Darf der Benutzer die Instanz nutzen? */
    canUse(instanceId: string, allUsers: boolean, userId: string): boolean {
      if (allUsers) {
        const u = db().prepare('SELECT is_guest FROM users WHERE id = ?').get(userId) as { is_guest: number } | undefined;
        if (u && !u.is_guest) return true;
      }
      if (db().prepare(`SELECT 1 FROM ${t.users} WHERE instance_id = ? AND user_id = ?`).get(instanceId, userId)) return true;
      return !!db()
        .prepare(`SELECT 1 FROM ${t.groups} g JOIN user_group_members m ON m.group_id = g.group_id WHERE g.instance_id = ? AND m.user_id = ?`)
        .get(instanceId, userId);
    },

    get(instanceId: string): { userIds: string[]; groupIds: string[] } {
      return { userIds: userIdsOf(instanceId), groupIds: groupIdsOf(instanceId) };
    },

    /** Benutzer/Gruppen setzen; delegierte Verwalter (scope) ändern nur Zuweisungen ihres Mandanten, fremde bleiben */
    set(instanceId: string, userIds: string[], groupIds: string[], scope: string | null) {
      const oldUsers = userIdsOf(instanceId);
      const oldGroups = groupIdsOf(instanceId);
      const keepUsers = scope ? oldUsers.filter((u) => !inScope('users', [u], scope).length) : [];
      const keepGroups = scope ? oldGroups.filter((g) => !inScope('user_groups', [g], scope).length) : [];
      const users = [...new Set([...keepUsers, ...inScope('users', [...new Set(userIds)], scope)])];
      const groups = [...new Set([...keepGroups, ...inScope('user_groups', [...new Set(groupIds)], scope)])];
      db().prepare(`DELETE FROM ${t.users} WHERE instance_id = ?`).run(instanceId);
      db().prepare(`DELETE FROM ${t.groups} WHERE instance_id = ?`).run(instanceId);
      const iu = db().prepare(`INSERT INTO ${t.users} (instance_id, user_id) VALUES (?, ?)`);
      const ig = db().prepare(`INSERT INTO ${t.groups} (instance_id, group_id) VALUES (?, ?)`);
      for (const u of users) iu.run(instanceId, u);
      for (const g of groups) ig.run(instanceId, g);
    },

    /** Zuweisung für den Export: Adressen und Gruppennamen */
    exportNames(instanceId: string): { users: string[]; groups: string[]; groupRefs: GroupRef[] } {
      const users = db()
        .prepare(`SELECT u.email FROM ${t.users} a JOIN users u ON u.id = a.user_id WHERE a.instance_id = ? ORDER BY u.email`)
        .all(instanceId) as { email: string }[];
      const groups = db()
        .prepare(`SELECT g.id, g.name, g.tenant_id AS tenantId FROM ${t.groups} a JOIN user_groups g ON g.id = a.group_id WHERE a.instance_id = ? ORDER BY g.name`)
        .all(instanceId) as Required<GroupRef>[];
      return { users: users.map((r) => r.email), groups: groups.map((r) => r.name), groupRefs: groups };
    },
  };
}

/** Zuweisung aus dem Export (Adressen, Gruppennamen) in IDs übersetzen; missing = hier unbekannt oder nicht eindeutig */
export function importAssignment(
  v: { users: string[]; groups: string[]; groupRefs?: GroupRef[] },
  userIdByEmail: (email: string, opts?: { allowGuests?: boolean }) => string | null | undefined,
  idMap?: Map<string, string>,
): { userIds: string[]; groupIds: string[]; missing: number } {
  const userIds = v.users.map((e) => userIdByEmail(e, { allowGuests: true })).filter((x): x is string => !!x);
  const refs: GroupRef[] = v.groupRefs ?? v.groups.map((name) => ({ name }));
  const groupIds = refs.map((g) => userGroups.resolveRef(g, idMap)).filter((x): x is string => !!x);
  return { userIds, groupIds, missing: v.users.length - userIds.length + refs.length - groupIds.length };
}
