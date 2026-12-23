/**
 * Admin: Mandanten (nur Super-Admins). Mehrere voneinander abgeschottete Firmen bzw. Teams in einer Instanz:
 * Benutzer sehen und erreichen nur Personen ihres Mandanten. Neue Benutzer landen über die E-Mail-Domain
 * automatisch im passenden Mandanten. Mit nur dem Standardmandanten verhält sich Tellr wie bisher.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Building2, MoreHorizontal, Pencil, Plus, Search, Trash2, UserRoundCog } from 'lucide-react';
import type { AdminUser, Tenant } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Avatar, Badge, Button, Card, Checkbox, Dropdown, EmptyState, Field, Input, Modal, PageHeader, Skeleton, Textarea, useConfirm } from '@/components/ui';
import { cn } from '@/lib/utils';
import { userScopeKey } from '@/features/admin/UsersSection';

const tenantsKey = ['admin', 'tenants'] as const;
const usersKey = ['admin', 'users'] as const;

export function TenantsSection() {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const { data: tenants, isLoading } = useQuery({ queryKey: tenantsKey, queryFn: () => api<Tenant[]>('/admin/tenants') });
  const { data: users } = useQuery({ queryKey: usersKey, queryFn: () => api<AdminUser[]>('/admin/users') });
  const [editing, setEditing] = useState<Tenant | 'new' | null>(null);
  const [assigning, setAssigning] = useState<Tenant | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: tenantsKey });
    void qc.invalidateQueries({ queryKey: usersKey });
    void qc.invalidateQueries({ queryKey: userScopeKey });
    void qc.invalidateQueries({ queryKey: ['admin', 'groups'] });
  };

  const remove = useMutation({
    mutationFn: (id: string) => api(`/admin/tenants/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Mandant gelöscht');
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        icon={<Building2 />}
        title="Mandanten"
        description="Mehrere Firmen oder Teams in einer Instanz: Benutzer sehen und erreichen im Chat, bei Anrufen, Gruppen, Team-Postfächern und in der Zeiterfassung nur Personen und Daten ihres Mandanten. Richtlinien gelten weiterhin für alle."
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            Mandant anlegen
          </Button>
        }
      />

      <Card bodyClassName="p-0">
        {isLoading ? (
          <div className="p-5">
            <Skeleton className="h-24 w-full" />
          </div>
        ) : !tenants?.length ? (
          <div className="p-5">
            <EmptyState icon={<Building2 />} title="Keine Mandanten" />
          </div>
        ) : (
          <div className="divide-y divide-border">
            {tenants.map((t) => (
              <div key={t.id} className="flex items-center gap-3 px-5 py-3">
                <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(t)}>
                  <div className="flex items-center gap-2 truncate text-sm font-medium">
                    {t.name}
                    {t.id === 'default' && <Badge>Standard</Badge>}
                  </div>
                  <div className="truncate text-xs text-muted">
                    {t.userCount} {t.userCount === 1 ? 'Benutzer' : 'Benutzer'}
                    {t.domains.length ? ` · ${t.domains.map((d) => `@${d}`).join(', ')}` : ' · keine Domains'}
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
                    { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(t) },
                    { label: 'Benutzer zuordnen …', icon: <UserRoundCog />, onClick: () => setAssigning(t) },
                    { divider: true, label: '' },
                    {
                      label: 'Löschen',
                      icon: <Trash2 />,
                      danger: true,
                      disabled: t.id === 'default' || t.userCount > 0,
                      onClick: async () => {
                        if (await confirm(<>Mandant <b>{t.name}</b> löschen?</>, { danger: true })) remove.mutate(t.id);
                      },
                    },
                  ]}
                />
              </div>
            ))}
          </div>
        )}
      </Card>
      <p className="text-xs text-muted">
        Neue Benutzer mit bestätigter Adresse (Anlage durch Super-Admins, SSO-Erstanmeldung mit vom Anbieter bestätigter E-Mail) landen im Mandanten ihrer
        E-Mail-Domain, sonst im Mandanten der anlegenden Person bzw. im Standardmandanten. Selbst registrierte Konten kommen immer in den Standardmandanten
        (zuordnen über „Benutzer zuordnen“), Gäste in den Mandanten der einladenden Person. Löschen lassen sich nur leere Mandanten.
      </p>

      {editing && <TenantDialog tenant={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      {assigning && <AssignDialog tenant={assigning} tenants={tenants ?? []} users={users ?? []} onClose={() => setAssigning(null)} onSaved={refresh} />}
      {dialog}
    </div>
  );
}

function TenantDialog({ tenant, onClose, onSaved }: { tenant: Tenant | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(tenant?.name ?? '');
  const [domains, setDomains] = useState((tenant?.domains ?? []).join('\n'));
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim(),
        domains: domains
          .split(/[\s,;]+/)
          .map((d) => d.trim().replace(/^@+/, ''))
          .filter(Boolean),
      };
      return tenant ? api(`/admin/tenants/${tenant.id}`, { method: 'PATCH', body }) : api('/admin/tenants', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success('Gespeichert');
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={tenant ? 'Mandant bearbeiten' : 'Neuer Mandant'}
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
          <Input value={name} maxLength={100} placeholder="z. B. Muster GmbH" onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label="E-Mail-Domains (optional)" hint="Eine je Zeile, z. B. muster.de – neue Benutzer mit bestätigter Adresse dieser Domain (auch Subdomains) landen automatisch hier; Mandanten-Admins legen nur Adressen dieser Domains an">
          <Textarea value={domains} rows={3} className="min-h-0 font-mono text-sm" placeholder="muster.de" onChange={(e) => setDomains(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Benutzer diesem Mandanten zuordnen (aus anderen Mandanten verschieben) */
function AssignDialog({ tenant, tenants, users, onClose, onSaved }: { tenant: Tenant; tenants: Tenant[]; users: AdminUser[]; onClose: () => void; onSaved: () => void }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [keepGrants, setKeepGrants] = useState(false);
  const tenantName = useMemo(() => new Map(tenants.map((t) => [t.id, t.name])), [tenants]);
  const list = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    return users
      .filter((u) => u.tenantId !== tenant.id)
      .filter((u) => !term || `${u.name} ${u.email}`.toLocaleLowerCase('de').includes(term))
      .sort((a, b) => a.name.localeCompare(b.name, 'de'));
  }, [users, q, tenant.id]);
  const save = useMutation({
    mutationFn: () => api<{ moved: number }>(`/admin/tenants/${tenant.id}/users`, { method: 'POST', body: { userIds: picked, keepGrants } }),
    onSuccess: (r) => {
      toast.success(`${r.moved} Benutzer nach „${tenant.name}“ verschoben`);
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Benutzer „${tenant.name}“ zuordnen`}
      description="Verschobene Personen sehen danach nur noch Benutzer dieses Mandanten. Gruppen des bisherigen Mandanten werden gelöst; bestehende Unterhaltungen bleiben lesbar, Direktnachrichten über Mandantengrenzen nehmen aber nichts Neues mehr an."
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={save.isPending} disabled={!picked.length} onClick={() => save.mutate()}>
            {picked.length ? `${picked.length} verschieben` : 'Verschieben'}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        <Checkbox
          checked={keepGrants}
          onChange={setKeepGrants}
          label={
            <span>
              Direkte Zuweisungen behalten
              <span className="block text-xs text-muted">Sonst werden persönlich zugewiesene Dienste, Nebenstellen und fremde Postfächer entzogen. Direkt zugewiesene Rollen bleiben in jedem Fall.</span>
            </span>
          }
        />
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input className="pl-8" placeholder="Name oder E-Mail" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="max-h-[min(50vh,360px)] overflow-auto rounded-xl border border-border">
          {!list.length ? (
            <p className="p-4 text-sm text-muted">Keine weiteren Benutzer.</p>
          ) : (
            list.map((u) => {
              const on = picked.includes(u.id);
              return (
                <Checkbox
                  key={u.id}
                  checked={on}
                  onChange={(v) => setPicked((l) => (v ? [...l, u.id] : l.filter((x) => x !== u.id)))}
                  className={cn('flex w-full gap-3 border-b border-border/60 px-3 py-2 last:border-b-0 hover:bg-hover', on && 'bg-primary-soft hover:bg-primary-soft')}
                  label={
                    <>
                      <Avatar name={u.name} email={u.email} src={u.avatarUrl} size={28} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{u.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {u.email} · {tenantName.get(u.tenantId ?? '') ?? u.tenantId}
                        </span>
                      </span>
                      {u.isAdmin && <Badge tone="primary">Super-Admin</Badge>}
                      {u.isGuest && <Badge tone="warning">Gast</Badge>}
                    </>
                  }
                />
              );
            })
          )}
        </div>
      </div>
    </Modal>
  );
}
