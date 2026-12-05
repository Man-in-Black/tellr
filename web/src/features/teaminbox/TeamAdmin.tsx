/**
 * Admin-Bereich „Team-Postfächer“ (Super-Admins und Rolle teaminbox.manage): Adresse, Name,
 * Mitglieder (Gruppen und einzelne Benutzer) und Status nach einer Antwort.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';
import type { Tenant, TeamAutoOnReply, TeamInboxAdmin, TeamInboxInput } from '@tellr/shared';
import { Badge, Button, Card, Checkbox, EmptyState, Field, IconButton, Input, Modal, PageHeader, Select, Spinner, useConfirm } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAppInfo, useFeature } from '@/lib/queries';
import { createBox, deleteBox, fetchAdminBoxes, fetchAdminDirectory, teamKeys, updateBox } from './api';

const AUTO_LABELS: Record<TeamAutoOnReply, string> = {
  none: 'Nicht ändern',
  waiting: 'Auf „Wartet“ setzen',
  done: 'Auf „Erledigt“ setzen',
};

/** Mandanten zur Auswahl – nur für Super-Admins bei mehreren Mandanten (delegierte Verwalter: immer der eigene) */
function useTenantChoices(): Tenant[] {
  const superAdmin = !!useAppInfo().data?.user?.isAdmin;
  const tenantsOn = useFeature('tenants');
  const { data } = useQuery({ queryKey: ['admin', 'tenants'], queryFn: () => api<Tenant[]>('/admin/tenants'), enabled: superAdmin && tenantsOn });
  return superAdmin && tenantsOn && (data?.length ?? 0) > 1 ? data! : [];
}

/** Verzeichnis (Benutzer, Gruppen) eines Mandanten */
function useDirectory(tenantId: string | undefined) {
  return useQuery({ queryKey: [...teamKeys.adminDirectory, tenantId ?? ''], queryFn: () => fetchAdminDirectory(tenantId) });
}

export function TeamAdmin() {
  const qc = useQueryClient();
  const { data: boxes, isLoading } = useQuery({ queryKey: teamKeys.adminBoxes, queryFn: fetchAdminBoxes });
  const tenants = useTenantChoices();
  const [edit, setEdit] = useState<TeamInboxAdmin | 'new' | null>(null);
  const { confirm, dialog } = useConfirm();

  const remove = useMutation({
    mutationFn: (b: TeamInboxAdmin) => deleteBox(b.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: teamKeys.all });
      toast.success('Team-Postfach gelöscht');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });


  return (
    <div className="space-y-5">
      <PageHeader
        icon={<Users />}
        title="Team-Postfächer"
        description="Gemeinsame Postfächer, in denen das Team Mails zuweist, mit Status versieht und intern kommentiert. Den Teamzustand sehen nur Mitglieder, die das Postfach selbst eingebunden haben (eigenes Konto mit dieser Adresse oder freigegebenes Postfach beim Microsoft-Konto)."
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEdit('new')}>
            Team-Postfach
          </Button>
        }
      />
      {isLoading ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : !boxes?.length ? (
        <Card>
          <EmptyState icon={<Users />} title="Noch kein Team-Postfach">
            Lege ein Team-Postfach mit der Adresse des gemeinsamen Postfachs an (z. B. info@firma.de) und wähle die Mitglieder.
          </EmptyState>
        </Card>
      ) : (
        <div className="space-y-3">
          {boxes.map((b) => (
            <Card
              key={b.id}
              icon={<Users />}
              title={b.name}
              description={tenants.length ? `${b.address} · ${tenants.find((t) => t.id === b.tenantId)?.name ?? b.tenantId}` : b.address}
              actions={
                <>
                  <IconButton label="Bearbeiten" size="icon-sm" onClick={() => setEdit(b)}>
                    <Pencil className="h-4 w-4" />
                  </IconButton>
                  <IconButton
                    label="Löschen"
                    size="icon-sm"
                    onClick={async () => {
                      if (await confirm(`Team-Postfach „${b.name}“ löschen? Zuweisungen, Status und Kommentare gehen verloren.`, { danger: true })) remove.mutate(b);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                </>
              }
            >
              <BoxMembers box={b} tenantId={tenants.length ? b.tenantId : undefined} />
              <div className="mt-2 text-xs text-muted">Nach einer Antwort: {AUTO_LABELS[b.autoOnReply]}</div>
            </Card>
          ))}
        </div>
      )}
      {edit && <BoxDialog box={edit === 'new' ? null : edit} tenants={tenants} onClose={() => setEdit(null)} />}
      {dialog}
    </div>
  );
}

/** Mitglieder eines Postfachs (Namen aus dem Verzeichnis seines Mandanten) */
function BoxMembers({ box: b, tenantId }: { box: TeamInboxAdmin; tenantId?: string }) {
  const { data: dir } = useDirectory(tenantId);
  const userName = (id: string) => dir?.users.find((u) => u.id === id)?.name ?? 'Unbekannt';
  const groupName = (id: string) => dir?.groups.find((g) => g.id === id)?.name ?? 'Unbekannte Gruppe';
  return (
    <div className="flex flex-wrap gap-1.5">
      {b.groupIds.map((g) => (
        <Badge key={g} tone="primary">
          Gruppe: {groupName(g)}
        </Badge>
      ))}
      {b.userIds.map((u) => (
        <Badge key={u}>{userName(u)}</Badge>
      ))}
      {!b.groupIds.length && !b.userIds.length && <span className="text-xs text-muted">Keine Mitglieder</span>}
    </div>
  );
}

function BoxDialog({ box, tenants, onClose }: { box: TeamInboxAdmin | null; tenants: Tenant[]; onClose: () => void }) {
  const qc = useQueryClient();
  const ownTenant = useAppInfo().data?.user?.tenantId;
  /** Mandant des Postfachs (Auswahl nur für Super-Admins bei mehreren Mandanten) */
  const [tenantId, setTenantId] = useState(box?.tenantId ?? ownTenant ?? 'default');
  const { data: dir } = useDirectory(tenants.length ? tenantId : undefined);
  const [name, setName] = useState(box?.name ?? '');
  const [address, setAddress] = useState(box?.address ?? '');
  const [imapHost, setImapHost] = useState(box?.imapHost ?? '');
  const [autoOnReply, setAutoOnReply] = useState<TeamAutoOnReply>(box?.autoOnReply ?? 'none');
  const [userIds, setUserIds] = useState<Set<string>>(new Set(box?.userIds ?? []));
  const [groupIds, setGroupIds] = useState<Set<string>>(new Set(box?.groupIds ?? []));
  const [q, setQ] = useState('');

  const users = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (dir?.users ?? []).filter((u) => !s || u.name.toLowerCase().includes(s) || u.email.toLowerCase().includes(s));
  }, [dir, q]);

  const save = useMutation({
    mutationFn: () => {
      const input: TeamInboxInput = {
        name: name.trim(),
        address: address.trim().toLowerCase(),
        imapHost: imapHost.trim().toLowerCase() || null,
        autoOnReply,
        userIds: [...userIds],
        groupIds: [...groupIds],
        ...(tenants.length ? { tenantId } : {}),
      };
      return box ? updateBox(box.id, input) : createBox(input);
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: teamKeys.all });
      toast.success(box ? 'Team-Postfach gespeichert' : 'Team-Postfach angelegt');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={box ? 'Team-Postfach bearbeiten' : 'Neues Team-Postfach'}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim() || !address.includes('@')} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={name} maxLength={100} placeholder="z. B. Support" onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Adresse des Postfachs" hint="Wie im Konto bzw. als freigegebenes Postfach eingebunden">
            <Input value={address} maxLength={254} type="email" placeholder="support@firma.de" onChange={(e) => setAddress(e.target.value)} />
          </Field>
        </div>
        <Field
          label="IMAP-Server (optional)"
          hint="Nur für Mitglieder, die das Postfach als IMAP-Konto einbinden: Sie zählen nur, wenn ihr Konto sich mit der Postfach-Adresse genau an diesem Server anmeldet. Microsoft-, Google- und mailcow-Konten (eingerichtete Instanz) brauchen das nicht."
        >
          <Input value={imapHost} maxLength={253} placeholder="imap.firma.de" onChange={(e) => setImapHost(e.target.value)} />
        </Field>
        {tenants.length > 0 && (
          <Field label="Mandant" hint="Mitglieder nur aus diesem Mandanten">
            <Select
              value={tenantId}
              onChange={(e) => {
                setTenantId(e.target.value);
                setUserIds(new Set());
                setGroupIds(new Set());
              }}
            >
              {tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field label="Status nach einer Antwort aus dem Team-Postfach">
          <Select value={autoOnReply} onChange={(e) => setAutoOnReply(e.target.value as TeamAutoOnReply)}>
            {(Object.keys(AUTO_LABELS) as TeamAutoOnReply[]).map((k) => (
              <option key={k} value={k}>
                {AUTO_LABELS[k]}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <div className="mb-1.5 text-sm font-medium">Gruppen</div>
          {dir?.groups.length ? (
            <div className="grid gap-1.5 sm:grid-cols-2">
              {dir.groups.map((g) => (
                <Checkbox
                  key={g.id}
                  checked={groupIds.has(g.id)}
                  onChange={(v) => setGroupIds(toggle(groupIds, g.id, v))}
                  label={`${g.name} (${g.memberCount})`}
                />
              ))}
            </div>
          ) : (
            <div className="text-xs text-muted">Keine Gruppen angelegt (Admin → Gruppen).</div>
          )}
        </div>
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-3">
            <span className="text-sm font-medium">Einzelne Benutzer</span>
            <Input className="h-8 max-w-56 text-xs" placeholder="Suchen …" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-border p-2">
            {users.map((u) => (
              <Checkbox
                key={u.id}
                checked={userIds.has(u.id)}
                onChange={(v) => setUserIds(toggle(userIds, u.id, v))}
                label={
                  <span>
                    {u.name} <span className="text-xs text-muted">{u.email}</span>
                  </span>
                }
              />
            ))}
            {!users.length && <div className="text-xs text-muted">Keine Treffer</div>}
          </div>
        </div>
      </div>
    </Modal>
  );
}
