/**
 * Rollen: vom Super-Admin gepflegte Bündel von Modul-Berechtigungen (z. B. "mailcow.manage"), zugewiesen an
 * Benutzer und/oder Benutzergruppen. Super-Admins (users.is_admin) brauchen keine Rollen – sie dürfen alles.
 * Gäste und gesperrte Konten erhalten über Rollen nie Berechtigungen.
 */
import type { Role } from '@tellr/shared';
import { uuid } from './crypto.js';
import { getDb } from './db.js';
import { BadRequestError, NotFoundError } from './errors.js';

interface RoleRow {
  id: string;
  name: string;
  description: string | null;
  permissions_json: string;
  created_at: string;
}

/** Form einer Berechtigungs-ID: <modul>.<config|manage> */
export const PERMISSION_ID = /^[a-z0-9_-]{1,50}\.(config|manage)$/;

const db = () => getDb();

function parsePermissions(json: string): string[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((p): p is string => typeof p === 'string' && PERMISSION_ID.test(p)) : [];
  } catch {
    return [];
  }
}

function existing(table: 'users' | 'user_groups', ids: string[], extra = ''): string[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = db()
    .prepare(`SELECT id FROM ${table} WHERE id IN (${unique.map(() => '?').join(',')}) ${extra}`)
    .all(...unique) as { id: string }[];
  return rows.map((r) => r.id);
}

export interface RoleInput {
  name: string;
  description?: string | null;
  permissions?: string[];
  userIds?: string[];
  groupIds?: string[];
}

export const roles = {
  list(): Role[] {
    const rows = db().prepare('SELECT * FROM roles ORDER BY name COLLATE NOCASE').all() as RoleRow[];
    const usersOf = new Map<string, string[]>();
    for (const r of db().prepare('SELECT role_id, user_id FROM role_users').all() as { role_id: string; user_id: string }[]) {
      usersOf.set(r.role_id, [...(usersOf.get(r.role_id) ?? []), r.user_id]);
    }
    const groupsOf = new Map<string, string[]>();
    for (const r of db().prepare('SELECT role_id, group_id FROM role_groups').all() as { role_id: string; group_id: string }[]) {
      groupsOf.set(r.role_id, [...(groupsOf.get(r.role_id) ?? []), r.group_id]);
    }
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      permissions: parsePermissions(r.permissions_json),
      userIds: usersOf.get(r.id) ?? [],
      groupIds: groupsOf.get(r.id) ?? [],
      createdAt: r.created_at,
    }));
  },

  get(id: string): Role {
    const r = this.list().find((x) => x.id === id);
    if (!r) throw new NotFoundError('Rolle');
    return r;
  },

  /**
   * known: Berechtigungen der aktiven Module. Unbekannte IDs aus der Eingabe werden verworfen; schon gespeicherte
   * Berechtigungen gerade abgeschalteter Module (previous) bleiben erhalten.
   */
  create(input: RoleInput, known: Set<string>): Role {
    const name = input.name.trim();
    if (!name) throw new BadRequestError('Bitte einen Namen angeben');
    const id = uuid();
    db().transaction(() => {
      db()
        .prepare('INSERT INTO roles (id, name, description, permissions_json) VALUES (?, ?, ?, ?)')
        .run(id, name, input.description?.trim() || null, JSON.stringify(cleanPermissions(input.permissions ?? [], known, [])));
      this.setUsers(id, input.userIds ?? []);
      this.setGroups(id, input.groupIds ?? []);
    })();
    return this.get(id);
  },

  update(id: string, patch: Partial<RoleInput>, known: Set<string>): Role {
    const r = this.get(id);
    db().transaction(() => {
      const name = patch.name === undefined ? r.name : patch.name.trim();
      if (!name) throw new BadRequestError('Bitte einen Namen angeben');
      const description = patch.description === undefined ? r.description : patch.description?.trim() || null;
      const permissions = patch.permissions === undefined ? r.permissions : cleanPermissions(patch.permissions, known, r.permissions);
      db().prepare('UPDATE roles SET name = ?, description = ?, permissions_json = ? WHERE id = ?').run(name, description, JSON.stringify(permissions), id);
      if (patch.userIds) this.setUsers(id, patch.userIds);
      if (patch.groupIds) this.setGroups(id, patch.groupIds);
    })();
    return this.get(id);
  },

  /** Nur vorhandene Benutzer, keine Gäste (die bekämen über Rollen ohnehin keine Rechte) */
  setUsers(id: string, userIds: string[]) {
    db().prepare('DELETE FROM role_users WHERE role_id = ?').run(id);
    const ins = db().prepare('INSERT INTO role_users (role_id, user_id) VALUES (?, ?)');
    for (const u of existing('users', userIds, 'AND is_guest = 0')) ins.run(id, u);
  },

  setGroups(id: string, groupIds: string[]) {
    db().prepare('DELETE FROM role_groups WHERE role_id = ?').run(id);
    const ins = db().prepare('INSERT INTO role_groups (role_id, group_id) VALUES (?, ?)');
    for (const g of existing('user_groups', groupIds)) ins.run(id, g);
  },

  delete(id: string) {
    this.get(id);
    db().prepare('DELETE FROM roles WHERE id = ?').run(id);
  },

  /** Direkt (nicht über Gruppen) zugewiesene Rollen eines Benutzers */
  directRoleIds(userId: string): string[] {
    return (db().prepare('SELECT role_id FROM role_users WHERE user_id = ?').all(userId) as { role_id: string }[]).map((r) => r.role_id);
  },

  /**
   * Rollen, die jemand mit diesen Berechtigungen vergeben darf: null = alle (Super-Admin), sonst nur Rollen, deren
   * Berechtigungen vollständig in den eigenen enthalten sind – niemand verschafft anderen mehr Rechte als er selbst hat
   */
  assignable(own: string[] | null): Role[] {
    const all = this.list();
    if (!own) return all;
    const mine = new Set(own);
    return all.filter((r) => r.permissions.every((p) => mine.has(p)));
  },

  /**
   * Direkte Rollen eines Benutzers setzen. allowed: Rollen-IDs, die geändert werden dürfen (null = alle) – andere
   * zugewiesene Rollen bleiben unverändert, andere gewünschte werden ignoriert. Gäste erhalten keine Rollen.
   * Liefert hinzugefügte und entfernte Rollen-IDs.
   */
  setUserRoles(userId: string, desired: string[], allowed: Set<string> | null): { added: string[]; removed: string[] } {
    const known = new Set(this.list().map((r) => r.id));
    const may = (id: string) => known.has(id) && (!allowed || allowed.has(id));
    const current = new Set(this.directRoleIds(userId));
    const guest = !!(db().prepare('SELECT is_guest FROM users WHERE id = ?').get(userId) as { is_guest: number } | undefined)?.is_guest;
    const want = new Set(guest ? [] : desired.filter(may));
    const added = [...want].filter((id) => !current.has(id));
    const removed = [...current].filter((id) => may(id) && !want.has(id));
    db().transaction(() => {
      const ins = db().prepare('INSERT OR IGNORE INTO role_users (role_id, user_id) VALUES (?, ?)');
      const del = db().prepare('DELETE FROM role_users WHERE role_id = ? AND user_id = ?');
      for (const id of added) ins.run(id, userId);
      for (const id of removed) del.run(id, userId);
    })();
    return { added, removed };
  },

  /**
   * Alle Berechtigungen aus den Rollen eines Benutzers (direkt oder über Gruppen) – UNABHÄNGIG davon, ob das Konto
   * gesperrt oder Gast ist. Für Prüfungen „darf X diesen Benutzer verwalten?“: Wer ein gesperrtes Konto entsperrt
   * oder dessen Passwort setzt, bekäme sonst dessen (ruhende) Rechte.
   */
  assignedPermissionsFor(userId: string): string[] {
    const rows = db()
      .prepare(
        `SELECT r.permissions_json FROM roles r
         WHERE r.id IN (
             SELECT role_id FROM role_users WHERE user_id = ?
             UNION
             SELECT rg.role_id FROM role_groups rg JOIN user_group_members m ON m.group_id = rg.group_id WHERE m.user_id = ?
           )`,
      )
      .all(userId, userId) as { permissions_json: string }[];
    return [...new Set(rows.flatMap((r) => parsePermissions(r.permissions_json)))].sort();
  },

  /**
   * Berechtigungen eines Benutzers aus allen Rollen (direkt oder über Gruppen). Gäste und gesperrte Konten: keine.
   * Super-Admins: hier ebenfalls leer – sie werden an den Prüfstellen gesondert behandelt.
   */
  permissionsFor(userId: string): string[] {
    const rows = db()
      .prepare(
        `SELECT r.permissions_json FROM roles r
         WHERE EXISTS (SELECT 1 FROM users u WHERE u.id = ? AND u.is_guest = 0 AND u.disabled = 0)
           AND r.id IN (
             SELECT role_id FROM role_users WHERE user_id = ?
             UNION
             SELECT rg.role_id FROM role_groups rg JOIN user_group_members m ON m.group_id = rg.group_id WHERE m.user_id = ?
           )`,
      )
      .all(userId, userId, userId) as { permissions_json: string }[];
    return [...new Set(rows.flatMap((r) => parsePermissions(r.permissions_json)))].sort();
  },
};

function cleanPermissions(input: string[], known: Set<string>, previous: string[]): string[] {
  const keep = previous.filter((p) => !known.has(p));
  return [...new Set([...input.filter((p) => known.has(p)), ...keep])].sort();
}
