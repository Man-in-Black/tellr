/**
 * Rollen: Bündel von Modul-Berechtigungen für Benutzer und Gruppen. Je Modul gibt es „Anbindung einrichten“
 * (Adresse, Zugangsdaten) und – wo vorhanden – „Verwalten“ (Postfächer, Nebenstellen …). Super-Admins dürfen alles.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeySquare, MoreHorizontal, Pencil, Plus, Search, Trash2 } from 'lucide-react';
import type { AdminUser, PermissionInfo, Role, RolesView, UserGroup } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Avatar, Badge, Button, Card, Checkbox, Dropdown, EmptyState, Field, Input, Modal, PageHeader, Skeleton, Tabs, Textarea, useConfirm } from '@/components/ui';
import { HelpBox } from '@/features/settings/ui';
import { cn } from '@/lib/utils';

const rolesKey = ['admin', 'roles'] as const;
const usersKey = ['admin', 'users'] as const;
const groupsKey = ['admin', 'groups'] as const;

/** Berechtigungen nach Modul gruppiert, Module alphabetisch, „Anbindung“ vor „Verwalten“ */
function byModule(perms: PermissionInfo[]) {
  const map = new Map<string, { name: string; items: PermissionInfo[] }>();
  for (const p of perms) {
    const entry = map.get(p.module) ?? { name: p.moduleName, items: [] };
    entry.items.push(p);
    map.set(p.module, entry);
  }
  return [...map.entries()]
    .map(([id, v]) => ({ id, name: v.name, items: v.items.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'config' ? -1 : 1)) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'de'));
}

export function RolesSection() {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const { data, isLoading } = useQuery({ queryKey: rolesKey, queryFn: () => api<RolesView>('/admin/roles') });
  const { data: users } = useQuery({ queryKey: usersKey, queryFn: () => api<AdminUser[]>('/admin/users') });
  const { data: groups } = useQuery({ queryKey: groupsKey, queryFn: () => api<UserGroup[]>('/admin/groups') });
  const [editing, setEditing] = useState<Role | 'new' | null>(null);

  const permLabel = useMemo(() => new Map((data?.permissions ?? []).map((p) => [p.id, `${p.moduleName}: ${p.label}`])), [data]);

  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/roles/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: rolesKey }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        icon={<KeySquare />}
        title="Rollen"
        description="Rollen geben Benutzern Verwaltungsrechte für einzelne Module, z. B. „mailcow-Admin“ oder „Telefonie“. Wer eine Rolle hat, sieht im Admin-Bereich nur die passenden Abschnitte. Super-Admins dürfen immer alles."
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            Neue Rolle
          </Button>
        }
      />

      <Card icon={<KeySquare />} title="Rollen" bodyClassName="p-0">
        {isLoading ? (
          <div className="space-y-2 p-5">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : !data?.roles.length ? (
          <div className="p-5">
            <EmptyState title="Noch keine Rollen">Lege eine Rolle an, z. B. „Mail-Admin“ mit den Berechtigungen für mailcow und den Mail-Archiver.</EmptyState>
          </div>
        ) : (
          <div className="divide-y divide-border">
            {data.roles.map((r) => (
              <div key={r.id} className="flex items-center gap-3 px-5 py-3">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(r)}>
                  <div className="truncate text-sm font-medium">{r.name}</div>
                  <div className="truncate text-xs text-muted">
                    {r.userIds.length} Benutzer
                    {r.groupIds.length ? ` · ${r.groupIds.length} ${r.groupIds.length === 1 ? 'Gruppe' : 'Gruppen'}` : ''}
                    {r.description ? ` · ${r.description}` : ''}
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">
                    {r.permissions.length ? (
                      r.permissions.map((p) => (
                        <Badge key={p} tone="info">
                          {permLabel.get(p) ?? `${p} (Modul aus)`}
                        </Badge>
                      ))
                    ) : (
                      <Badge tone="warning">keine Berechtigungen</Badge>
                    )}
                  </div>
                </button>
                <Dropdown
                  align="right"
                  trigger={
                    <button type="button" className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg" aria-label="Aktionen">
                      <MoreHorizontal className="h-4 w-4" />
                    </button>
                  }
                  items={[
                    { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(r) },
                    {
                      label: 'Löschen',
                      icon: <Trash2 />,
                      danger: true,
                      onClick: async () => {
                        if (await confirm(<>Rolle <b>{r.name}</b> löschen? Ihre Mitglieder verlieren die Berechtigungen sofort.</>, { danger: true })) remove.mutate(r.id);
                      },
                    },
                  ]}
                />
              </div>
            ))}
          </div>
        )}
      </Card>

      {editing && data && (
        <RoleDialog
          role={editing === 'new' ? null : editing}
          permissions={data.permissions}
          users={(users ?? []).filter((u) => !u.isGuest)}
          groups={groups ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => void qc.invalidateQueries({ queryKey: rolesKey })}
        />
      )}
      {dialog}
    </div>
  );
}

function RoleDialog({
  role,
  permissions,
  users,
  groups,
  onClose,
  onSaved,
}: {
  role: Role | null;
  permissions: PermissionInfo[];
  users: AdminUser[];
  groups: UserGroup[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [perms, setPerms] = useState<string[]>(role?.permissions ?? []);
  const [userIds, setUserIds] = useState<string[]>(role?.userIds ?? []);
  const [groupIds, setGroupIds] = useState<string[]>(role?.groupIds ?? []);
  const [tab, setTab] = useState<'perms' | 'users' | 'groups'>('perms');
  const [q, setQ] = useState('');

  const modules = useMemo(() => byModule(permissions), [permissions]);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  const hasConfig = perms.some((p) => p.endsWith('.config'));

  const save = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, permissions: perms, userIds, groupIds };
      return role ? api(`/admin/roles/${role.id}`, { method: 'PATCH', body }) : api('/admin/roles', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success('Gespeichert');
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const userList = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    return [...users]
      .filter((u) => !term || `${u.name} ${u.email}`.toLocaleLowerCase('de').includes(term))
      .sort((a, b) => Number(userIds.includes(b.id)) - Number(userIds.includes(a.id)) || a.name.localeCompare(b.name, 'de'));
    // Sortierung nur beim Öffnen/Suchen neu – sonst springen Einträge beim Anhaken
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, q]);

  const rowClass = (on: boolean) => cn('flex w-full gap-3 border-b border-border/60 px-3 py-2 last:border-b-0 hover:bg-hover', on && 'bg-primary-soft hover:bg-primary-soft');

  return (
    <Modal
      open
      onClose={onClose}
      title={role ? 'Rolle bearbeiten' : 'Neue Rolle'}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim()} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Name">
          <Input value={name} maxLength={80} placeholder="z. B. Mail-Admin" onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="Beschreibung (optional)">
          <Textarea value={description} maxLength={500} rows={2} className="min-h-0" onChange={(e) => setDescription(e.target.value)} />
        </Field>

        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { value: 'perms', label: `Berechtigungen (${perms.length})` },
            { value: 'users', label: `Benutzer (${userIds.length})` },
            { value: 'groups', label: `Gruppen (${groupIds.length})` },
          ]}
        />

        {tab === 'perms' && (
          <div className="space-y-3">
            {!modules.length ? (
              <EmptyState title="Keine Berechtigungen verfügbar">Es ist kein Modul aktiv, das sich über Rollen verwalten lässt.</EmptyState>
            ) : (
              <div className="max-h-[min(50vh,420px)] overflow-auto rounded-xl border border-border">
                {modules.map((m) => (
                  <div key={m.id} className="border-b border-border/60 px-3 py-2.5 last:border-b-0">
                    <div className="mb-1 text-sm font-medium">{m.name}</div>
                    <div className="space-y-1">
                      {m.items.map((p) => (
                        <Checkbox
                          key={p.id}
                          checked={perms.includes(p.id)}
                          onChange={(v) => setPerms((l) => toggle(l, p.id, v))}
                          className="flex w-full gap-3 rounded-lg px-1 py-1 hover:bg-hover"
                          label={
                            <span className="min-w-0 flex-1">
                              <span className="flex flex-wrap items-center gap-1.5 text-sm">
                                {p.label}
                                {p.instanceWide && (
                                  <span title="Wirkt für die ganze Instanz, also über alle Mandanten hinweg">
                                    <Badge tone="warning">instanzweit</Badge>
                                  </span>
                                )}
                              </span>
                              {p.description && <span className="block text-xs text-muted">{p.description}</span>}
                            </span>
                          }
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {hasConfig && (
              <HelpBox tone="warning">
                „Anbindung einrichten“ erlaubt, Adressen und Zugangsdaten zu ändern – auch auf Server im internen Netz. Nur an Personen vergeben, denen du den
                jeweiligen Dienst ohnehin anvertraust.
              </HelpBox>
            )}
          </div>
        )}

        {tab === 'users' && (
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
              <Input className="pl-8" placeholder="Name oder E-Mail" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="max-h-[min(45vh,320px)] overflow-auto rounded-xl border border-border">
              {userList.map((u) => {
                const on = userIds.includes(u.id);
                return (
                  <Checkbox
                    key={u.id}
                    checked={on}
                    onChange={(v) => setUserIds((l) => toggle(l, u.id, v))}
                    className={rowClass(on)}
                    label={
                      <>
                        <Avatar name={u.name} email={u.email} src={u.avatarUrl} size={28} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{u.name}</span>
                          <span className="block truncate text-xs text-muted">{u.email}</span>
                        </span>
                        {u.isAdmin && <Badge tone="primary">Super-Admin</Badge>}
                        {u.disabled && <Badge tone="danger">Gesperrt</Badge>}
                      </>
                    }
                  />
                );
              })}
            </div>
            <p className="text-xs text-muted">Gäste können keine Rollen erhalten. Super-Admins dürfen ohnehin alles.</p>
          </div>
        )}

        {tab === 'groups' && (
          <div className="space-y-2">
            {!groups.length ? (
              <EmptyState title="Noch keine Gruppen">Gruppen legst du unter „Gäste &amp; Gruppen“ an.</EmptyState>
            ) : (
              <div className="max-h-[min(45vh,320px)] overflow-auto rounded-xl border border-border">
                {groups.map((g) => {
                  const on = groupIds.includes(g.id);
                  return (
                    <Checkbox
                      key={g.id}
                      checked={on}
                      onChange={(v) => setGroupIds((l) => toggle(l, g.id, v))}
                      className={rowClass(on)}
                      label={
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{g.name}</span>
                          <span className="block truncate text-xs text-muted">{g.memberIds.length} Mitglieder</span>
                        </span>
                      }
                    />
                  );
                })}
              </div>
            )}
            <p className="text-xs text-muted">Alle Mitglieder der Gruppe erhalten die Berechtigungen – Gäste in der Gruppe ausgenommen.</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
