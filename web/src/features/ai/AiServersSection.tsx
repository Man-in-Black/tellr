/**
 * Admin → KI-Server (nur Super-Admins): zusätzliche KI-Server (Ollama oder OpenAI-kompatibel) mit Zuweisung an
 * Benutzer und Gruppen. Der Standard-Server steht unter „Dienste & Anmeldung“.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bot, MoreHorizontal, Pencil, PlugZap, Plus, Server, Trash2, Users } from 'lucide-react';
import type { AiModelInfo, AiReasoningMode, AiServerAdmin, AiServerInput, AiServersAdminView, AiServerTestResult, ServicePrincipals } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Badge, Button, Card, Dropdown, EmptyState, Field, Input, Modal, PageHeader, Select, Skeleton, Switch, useConfirm } from '@/components/ui';
import { AssignmentEditor, assignmentLabel, TestResult, type Assignment } from '@/features/service-instances/assignment';
import { groupModels, modelLabel } from './models';
import { AiUsageCard, REASONING_HINT, REASONING_OPTIONS, reasoningLabel } from './reasoning';

const keys = {
  view: ['admin', 'ai-servers'] as const,
  principals: ['admin', 'ai-servers', 'principals'] as const,
};

const backendLabel = (b: 'ollama' | 'openai') => (b === 'openai' ? 'OpenAI-kompatibel' : 'Ollama');

function ServerDialog({ server, onClose }: { server: AiServerAdmin | null; onClose: () => void }) {
  const qc = useQueryClient();
  const principals = useQuery({ queryKey: keys.principals, queryFn: () => api<ServicePrincipals>('/ai/admin/servers/principals'), staleTime: 60_000 });
  const [name, setName] = useState(server?.name ?? '');
  const [backend, setBackend] = useState<'ollama' | 'openai'>(server?.backend ?? 'ollama');
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [model, setModel] = useState(server?.model ?? '');
  const [reasoning, setReasoning] = useState<AiReasoningMode>(server?.reasoning ?? 'auto');
  const [enabled, setEnabled] = useState(server?.enabled ?? true);
  // Neue Server zunächst niemandem zuweisen – die Administration entscheidet bewusst, wessen Daten dorthin gehen
  const [assignment, setAssignment] = useState<Assignment>({ allUsers: server?.allUsers ?? false, userIds: server?.userIds ?? [], groupIds: server?.groupIds ?? [] });
  const [test, setTest] = useState<AiServerTestResult | null>(null);
  const [models, setModels] = useState<AiModelInfo[]>([]);
  const urlChanged = !!server && baseUrl.trim() !== server.baseUrl;
  const complete = !!baseUrl.trim() && /^https?:\/\/\S+$/.test(baseUrl.trim());

  const save = useMutation({
    mutationFn: () => {
      const body: AiServerInput & { clearApiKey?: boolean } = {
        name: name.trim(),
        backend,
        baseUrl: baseUrl.trim(),
        model: model.trim(),
        reasoning,
        enabled,
        ...assignment,
        ...(apiKey ? { apiKey } : {}),
        ...(clearKey && !apiKey ? { clearApiKey: true } : {}),
      };
      return server
        ? api<AiServerAdmin>(`/ai/admin/servers/${encodeURIComponent(server.id)}`, { method: 'PUT', body })
        : api<AiServerAdmin>('/ai/admin/servers', { method: 'POST', body });
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.view });
      void qc.invalidateQueries({ queryKey: ['ai'] });
      toast.success('Gespeichert');
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const runTest = useMutation({
    mutationFn: () =>
      api<AiServerTestResult>('/ai/admin/servers/test', {
        method: 'POST',
        body: { backend, baseUrl: baseUrl.trim(), ...(apiKey ? { apiKey } : {}), ...(server ? { id: server.id } : {}) },
      }),
    onSuccess: (r) => {
      setTest(r);
      setModels(r.models ?? []);
    },
    onError: (err) => setTest({ ok: false, message: errorMessage(err) }),
  });

  const keyHint = server?.apiKeyConfigured
    ? urlChanged
      ? 'Adresse geändert – bitte den Schlüssel erneut eingeben (oder „Schlüssel entfernen“).'
      : 'Hinterlegt – leer lassen, um ihn zu behalten.'
    : backend === 'openai'
      ? 'Für OpenAI & Co. nötig; verschlüsselt gespeichert.'
      : 'Nur, wenn der Ollama-Server hinter einem Proxy mit Bearer-Token steht.';

  return (
    <Modal
      open
      onClose={onClose}
      title={server ? 'KI-Server bearbeiten' : 'Neuer KI-Server'}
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
        <p className="text-sm text-muted">
          Benutzer, denen der Server zugewiesen ist, können ihn in ihren Einstellungen für sich oder einzelne Postfächer wählen. Inhalte eines Postfachs gehen dann nur
          an diesen Server.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" hint="So sehen ihn die Benutzer, z. B. „Ollama Vertrieb“">
            <Input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="Art">
            <Select value={backend} onChange={(e) => setBackend(e.target.value === 'openai' ? 'openai' : 'ollama')}>
              <option value="ollama">Ollama</option>
              <option value="openai">OpenAI-kompatibel (LM Studio, vLLM, OpenAI …)</option>
            </Select>
          </Field>
          <Field label="Adresse" hint={backend === 'openai' ? 'Basis-URL, „/v1“ wird bei Bedarf ergänzt' : 'z. B. http://ollama2:11434'}>
            <Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={backend === 'openai' ? 'https://api.openai.com/v1' : 'http://ollama:11434'} />
          </Field>
          <Field label="API-Schlüssel" hint={keyHint}>
            <Input
              type="password"
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                if (e.target.value) setClearKey(false);
              }}
              autoComplete="off"
              className="font-mono"
              placeholder={server?.apiKeyConfigured && !clearKey ? '••••••••' : ''}
            />
          </Field>
          <Field label="Standardmodell" hint="Gilt, wenn weder Benutzer noch Postfach ein Modell wählen. Leer = erstes verfügbares.">
            {models.length ? (
              <Select value={model} onChange={(e) => setModel(e.target.value)}>
                <option value="">(erstes verfügbares)</option>
                {groupModels(models).map((g) =>
                  g.family ? (
                    <optgroup key={g.family} label={g.family}>
                      {g.models.map((m) => (
                        <option key={m.name} value={m.name}>
                          {modelLabel(m)}
                        </option>
                      ))}
                    </optgroup>
                  ) : (
                    g.models.map((m) => (
                      <option key={m.name} value={m.name}>
                        {modelLabel(m)}
                      </option>
                    ))
                  ),
                )}
                {model && !models.some((m) => m.name === model) && <option value={model}>{model} (nicht gefunden)</option>}
              </Select>
            ) : (
              <Input value={model} onChange={(e) => setModel(e.target.value)} placeholder="z. B. llama3.1:8b – oder „Verbindung testen“" />
            )}
          </Field>
          <Field label="Denkmodus" hint={REASONING_HINT} className="sm:col-span-2">
            <Select value={reasoning} onChange={(e) => setReasoning(e.target.value as AiReasoningMode)}>
              {REASONING_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {test && <TestResult result={test} />}
        <div className="flex flex-wrap items-center gap-4">
          <Button size="sm" icon={<PlugZap className="h-3.5 w-3.5" />} loading={runTest.isPending} disabled={!complete} onClick={() => runTest.mutate()}>
            Verbindung testen
          </Button>
          <Switch checked={enabled} onChange={setEnabled} label="Aktiv" />
          {server?.apiKeyConfigured && !apiKey && <Switch checked={clearKey} onChange={setClearKey} label="Schlüssel entfernen" />}
        </div>
        <AssignmentEditor
          value={assignment}
          onChange={setAssignment}
          principals={principals.data}
          hint="Nur zugewiesene Benutzer können diesen Server wählen. Wird ein Benutzer entfernt, sind seine darauf eingestellten Postfächer für die KI gesperrt, bis er einen anderen Server wählt."
        />
      </div>
    </Modal>
  );
}

export function AiServersSection() {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<AiServerAdmin | 'new' | null>(null);
  const { data, isLoading } = useQuery({ queryKey: keys.view, queryFn: () => api<AiServersAdminView>('/ai/admin/servers') });

  const remove = async (s: AiServerAdmin) => {
    if (!(await confirm(`KI-Server „${s.name}“ löschen? Postfächer und Benutzer, die ihn gewählt haben, können die KI erst wieder nutzen, wenn sie einen anderen wählen.`, { danger: true }))) return;
    try {
      await api(`/ai/admin/servers/${encodeURIComponent(s.id)}`, { method: 'DELETE' });
      void qc.invalidateQueries({ queryKey: keys.view });
      void qc.invalidateQueries({ queryKey: ['ai'] });
      toast.success('KI-Server gelöscht');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Bot />}
        title="KI-Server"
        description="Weitere Sprachmodell-Server neben dem Standard-Server – z. B. ein zweites Ollama oder eine OpenAI-kompatible API. Benutzer wählen sie für sich oder einzelne Postfächer; Inhalte eines Postfachs gehen nur an dessen KI-Server."
      />
      {isLoading || !data ? (
        <Skeleton className="h-40 w-full rounded-2xl" />
      ) : (
        <div className="space-y-3">
          <Card title="Standard" icon={<Server />} description={data.standard.baseUrl}>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
              <span>{backendLabel(data.standard.backend)}</span>
              <span>Modell: {data.standard.model || '–'}</span>
              <span>Denken: {reasoningLabel(data.standard.reasoning)}</span>
              <span className="inline-flex items-center gap-1.5">
                <Users className="h-4 w-4" /> Alle Benutzer (Modelle: Admin → KI-Modelle)
              </span>
              {!data.standard.enabled && <Badge tone="warning">KI deaktiviert</Badge>}
            </div>
            <p className="mt-2 text-xs text-muted">Einstellungen unter „Dienste &amp; Anmeldung“. Der Schalter „KI aktiviert“ dort gilt für alle KI-Server.</p>
          </Card>
          <div className="flex justify-end">
            <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditing('new')}>
              KI-Server hinzufügen
            </Button>
          </div>
          {!data.servers.length ? (
            <Card>
              <EmptyState icon={<Server />} title="Keine weiteren KI-Server">
                Alle nutzen den Standard-Server. Lege einen weiteren an und weise ihn Benutzern oder Gruppen zu.
              </EmptyState>
            </Card>
          ) : (
            data.servers.map((s) => (
              <Card
                key={s.id}
                title={s.name}
                icon={<Server />}
                description={s.baseUrl}
                actions={
                  <div className="flex items-center gap-2">
                    {!s.enabled && <Badge tone="neutral">Inaktiv</Badge>}
                    {s.backend === 'openai' && !s.apiKeyConfigured && <Badge tone="warning">Kein Schlüssel</Badge>}
                    <Dropdown
                      align="right"
                      trigger={
                        <button type="button" className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg" aria-label="Aktionen">
                          <MoreHorizontal className="h-4 w-4" />
                        </button>
                      }
                      items={[
                        { label: 'Bearbeiten', icon: <Pencil className="h-4 w-4" />, onClick: () => setEditing(s) },
                        { label: 'Löschen', icon: <Trash2 className="h-4 w-4" />, danger: true, onClick: () => void remove(s) },
                      ]}
                    />
                  </div>
                }
              >
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted">
                  <span>{backendLabel(s.backend)}</span>
                  <span>Modell: {s.model || '(erstes verfügbares)'}</span>
                  <span>Denken: {reasoningLabel(s.reasoning)}</span>
                  <span className="inline-flex items-center gap-1.5">
                    <Users className="h-4 w-4" /> {assignmentLabel(s)}
                  </span>
                  <button type="button" className="text-primary hover:underline" onClick={() => setEditing(s)}>
                    Bearbeiten
                  </button>
                </div>
              </Card>
            ))
          )}
          <AiUsageCard />
        </div>
      )}
      {editing && <ServerDialog server={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      {dialog}
    </div>
  );
}
