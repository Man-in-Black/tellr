/**
 * Admin → KI-Modelle: welche Sprachmodelle Benutzer auswählen dürfen – global für alle und als Ausnahme je Benutzer.
 * Der Server prüft die Freigabe bei jedem KI-Aufruf; hier wird sie nur gepflegt.
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Bot, Search, UserCog, Users } from 'lucide-react';
import type { AiModelAccessUser, AiModelAccessView, AiModelInfo, AiUserModelRule } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Badge, Button, Card, Checkbox, EmptyState, Input, Modal, PageHeader, Select, Skeleton, Table, Td, Th } from '@/components/ui';
import { groupModels, modelLabel } from './models';

const accessKey = ['ai', 'model-access'] as const;

/** Installierte Modelle plus freigegebene, die (gerade) nicht auf dem KI-Server liegen */
function withMissing(available: AiModelInfo[], selected: string[]): AiModelInfo[] {
  const names = new Set(available.map((m) => m.name));
  return [...available, ...selected.filter((s) => !names.has(s)).map((name) => ({ name }))];
}

function ModelChecklist({ available, selected, onChange }: { available: AiModelInfo[]; selected: string[]; onChange: (v: string[]) => void }) {
  const installed = new Set(available.map((m) => m.name));
  const all = withMissing(available, selected);
  const toggle = (name: string, on: boolean) => onChange(on ? [...selected, name] : selected.filter((s) => s !== name));
  if (!all.length) return <p className="text-sm text-muted">Keine Modelle gefunden – ist der KI-Server erreichbar?</p>;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs">
        <span className="text-muted">
          {selected.length} von {all.length} ausgewählt
        </span>
        <Button size="sm" variant="ghost" onClick={() => onChange(all.map((m) => m.name))}>
          Alle
        </Button>
        <Button size="sm" variant="ghost" onClick={() => onChange([])}>
          Keine
        </Button>
      </div>
      <div className="max-h-80 space-y-3 overflow-y-auto rounded-lg border border-border p-3">
        {groupModels(all).map((g) => (
          <div key={g.family ?? '-'} className="space-y-1.5">
            {g.family && <div className="text-xs font-medium uppercase tracking-wide text-muted">{g.family}</div>}
            {g.models.map((m) => (
              <Checkbox
                key={m.name}
                className="flex"
                checked={selected.includes(m.name)}
                onChange={(v) => toggle(m.name, v)}
                label={
                  <span className="break-all">
                    {modelLabel(m)}
                    {!installed.has(m.name) && <span className="ml-1 text-warning">(nicht installiert)</span>}
                  </span>
                }
              />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/** Hinweis, wenn das Standardmodell nicht freigegeben ist bzw. gar nichts freigegeben ist */
function DefaultHint({ models, defaultModel }: { models: string[]; defaultModel: string }) {
  if (!models.length) {
    return (
      <p className="flex items-start gap-1.5 text-xs text-danger">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Kein Modell ausgewählt – der KI-Assistent ist dann gesperrt.
      </p>
    );
  }
  if (defaultModel && !models.includes(defaultModel)) {
    return (
      <p className="flex items-start gap-1.5 text-xs text-warning">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" /> Das Standardmodell „{defaultModel}“ ist nicht dabei – ohne eigene Wahl gilt „{models[0]}“.
      </p>
    );
  }
  return null;
}

function ruleLabel(rule: AiUserModelRule) {
  if (rule === 'inherit') return <span className="text-muted">wie für alle</span>;
  if (rule === 'all') return <Badge tone="success">alle Modelle</Badge>;
  return rule.length ? (
    <Badge tone="info">
      {rule.length} Modell{rule.length === 1 ? '' : 'e'}
    </Badge>
  ) : (
    <Badge tone="danger">gesperrt</Badge>
  );
}

/* ───────────────────────────── Global ───────────────────────────── */

function GlobalCard({ view }: { view: AiModelAccessView }) {
  const qc = useQueryClient();
  const [restricted, setRestricted] = useState(view.global !== null);
  const [models, setModels] = useState<string[]>(view.global ?? []);
  useEffect(() => {
    setRestricted(view.global !== null);
    setModels(view.global ?? []);
  }, [view.global]);

  const dirty = restricted !== (view.global !== null) || (restricted && [...models].sort().join('\n') !== [...(view.global ?? [])].sort().join('\n'));
  const save = useMutation({
    mutationFn: () => api('/ai/admin/model-access/global', { method: 'PUT', body: { models: restricted ? models : null } }),
    onSuccess: () => {
      toast.success('Gespeichert');
      void qc.invalidateQueries({ queryKey: accessKey });
      void qc.invalidateQueries({ queryKey: ['ai', 'status'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Card
      icon={<Users />}
      title="Für alle Benutzer"
      description="Gilt für alle, für die unten keine Ausnahme eingetragen ist."
      actions={
        <Button size="sm" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          Speichern
        </Button>
      }
    >
      <div className="space-y-3">
        <Select className="w-full sm:w-80" value={restricted ? 'list' : 'all'} onChange={(e) => setRestricted(e.target.value === 'list')}>
          <option value="all">Alle Modelle des KI-Servers</option>
          <option value="list">Nur ausgewählte Modelle</option>
        </Select>
        {restricted && (
          <>
            <ModelChecklist available={view.available} selected={models} onChange={setModels} />
            <DefaultHint models={models} defaultModel={view.defaultModel} />
          </>
        )}
        {!restricted && <p className="text-xs text-muted">Benutzer können jedes Modell wählen, das auf dem KI-Server installiert ist – auch künftig neu installierte.</p>}
      </div>
    </Card>
  );
}

/* ───────────────────────────── Je Benutzer ───────────────────────────── */

function UserRuleDialog({ user, view, onClose }: { user: AiModelAccessUser; view: AiModelAccessView; onClose: () => void }) {
  const qc = useQueryClient();
  const initial = user.rule;
  const [mode, setMode] = useState<'inherit' | 'all' | 'list'>(Array.isArray(initial) ? 'list' : initial);
  const [models, setModels] = useState<string[]>(Array.isArray(initial) ? initial : (view.global ?? view.available.map((m) => m.name)));
  const save = useMutation({
    mutationFn: () => api(`/ai/admin/model-access/users/${encodeURIComponent(user.id)}`, { method: 'PUT', body: { rule: mode === 'list' ? models : mode } }),
    onSuccess: () => {
      toast.success('Gespeichert');
      void qc.invalidateQueries({ queryKey: accessKey });
      void qc.invalidateQueries({ queryKey: ['ai', 'status'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal
      open
      onClose={onClose}
      title={`KI-Modelle für ${user.name}`}
      description={user.email}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button disabled={save.isPending} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Select className="w-full" value={mode} onChange={(e) => setMode(e.target.value as typeof mode)}>
          <option value="inherit">Wie für alle Benutzer{view.global === null ? ' (alle Modelle)' : ` (${view.global.length} Modell${view.global.length === 1 ? '' : 'e'})`}</option>
          <option value="all">Alle Modelle des KI-Servers</option>
          <option value="list">Nur ausgewählte Modelle</option>
        </Select>
        {mode === 'list' && (
          <>
            <ModelChecklist available={view.available} selected={models} onChange={setModels} />
            <DefaultHint models={models} defaultModel={view.defaultModel} />
          </>
        )}
      </div>
    </Modal>
  );
}

function UsersCard({ view }: { view: AiModelAccessView }) {
  const [query, setQuery] = useState('');
  const [onlyExceptions, setOnlyExceptions] = useState(false);
  const [editing, setEditing] = useState<AiModelAccessUser | null>(null);
  const exceptions = view.users.filter((u) => u.rule !== 'inherit').length;
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    return view.users.filter((u) => (!onlyExceptions || u.rule !== 'inherit') && (!q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q)));
  }, [view.users, query, onlyExceptions]);

  return (
    <Card
      icon={<UserCog />}
      title="Ausnahmen je Benutzer"
      description={`Einzelnen Personen mehr oder weniger Modelle freigeben. ${exceptions ? `${exceptions} Ausnahme${exceptions === 1 ? '' : 'n'} eingetragen.` : 'Noch keine Ausnahmen.'}`}
    >
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input className="pl-8" placeholder="Name oder E-Mail suchen …" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <Checkbox checked={onlyExceptions} onChange={setOnlyExceptions} label="Nur Ausnahmen" />
      </div>
      {list.length ? (
        <Table>
          <thead>
            <tr>
              <Th>Benutzer</Th>
              <Th>Freigabe</Th>
              <Th className="w-0" />
            </tr>
          </thead>
          <tbody>
            {list.map((u) => (
              <tr key={u.id}>
                <Td>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{u.name}</span>
                    {u.isAdmin && <Badge tone="primary">Super-Admin</Badge>}
                    {u.isGuest && <Badge>Gast</Badge>}
                    {u.disabled && <Badge tone="warning">gesperrt</Badge>}
                  </div>
                  <div className="text-xs text-muted">{u.email}</div>
                </Td>
                <Td>
                  {ruleLabel(u.rule)}
                  {Array.isArray(u.rule) && u.rule.length > 0 && <div className="mt-0.5 max-w-md truncate text-xs text-muted">{u.rule.join(', ')}</div>}
                </Td>
                <Td>
                  <Button size="sm" variant="outline" onClick={() => setEditing(u)}>
                    Ändern
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      ) : (
        <EmptyState title={onlyExceptions && !query ? 'Keine Ausnahmen' : 'Niemand gefunden'} />
      )}
      {editing && <UserRuleDialog key={editing.id} user={editing} view={view} onClose={() => setEditing(null)} />}
    </Card>
  );
}

export function ModelAccessSection() {
  const q = useQuery({ queryKey: accessKey, queryFn: () => api<AiModelAccessView>('/ai/admin/model-access') });
  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Bot />}
        title="KI-Modelle"
        description="Welche Sprachmodelle Benutzer im KI-Assistenten, im KI-Chat und bei der Mail-Einordnung auswählen dürfen. Nicht freigegebene Modelle werden auch serverseitig abgelehnt."
      />
      {q.isLoading ? (
        <Skeleton className="h-64" />
      ) : q.error ? (
        <p className="text-sm text-danger">{errorMessage(q.error)}</p>
      ) : q.data ? (
        <>
          {q.data.error && (
            <p className="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> KI-Server nicht erreichbar ({q.data.error}) – es werden nur bereits freigegebene Modelle angezeigt.
            </p>
          )}
          <GlobalCard view={q.data} />
          <UsersCard view={q.data} />
        </>
      ) : null}
    </div>
  );
}
