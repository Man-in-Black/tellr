/**
 * Administration eines Dienstes mit mehreren Instanzen: Modul ein-/ausschalten, Instanzen anlegen, testen und
 * allen Benutzern, einzelnen Benutzern oder Gruppen zuweisen.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, MoreHorizontal, Pencil, PlugZap, Plus, Search, Server, Trash2, Users } from 'lucide-react';
import type { ServiceAdminConfig, ServiceInstanceAdmin, ServiceInstanceInput, ServicePrincipals, ServiceTestResult } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Badge, Button, Card, Checkbox, Dropdown, EmptyState, Field, Input, Modal, PageHeader, Skeleton, Switch, Tabs, useConfirm } from '@/components/ui';
import { cn } from '@/lib/utils';
import { SERVICE_PATH, serviceKeys, useServiceAdminConfig, useServicePrincipals } from './api';
import type { ServiceTexts } from './components';

function TestResult({ result }: { result: { ok: boolean; message: string } }) {
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm',
        result.ok ? 'border-success/30 bg-success/5' : 'border-danger/30 bg-danger/5 text-danger',
      )}
    >
      {result.ok && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
      <span>{result.message}</span>
    </div>
  );
}

/** Kurzbeschreibung der Zuweisung */
function assignmentLabel(i: ServiceInstanceAdmin): string {
  const parts: string[] = [];
  if (i.allUsers) parts.push('Alle Benutzer');
  if (i.userIds.length) parts.push(`${i.userIds.length} Benutzer`);
  if (i.groupIds.length) parts.push(`${i.groupIds.length} ${i.groupIds.length === 1 ? 'Gruppe' : 'Gruppen'}`);
  return parts.join(' · ') || 'Niemandem zugewiesen';
}

function InstanceDialog({
  texts,
  instance,
  principals,
  urlHint,
  onClose,
}: {
  texts: ServiceTexts;
  instance: ServiceInstanceAdmin | null;
  principals: ServicePrincipals | undefined;
  urlHint?: string;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState(instance?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(instance?.baseUrl ?? '');
  const [enabled, setEnabled] = useState(instance?.enabled ?? true);
  const [allUsers, setAllUsers] = useState(instance?.allUsers ?? false);
  const [userIds, setUserIds] = useState<string[]>(instance?.userIds ?? []);
  const [groupIds, setGroupIds] = useState<string[]>(instance?.groupIds ?? []);
  const [tab, setTab] = useState<'users' | 'groups'>('users');
  const [q, setQ] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));
  const base = `${SERVICE_PATH[texts.service]}/admin`;

  const save = useMutation({
    mutationFn: () => {
      const body: ServiceInstanceInput = { name: name.trim(), baseUrl: baseUrl.trim(), enabled, allUsers, userIds, groupIds };
      return instance
        ? api<ServiceInstanceAdmin>(`${base}/instances/${encodeURIComponent(instance.id)}`, { method: 'PUT', body })
        : api<ServiceInstanceAdmin>(`${base}/instances`, { method: 'POST', body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: serviceKeys.adminConfig(texts.service) });
      void qc.invalidateQueries({ queryKey: serviceKeys.config(texts.service) });
      toast.success('Gespeichert');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const test = useMutation({
    mutationFn: () => api<ServiceTestResult>(`${base}/test`, { method: 'POST', body: { baseUrl: baseUrl.trim(), ...(instance ? { instanceId: instance.id } : {}) } }),
    onSuccess: setTestResult,
    onError: (err) => setTestResult({ ok: false, message: errorMessage(err) }),
  });

  const users = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    return [...(principals?.users ?? [])]
      .filter((u) => !term || `${u.name} ${u.email}`.toLocaleLowerCase('de').includes(term))
      .sort((a, b) => Number(userIds.includes(b.id)) - Number(userIds.includes(a.id)) || a.name.localeCompare(b.name, 'de'));
    // Sortierung nur beim Öffnen/Suchen neu – sonst springen Einträge beim Anhaken
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [principals, q]);

  const rowClass = (on: boolean) => cn('flex w-full gap-3 border-b border-border/60 px-3 py-2 last:border-b-0 hover:bg-hover', on && 'bg-primary-soft hover:bg-primary-soft');
  const urlChanged = !!instance && baseUrl.trim() !== instance.baseUrl && instance.credentialCount > 0;

  return (
    <Modal
      open
      onClose={onClose}
      title={instance ? `${texts.label}-Instanz bearbeiten` : `Neue ${texts.label}-Instanz`}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={save.isPending} disabled={!name.trim() || !baseUrl.trim()} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" hint="So sehen ihn die Benutzer, z. B. „Buchhaltung“">
            <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="Adresse" hint={urlHint}>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={texts.urlPlaceholder} />
          </Field>
        </div>
        {urlChanged && (
          <p className="rounded-xl border border-warning/30 bg-warning/5 px-3 py-2 text-sm">
            Nach einer Adressänderung müssen {instance!.credentialCount === 1 ? 'der Benutzer' : `alle ${instance!.credentialCount} Benutzer`} ihren {texts.secretLabel} neu
            eingeben – gespeicherte Zugangsdaten gehen nie an eine andere Adresse.
          </p>
        )}
        {testResult && <TestResult result={testResult} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button size="sm" icon={<PlugZap className="h-3.5 w-3.5" />} loading={test.isPending} disabled={!baseUrl.trim()} onClick={() => test.mutate()}>
            Verbindung testen
          </Button>
          <Switch checked={enabled} onChange={setEnabled} label="Aktiv" />
        </div>

        <div className="space-y-3 rounded-xl border border-border p-3">
          <div className="text-sm font-medium">Zuweisung</div>
          <div>
            <Switch checked={allUsers} onChange={setAllUsers} label="Für alle Benutzer (außer Gästen)" />
          </div>
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { value: 'users', label: `Benutzer (${userIds.length})` },
              { value: 'groups', label: `Gruppen (${groupIds.length})` },
            ]}
          />
          {!principals ? (
            <Skeleton className="h-32 w-full rounded-xl" />
          ) : tab === 'users' ? (
            <div className="space-y-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
                <Input className="pl-8" placeholder="Name oder E-Mail" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <div className="max-h-[min(40vh,280px)] overflow-auto rounded-xl border border-border">
                {users.map((u) => {
                  const on = userIds.includes(u.id);
                  return (
                    <Checkbox
                      key={u.id}
                      checked={on}
                      onChange={(v) => setUserIds((l) => toggle(l, u.id, v))}
                      className={rowClass(on)}
                      label={
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{u.name}</span>
                          <span className="block truncate text-xs text-muted">{u.email}</span>
                        </span>
                      }
                    />
                  );
                })}
              </div>
            </div>
          ) : !principals.groups.length ? (
            <EmptyState title="Noch keine Gruppen">Gruppen legst du unter „Gäste &amp; Gruppen“ an.</EmptyState>
          ) : (
            <div className="max-h-[min(40vh,280px)] overflow-auto rounded-xl border border-border">
              {principals.groups.map((g) => {
                const on = groupIds.includes(g.id);
                return (
                  <Checkbox
                    key={g.id}
                    checked={on}
                    onChange={(v) => setGroupIds((l) => toggle(l, g.id, v))}
                    className={rowClass(on)}
                    label={<span className="min-w-0 flex-1 truncate text-sm font-medium">{g.name}</span>}
                  />
                );
              })}
            </div>
          )}
          <p className="text-xs text-muted">
            Zugewiesene Benutzer sehen die Instanz und hinterlegen dort ihren eigenen {texts.secretLabel} – es gelten ihre Rechte in {texts.label}.
          </p>
        </div>
      </div>
    </Modal>
  );
}

/** Admin-Seite eines Dienstes */
export function ServiceInstancesAdmin({
  texts,
  title,
  description,
  enableLabel,
  urlHint,
}: {
  texts: ServiceTexts;
  title: string;
  description: ReactNode;
  enableLabel: string;
  urlHint?: string;
}) {
  const { data, isLoading } = useServiceAdminConfig(texts.service);
  const principals = useServicePrincipals(texts.service);
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<ServiceInstanceAdmin | 'new' | null>(null);
  const base = `${SERVICE_PATH[texts.service]}/admin`;

  const toggleModule = useMutation({
    mutationFn: (enabled: boolean) => api<ServiceAdminConfig>(`${base}/config`, { method: 'PUT', body: { enabled } }),
    onSuccess: (cfg) => {
      qc.setQueryData(serviceKeys.adminConfig(texts.service), cfg);
      void qc.invalidateQueries({ queryKey: serviceKeys.config(texts.service) });
      void qc.invalidateQueries({ queryKey: qk.app }); // Feature-Flag aktualisieren
      toast.success(cfg.enabled ? `${texts.label} eingeschaltet` : `${texts.label} ausgeschaltet`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const remove = async (i: ServiceInstanceAdmin) => {
    const extra = i.credentialCount ? ` ${i.credentialCount} gespeicherte Zugänge werden gelöscht.` : '';
    if (!(await confirm(`Instanz „${i.name}“ löschen?${extra}`, { danger: true }))) return;
    try {
      await api(`${base}/instances/${encodeURIComponent(i.id)}`, { method: 'DELETE' });
      void qc.invalidateQueries({ queryKey: serviceKeys.adminConfig(texts.service) });
      void qc.invalidateQueries({ queryKey: serviceKeys.config(texts.service) });
      toast.success('Instanz gelöscht');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={texts.icon}
        title={title}
        description={description}
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            Instanz hinzufügen
          </Button>
        }
      />
      {isLoading || !data ? (
        <Skeleton className="h-40 w-full rounded-2xl" />
      ) : (
        <>
          <Card>
            <Switch checked={data.enabled} disabled={toggleModule.isPending} onChange={(v) => toggleModule.mutate(v)} label={enableLabel} />
          </Card>
          {!data.instances.length ? (
            <Card>
              <EmptyState icon={<Server />} title="Noch keine Instanz">
                Lege eine Instanz an und weise sie allen Benutzern, einzelnen Benutzern oder Gruppen zu. Benutzer können zusätzlich eigene Instanzen verbinden.
              </EmptyState>
            </Card>
          ) : (
            <div className="space-y-3">
              {data.instances.map((i) => (
                <Card
                  key={i.id}
                  title={i.name}
                  icon={<Server />}
                  description={i.baseUrl}
                  actions={
                    <div className="flex items-center gap-2">
                      {!i.enabled && <Badge tone="neutral">Inaktiv</Badge>}
                      <Dropdown
                        align="right"
                        trigger={
                          <button type="button" className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg" aria-label="Aktionen">
                            <MoreHorizontal className="h-4 w-4" />
                          </button>
                        }
                        items={[
                          { label: 'Bearbeiten', icon: <Pencil className="h-4 w-4" />, onClick: () => setEditing(i) },
                          { label: 'Löschen', icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: () => void remove(i) },
                        ]}
                      />
                    </div>
                  }
                >
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="h-4 w-4" /> {assignmentLabel(i)}
                    </span>
                    <span>{i.credentialCount} Benutzer verbunden</span>
                    <button type="button" className="text-primary hover:underline" onClick={() => setEditing(i)}>
                      Bearbeiten
                    </button>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </>
      )}
      {editing && (
        <InstanceDialog
          texts={texts}
          instance={editing === 'new' ? null : editing}
          principals={principals.data}
          urlHint={urlHint}
          onClose={() => setEditing(null)}
        />
      )}
      {dialog}
    </div>
  );
}
