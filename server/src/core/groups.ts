/**
 * Vom Admin gepflegte Benutzergruppen. Mitglieder einer Gruppe sehen sich gegenseitig
 * im Chat-Verzeichnis – so lassen sich Gäste (die sonst niemanden sehen) gezielt
 * mit Kolleginnen, Kollegen oder anderen Gästen zusammenbringen.
 * Jede Gruppe gehört zu einem Mandanten; Mitglieder stammen nur aus diesem Mandanten.
 */
import { z } from 'zod';
import type { UserGroup } from '@tellr/shared';
import { uuid } from './crypto.js';
import { getDb } from './db.js';
import { BadRequestError, NotFoundError } from './errors.js';
import { DEFAULT_TENANT_ID, tenants } from './tenants.js';

interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  tenant_id: string;
}

/** Verweis auf eine Gruppe im Konfigurationsexport; ältere Dateien enthalten nur den Namen */
export interface GroupRef {
  id?: string;
  name: string;
  tenantId?: string;
}
export const groupRefSchema = z.object({ id: z.string().max(100), name: z.string().max(200), tenantId: z.string().max(100) });

const db = () => getDb();

/** Vorhandene Benutzer-IDs aus der Liste, die zum Mandanten gehören */
function existingUserIds(ids: string[], tenantId: string): string[] {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const rows = db()
    .prepare(`SELECT id FROM users WHERE tenant_id = ? AND id IN (${unique.map(() => '?').join(',')})`)
    .all(tenantId, ...unique) as { id: string }[];
  return rows.map((r) => r.id);
}

export const userGroups = {
  list(): UserGroup[] {
    const rows = db().prepare('SELECT * FROM user_groups ORDER BY name COLLATE NOCASE').all() as GroupRow[];
    const members = new Map<string, string[]>();
    for (const m of db().prepare('SELECT group_id, user_id FROM user_group_members').all() as { group_id: string; user_id: string }[]) {
      members.set(m.group_id, [...(members.get(m.group_id) ?? []), m.user_id]);
    }
    return rows.map((r) => ({ id: r.id, name: r.name, description: r.description, memberIds: members.get(r.id) ?? [], createdAt: r.created_at, tenantId: r.tenant_id }));
  },

  get(id: string): UserGroup {
    const g = this.list().find((x) => x.id === id);
    if (!g) throw new NotFoundError('Gruppe');
    return g;
  },

  /** Nur vorhandene Gruppen-IDs aus einer Liste; mit tenantId nur Gruppen dieses Mandanten */
  existingIds(ids: string[], tenantId?: string | null): string[] {
    const unique = [...new Set(ids)];
    if (!unique.length) return [];
    const rows = db()
      .prepare(`SELECT id FROM user_groups WHERE id IN (${unique.map(() => '?').join(',')}) ${tenantId ? 'AND tenant_id = ?' : ''}`)
      .all(...unique, ...(tenantId ? [tenantId] : [])) as { id: string }[];
    return rows.map((r) => r.id);
  },

  /**
   * Gruppe aus einem Konfigurationsexport hier wiederfinden: über die ID (auch neu vergebene, idMap), sonst über Name
   * und Mandant. Namen gibt es je Mandant – ist nicht eindeutig, welche gemeint ist, dann keine (undefined).
   */
  resolveRef(ref: GroupRef, idMap?: Map<string, string>): string | undefined {
    const known = ref.id ? this.existingIds([idMap?.get(ref.id) ?? ref.id])[0] : undefined;
    if (known) return known;
    const sameName = db().prepare('SELECT id, tenant_id FROM user_groups WHERE lower(name) = lower(?)').all(ref.name) as { id: string; tenant_id: string }[];
    const hits = ref.tenantId ? sameName.filter((g) => g.tenant_id === (tenants.exists(ref.tenantId!) ? ref.tenantId : DEFAULT_TENANT_ID)) : sameName;
    return hits.length === 1 ? hits[0]!.id : undefined;
  },

  /** Verweis für den Export */
  ref(id: string): GroupRef | undefined {
    return db().prepare('SELECT id, name, tenant_id AS tenantId FROM user_groups WHERE id = ?').get(id) as GroupRef | undefined;
  },

  create(input: { name: string; description?: string | null; memberIds?: string[]; tenantId?: string }): UserGroup {
    const name = input.name.trim();
    if (!name) throw new BadRequestError('Bitte einen Namen angeben');
    const tenantId = input.tenantId ?? DEFAULT_TENANT_ID;
    if (!tenants.exists(tenantId)) throw new BadRequestError('Unbekannter Mandant');
    const id = uuid();
    db().transaction(() => {
      db().prepare('INSERT INTO user_groups (id, name, description, tenant_id) VALUES (?, ?, ?, ?)').run(id, name, input.description?.trim() || null, tenantId);
      this.setMembers(id, input.memberIds ?? []);
    })();
    return this.get(id);
  },

  /** Wechselt der Mandant, fallen Mitglieder anderer Mandanten heraus */
  update(id: string, patch: { name?: string; description?: string | null; memberIds?: string[]; tenantId?: string }): UserGroup {
    const g = this.get(id);
    if (patch.tenantId !== undefined && !tenants.exists(patch.tenantId)) throw new BadRequestError('Unbekannter Mandant');
    db().transaction(() => {
      const name = patch.name === undefined ? g.name : patch.name.trim();
      if (!name) throw new BadRequestError('Bitte einen Namen angeben');
      const description = patch.description === undefined ? g.description : patch.description?.trim() || null;
      db().prepare('UPDATE user_groups SET name = ?, description = ?, tenant_id = ? WHERE id = ?').run(name, description, patch.tenantId ?? g.tenantId, id);
      this.setMembers(id, patch.memberIds ?? g.memberIds);
    })();
    return this.get(id);
  },

  /** Mitglieder setzen – nur Benutzer aus dem Mandanten der Gruppe */
  setMembers(id: string, userIds: string[]) {
    const tenantId = (db().prepare('SELECT tenant_id FROM user_groups WHERE id = ?').get(id) as { tenant_id: string } | undefined)?.tenant_id;
    if (!tenantId) throw new NotFoundError('Gruppe');
    db().prepare('DELETE FROM user_group_members WHERE group_id = ?').run(id);
    const ins = db().prepare('INSERT INTO user_group_members (group_id, user_id) VALUES (?, ?)');
    for (const u of existingUserIds(userIds, tenantId)) ins.run(id, u);
  },

  /** Benutzer in Gruppen aufnehmen (z. B. Gast nach dem Beitritt über einen Einladungslink) – nur Gruppen seines Mandanten */
  addUser(userId: string, groupIds: string[]) {
    const tenantId = (db().prepare('SELECT tenant_id FROM users WHERE id = ?').get(userId) as { tenant_id: string } | undefined)?.tenant_id;
    if (!tenantId) return;
    const ins = db().prepare('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?, ?)');
    for (const g of this.existingIds(groupIds, tenantId)) ins.run(g, userId);
  },

  delete(id: string) {
    this.get(id);
    db().prepare('DELETE FROM user_groups WHERE id = ?').run(id);
  },
};
