/**
 * 3CX: Benutzer-Einstellungen (Nebenstellen je Anlage, bevorzugtes Gerät, Benachrichtigung, Probeanruf) und
 * Admin-Seite (Telefonanlagen mit Zuweisung an Benutzer/Gruppen, Nebenstellen der Benutzer je Anlage).
 */
import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, CheckCircle2, MoreHorizontal, Pencil, PhoneCall, PhoneIncoming, PhoneOutgoing, PlugZap, Plus, Server, Smartphone, Sparkles, Trash2, Users } from 'lucide-react';
import type {
  ThreeCxAdminConfig,
  ThreeCxAssignment,
  ThreeCxAutoAssignResult,
  ThreeCxInstanceAdmin,
  ThreeCxInstanceInput,
  ThreeCxLine,
  ThreeCxTestResult,
} from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { qk, useAppInfo, useFeature } from '@/lib/queries';
import { can } from '@/lib/permissions';
import { Badge, Button, Card, Dropdown, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton, Switch, Table, Td, Th, useConfirm } from '@/components/ui';
import { AssignmentEditor, assignmentLabel, type Assignment } from '@/features/service-instances/assignment';
import { callViaThreeCx, threecxApi, tk, useThreeCxAdminConfig, useThreeCxAssignments, useThreeCxLine, useThreeCxPrincipals } from './api';

const SETUP_HINT = (
  <>
    In 3CX unter <b>Integrationen → API</b> eine Anwendung anlegen, „3CX Call Control API Access“ aktivieren und die Nebenstellen der Benutzer als
    zu überwachende Nebenstellen eintragen. Für die automatische Zuordnung zusätzlich „3CX Configuration API Access“ (Rolle mit Leserechten).
    Voraussetzung ist eine 8SC+-Lizenz der Edition Enterprise bzw. AI.
  </>
);

/* ───────────────────────────── Benutzer ───────────────────────────── */

function LineCard({ line, multi }: { line: ThreeCxLine; multi: boolean }) {
  const qc = useQueryClient();
  const { refetch, isFetching } = useThreeCxLine();
  const id = line.instanceId;

  const setDevice = useMutation({
    mutationFn: (deviceId: string | null) => threecxApi('/threecx/me/device', { method: 'PUT', body: { deviceId } }, id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tk.me });
      toast.success('Gespeichert');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const setNotify = useMutation({
    mutationFn: (notifyCalls: boolean) => threecxApi('/threecx/me/notify', { method: 'PUT', body: { notifyCalls } }, id),
    onSuccess: () => qc.invalidateQueries({ queryKey: tk.me }),
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <Card
      title={multi ? `${line.instanceName} · Nebenstelle ${line.extension}` : `Nebenstelle ${line.extension}`}
      icon={<Smartphone />}
      description="Von welchem Gerät aus Tellr anrufen soll. „Automatisch“ nimmt das einzige angemeldete Gerät oder überlässt 3CX die Wahl."
      actions={
        <Button size="sm" variant="ghost" loading={isFetching} onClick={() => void refetch()}>
          Aktualisieren
        </Button>
      }
    >
      <div className="space-y-4">
        {line.devicesError ? (
          <p className="text-sm text-danger">{line.devicesError}</p>
        ) : (
          <Field
            label="Bevorzugtes Gerät"
            hint={line.devices.length ? `${line.devices.length} Gerät${line.devices.length === 1 ? '' : 'e'} angemeldet` : 'Gerade ist kein Gerät angemeldet – 3CX-App oder Telefon starten.'}
          >
            <Select value={line.deviceId ?? ''} disabled={setDevice.isPending} onChange={(e) => setDevice.mutate(e.target.value || null)}>
              <option value="">Automatisch</option>
              {line.devices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.userAgent}
                </option>
              ))}
              {line.deviceId && !line.devices.some((d) => d.deviceId === line.deviceId) && <option value={line.deviceId}>Gespeichertes Gerät (gerade nicht angemeldet)</option>}
            </Select>
          </Field>
        )}
        <Switch
          checked={setNotify.isPending ? !!setNotify.variables : line.notifyCalls}
          disabled={setNotify.isPending}
          onChange={(v) => setNotify.mutate(v)}
          label="Bei eingehenden und verpassten Anrufen benachrichtigen"
        />
      </div>
    </Card>
  );
}

export function ThreeCxSettingsSection() {
  const feature = useFeature('threecx');
  const { me, lines, line, isLoading } = useThreeCxLine();
  const [testNumber, setTestNumber] = useState('');
  const [testLine, setTestLine] = useState('');
  const multi = lines.length > 1;

  return (
    <div className="space-y-6">
      <PageHeader icon={<PhoneCall />} title="Telefonie" description="Anrufe aus Tellr über deine 3CX-Nebenstelle starten – ein Klick auf eine Telefonnummer genügt." />
      {!feature ? (
        <Card>
          <p className="text-sm text-muted">Die 3CX-Anbindung ist nicht eingerichtet. Telefonnummern öffnen weiterhin das Standardprogramm für tel:-Links.</p>
        </Card>
      ) : isLoading || !me ? (
        <Skeleton className="h-40 w-full rounded-2xl" />
      ) : !lines.length ? (
        <Card>
          <EmptyState icon={<PhoneCall />} title="Keine Nebenstelle zugeordnet">
            Der Administrator legt fest, welche 3CX-Nebenstelle zu deinem Tellr-Benutzer gehört. Bis dahin öffnen Telefonnummern das Standardprogramm für tel:-Links.
          </EmptyState>
        </Card>
      ) : (
        <>
          <Card
            title="Eingehende Anrufe"
            icon={<PhoneIncoming />}
            description="Klingelt eine deiner Nebenstellen, meldet Tellr den Anruf mit Namen aus deinen Kontakten bzw. dem 3CX-Telefonbuch – als Hinweis, Desktop-Benachrichtigung und Web Push. Verpasste Anrufe bleiben mit „Zurückrufen“ stehen. Ton und Desktop-Benachrichtigungen richten sich nach Einstellungen → Benachrichtigungen."
          >
            {multi && (
              <p className="text-sm text-muted">
                Du hast Nebenstellen auf {lines.length} Telefonanlagen. Anrufe meldet Tellr von allen; angerufen wird über die im Bereich „Telefon“ gewählte Anlage.
              </p>
            )}
          </Card>
          {lines.map((l) => (
            <LineCard key={l.instanceId} line={l} multi={multi} />
          ))}
          <Card title="Probeanruf" icon={<PhoneOutgoing />} description="Je nach Gerät klingelt zuerst dein Telefon; nach dem Abheben wird die Nummer gewählt.">
            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (testNumber.trim()) void callViaThreeCx(testNumber.trim(), testLine || line?.instanceId);
              }}
            >
              {multi && (
                <Select className="w-auto" aria-label="Telefonanlage" value={testLine || line?.instanceId || ''} onChange={(e) => setTestLine(e.target.value)}>
                  {lines.map((l) => (
                    <option key={l.instanceId} value={l.instanceId}>
                      {l.instanceName} · {l.extension}
                    </option>
                  ))}
                </Select>
              )}
              <Input className="min-w-0 flex-1" value={testNumber} onChange={(e) => setTestNumber(e.target.value)} placeholder="+49 30 1234567 oder Nebenstelle" inputMode="tel" />
              <Button type="submit" variant="primary" icon={<PhoneOutgoing className="h-4 w-4" />} disabled={!testNumber.trim()}>
                Anrufen
              </Button>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}

/* ───────────────────────────── Admin: Anlagen ───────────────────────────── */

function TestOutput({ result }: { result: ThreeCxTestResult }) {
  return (
    <>
      <div className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${result.ok ? 'border-success/30 bg-success/5' : 'border-danger/30 bg-danger/5 text-danger'}`}>
        {result.ok && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
        <span>
          {result.message}
          {!!result.monitored?.length && <span className="text-muted"> ({result.monitored.join(', ')})</span>}
        </span>
      </div>
      {result.configApi && (
        <div className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${result.configApi.ok ? 'border-success/30 bg-success/5' : 'border-warning/30 bg-warning/5'}`}>
          {result.configApi.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />}
          <span>{result.configApi.message}</span>
        </div>
      )}
    </>
  );
}

function InstanceDialog({ instance, onClose }: { instance: ThreeCxInstanceAdmin | null; onClose: () => void }) {
  const qc = useQueryClient();
  const principals = useThreeCxPrincipals(true);
  const [name, setName] = useState(instance?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(instance?.baseUrl ?? '');
  const [clientId, setClientId] = useState(instance?.clientId ?? '');
  const [secret, setSecret] = useState('');
  const [plusPrefix, setPlusPrefix] = useState(instance?.plusPrefix ?? '');
  const [enabled, setEnabled] = useState(instance?.enabled ?? true);
  const [assignment, setAssignment] = useState<Assignment>({
    allUsers: instance?.allUsers ?? true,
    userIds: instance?.userIds ?? [],
    groupIds: instance?.groupIds ?? [],
  });
  const [testResult, setTestResult] = useState<ThreeCxTestResult | null>(null);
  const urlChanged = !!instance && baseUrl.trim() !== instance.baseUrl;
  const needsSecret = !instance || !instance.secretConfigured || urlChanged;
  const complete = !!baseUrl.trim() && !!clientId.trim() && (!needsSecret || !!secret);

  const save = useMutation({
    mutationFn: () => {
      const body: ThreeCxInstanceInput = { name: name.trim(), baseUrl: baseUrl.trim(), clientId: clientId.trim(), plusPrefix, enabled, ...assignment, ...(secret ? { secret } : {}) };
      return instance
        ? api<ThreeCxInstanceAdmin>(`/threecx/admin/instances/${encodeURIComponent(instance.id)}`, { method: 'PUT', body })
        : api<ThreeCxInstanceAdmin>('/threecx/admin/instances', { method: 'POST', body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tk.all });
      void qc.invalidateQueries({ queryKey: qk.app }); // Feature-Flag aktualisieren
      toast.success('Gespeichert');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const test = useMutation({
    mutationFn: () =>
      api<ThreeCxTestResult>('/threecx/admin/test', {
        method: 'POST',
        body: { baseUrl: baseUrl.trim(), clientId: clientId.trim(), ...(secret ? { secret } : {}), ...(instance ? { instanceId: instance.id } : {}) },
      }),
    onSuccess: setTestResult,
    onError: (err) => setTestResult({ ok: false, message: errorMessage(err) }),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={instance ? 'Telefonanlage bearbeiten' : 'Neue Telefonanlage'}
      size="lg"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={save.isPending} disabled={!complete} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">{SETUP_HINT}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" hint="So sehen ihn die Benutzer, z. B. „Zentrale“">
            <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="Adresse der Anlage" hint="Wie im Browser für die 3CX-Verwaltung, inkl. Port falls nötig">
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://firma.3cx.de" />
          </Field>
          <Field label="Client-ID" hint="Die bei der API-Anwendung vergebene Client-ID">
            <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="tellr" autoComplete="off" />
          </Field>
          <Field
            label="API-Schlüssel"
            hint={
              instance?.secretConfigured && !urlChanged
                ? 'Hinterlegt – leer lassen, um ihn zu behalten.'
                : instance?.secretConfigured
                  ? 'Adresse geändert – bitte den Schlüssel erneut eingeben.'
                  : 'Wird von 3CX nur einmal angezeigt. Verschlüsselt gespeichert.'
            }
          >
            <Input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" className="font-mono" placeholder={instance?.secretConfigured ? '••••••••' : ''} />
          </Field>
          <Field label="„+“ beim Wählen ersetzen durch" hint="Leer lassen, wenn die Ausgangsregeln der Anlage +49… verstehen; sonst z. B. 00">
            <Input value={plusPrefix} onChange={(e) => setPlusPrefix(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="(unverändert)" inputMode="numeric" />
          </Field>
        </div>
        {testResult && <TestOutput result={testResult} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button size="sm" icon={<PlugZap className="h-3.5 w-3.5" />} loading={test.isPending} disabled={!complete} onClick={() => test.mutate()}>
            Verbindung testen
          </Button>
          <Switch checked={enabled} onChange={setEnabled} label="Aktiv" />
        </div>
        <AssignmentEditor
          value={assignment}
          onChange={setAssignment}
          principals={principals.data}
          hint="Nur zugewiesenen Benutzern lässt sich auf dieser Anlage eine Nebenstelle zuordnen – auch bei der automatischen Zuordnung per E-Mail."
        />
      </div>
    </Modal>
  );
}

function InstancesCard({ data }: { data: ThreeCxAdminConfig }) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<ThreeCxInstanceAdmin | 'new' | null>(null);

  const toggleModule = useMutation({
    mutationFn: (enabled: boolean) => api<ThreeCxAdminConfig>('/threecx/admin/config', { method: 'PUT', body: { enabled } }),
    onSuccess: (cfg) => {
      qc.setQueryData(tk.adminConfig, cfg);
      void qc.invalidateQueries({ queryKey: tk.all });
      void qc.invalidateQueries({ queryKey: qk.app });
      toast.success(cfg.enabled ? '3CX eingeschaltet' : '3CX ausgeschaltet');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const remove = async (i: ThreeCxInstanceAdmin) => {
    const extra = i.lineCount ? ` ${i.lineCount} zugeordnete Nebenstelle${i.lineCount === 1 ? '' : 'n'} werden entfernt.` : '';
    if (!(await confirm(`Telefonanlage „${i.name}“ löschen?${extra}`, { danger: true }))) return;
    try {
      await api(`/threecx/admin/instances/${encodeURIComponent(i.id)}`, { method: 'DELETE' });
      void qc.invalidateQueries({ queryKey: tk.all });
      void qc.invalidateQueries({ queryKey: qk.app });
      toast.success('Telefonanlage gelöscht');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-3">
      <Card
        title="Telefonanlagen"
        icon={<PlugZap />}
        actions={
          <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditing('new')}>
            Anlage hinzufügen
          </Button>
        }
      >
        <Switch checked={data.enabled} disabled={toggleModule.isPending} onChange={(v) => toggleModule.mutate(v)} label="Click-to-Call anbieten" />
      </Card>
      {!data.instances.length ? (
        <Card>
          <EmptyState icon={<Server />} title="Noch keine Telefonanlage">
            Lege eine Anlage an und weise sie allen Benutzern, einzelnen Benutzern oder Gruppen zu.
          </EmptyState>
        </Card>
      ) : (
        data.instances.map((i) => (
          <Card
            key={i.id}
            title={i.name}
            icon={<Server />}
            description={i.baseUrl}
            actions={
              <div className="flex items-center gap-2">
                {!i.enabled && <Badge tone="neutral">Inaktiv</Badge>}
                {!i.secretConfigured && <Badge tone="warning">Schlüssel fehlt</Badge>}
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
              <span>
                {i.lineCount} Nebenstelle{i.lineCount === 1 ? '' : 'n'} zugeordnet
              </span>
              <button type="button" className="text-primary hover:underline" onClick={() => setEditing(i)}>
                Bearbeiten
              </button>
            </div>
          </Card>
        ))
      )}
      {editing && <InstanceDialog instance={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}

/* ───────────────────────────── Admin: Nebenstellen ───────────────────────────── */

function AssignmentRow({ instanceId, user, monitored }: { instanceId: string; user: ThreeCxAssignment; monitored: string[] | null }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(user.extension ?? '');
  useEffect(() => setValue(user.extension ?? ''), [user.extension]);
  const dirty = value.trim() !== (user.extension ?? '');

  const save = useMutation({
    mutationFn: () => api(`/threecx/admin/assignments/${user.userId}`, { method: 'PUT', body: { extension: value.trim() || null }, query: { instance: instanceId } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: tk.assignments(instanceId) });
      void qc.invalidateQueries({ queryKey: tk.adminConfig });
      toast.success(value.trim() ? `${user.name}: Nebenstelle ${value.trim()}` : `${user.name}: Zuordnung entfernt`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const notMonitored = !!user.extension && !!monitored && !monitored.includes(user.extension);

  return (
    <tr>
      <Td>
        <div className="font-medium">{user.name}</div>
        <div className="text-xs text-muted">{user.email}</div>
      </Td>
      <Td>
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (dirty) save.mutate();
          }}
        >
          <Input className="w-28" value={value} onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="–" inputMode="numeric" aria-label={`Nebenstelle von ${user.name}`} />
          {dirty && (
            <Button type="submit" size="sm" variant="primary" loading={save.isPending}>
              Speichern
            </Button>
          )}
        </form>
      </Td>
      <Td>
        {notMonitored ? (
          <Badge tone="warning">
            <AlertTriangle className="mr-1 inline h-3 w-3" />
            nicht überwacht
          </Badge>
        ) : user.extension && monitored ? (
          <Badge tone="success">bereit</Badge>
        ) : null}
      </Td>
    </tr>
  );
}

function AssignmentsCard({ config }: { config: ThreeCxAdminConfig }) {
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string | null>(null);
  const inst = config.instances.find((i) => i.id === selected) ?? config.instances[0] ?? null;
  const ready = !!inst && config.enabled && inst.enabled && inst.secretConfigured;
  const { data, isLoading } = useThreeCxAssignments(inst?.id ?? null, true);

  const auto = useMutation({
    mutationFn: (id: string) => api<ThreeCxAutoAssignResult>('/threecx/admin/auto-assign', { method: 'POST', query: { instance: id } }),
    onSuccess: (r, id) => {
      void qc.invalidateQueries({ queryKey: tk.assignments(id) });
      void qc.invalidateQueries({ queryKey: tk.adminConfig });
      toast.success(`${r.assigned} Benutzer zugeordnet${r.unmatched ? `, ${r.unmatched} ohne passende E-Mail-Adresse in 3CX` : ''}`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!inst) return null;

  return (
    <Card
      title="Nebenstellen der Benutzer"
      icon={<Users />}
      description="Nur hier zugeordnete Benutzer können über 3CX anrufen – und nur von ihrer eigenen Nebenstelle aus. Aufgeführt sind die Benutzer, denen die Anlage zugewiesen ist. Die Nebenstelle muss in 3CX bei der API-Anwendung als überwacht eingetragen sein."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {config.instances.length > 1 && (
            <Select className="h-8 w-auto py-0 text-sm" aria-label="Telefonanlage" value={inst.id} onChange={(e) => setSelected(e.target.value)}>
              {config.instances.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name}
                </option>
              ))}
            </Select>
          )}
          <Button size="sm" icon={<Sparkles className="h-3.5 w-3.5" />} loading={auto.isPending} disabled={!ready} onClick={() => auto.mutate(inst.id)}>
            Per E-Mail zuordnen
          </Button>
        </div>
      }
    >
      {data?.monitoredError && <p className="mb-3 text-sm text-danger">Überwachte Nebenstellen nicht abrufbar: {data.monitoredError}</p>}
      {isLoading || !data ? (
        <Skeleton className="h-32 w-full" />
      ) : !data.users.length ? (
        <EmptyState icon={<Users />} title="Niemandem zugewiesen">
          Weise die Anlage unter „Telefonanlagen“ Benutzern oder Gruppen zu.
        </EmptyState>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Benutzer</Th>
              <Th>Nebenstelle</Th>
              <Th />
            </tr>
          </thead>
          <tbody>
            {data.users.map((u) => (
              <AssignmentRow key={u.userId} instanceId={inst.id} user={u} monitored={data.monitored} />
            ))}
          </tbody>
        </Table>
      )}
    </Card>
  );
}

export function ThreeCxAdminSection() {
  const { data, isLoading } = useThreeCxAdminConfig();
  const user = useAppInfo().data?.user;
  return (
    <div className="space-y-6">
      <PageHeader
        icon={<PhoneCall />}
        title="3CX"
        description="Anbindung an 3CX-Telefonanlagen (V20, Call Control API): Telefonnummern in Tellr starten Anrufe über die Nebenstelle des Benutzers. Anlagen lassen sich allen, einzelnen Benutzern oder Gruppen zuweisen."
      />
      {isLoading || !data ? (
        <Skeleton className="h-40 w-full rounded-2xl" />
      ) : (
        <>
          {can(user, 'threecx.config') && <InstancesCard data={data} />}
          {can(user, 'threecx.manage') && <AssignmentsCard config={data} />}
        </>
      )}
    </div>
  );
}
