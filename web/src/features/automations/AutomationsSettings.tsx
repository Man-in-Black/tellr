/**
 * Einstellungen → Automationen: Regeln „Wenn … dann …“ anlegen, ein-/ausschalten, Probelauf und Protokoll.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { de } from 'date-fns/locale';
import { CheckCircle2, FlaskConical, History, MoreHorizontal, Pencil, Plus, Trash2, Workflow, XCircle } from 'lucide-react';
import {
  AUTOMATION_ACTION_LABELS,
  AUTOMATION_MAX_ACTIONS,
  AUTOMATION_PLACEHOLDERS,
  AUTOMATION_TRIGGER_LABELS,
  type AutomationAction,
  type AutomationActionKind,
  type AutomationRule,
  type AutomationTrigger,
  type AutomationTriggerKind,
} from '@tellr/shared';
import { Button, Card, Checkbox, Dropdown, EmptyState, Field, IconButton, Input, Modal, PageHeader, Select, Skeleton, Spinner, Switch, Textarea, useConfirm } from '@/components/ui';
import { ApiError, errorMessage } from '@/lib/api';
import { useAccountsWith, useFeature } from '@/lib/queries';
import { conversationTitle, useConversations, useMe, useUserMap } from '@/features/chat/api';
import { useZammadMeta } from '@/features/zammad/api';
import { useInstanceId } from '@/features/service-instances/api';
import { useCapabilities, useRuleActions, useRules, useRuns } from './api';

/* ───────────── Beschreibungen ───────────── */

function triggerSummary(t: AutomationTrigger): string {
  const parts: string[] = [AUTOMATION_TRIGGER_LABELS[t.kind]];
  if (t.kind === 'mail') {
    if (t.from) parts.push(`von „${t.from}“`);
    if (t.subject) parts.push(`Betreff enthält „${t.subject}“`);
  }
  if (t.kind === 'call_missed') {
    if (t.number) parts.push(`Nummer enthält ${t.number}`);
    if (t.withOpenCase) parts.push('mit offenem Vorgang');
  }
  if (t.kind === 'monitoring') {
    parts.push(t.severity === 'all' ? 'auch WARN' : 'nur CRIT/DOWN');
    if (t.domain) parts.push(`bei ${t.domain}`);
  }
  return parts.join(' · ');
}

/* ───────────── Übersicht ───────────── */

export function AutomationsSettings() {
  const { data: rules, isLoading } = useRules();
  const a = useRuleActions();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<AutomationRule | 'new' | null>(null);
  /** Wiedereinschalten braucht das Passwort (Webhook-Aktion) → Editor mit Passwortfeld öffnen */
  const [askPassword, setAskPassword] = useState(false);
  const [runsFor, setRunsFor] = useState<AutomationRule | null>(null);
  const [testing, setTesting] = useState<string | null>(null);

  const toggle = async (r: AutomationRule) => {
    try {
      await a.save({ name: r.name, enabled: !r.enabled, trigger: r.trigger, actions: r.actions }, r.id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'password_required') {
        setAskPassword(true);
        setEditing({ ...r, enabled: true });
        return;
      }
      toast.error(errorMessage(e));
    }
  };
  const test = async (r: AutomationRule) => {
    if (!(await confirm('Probelauf mit Beispielwerten? Die Aktionen werden wirklich ausgeführt (Aufgabe, Nachricht, Ticket …).'))) return;
    setTesting(r.id);
    try {
      const res = await a.test(r.id);
      if (res.ok) toast.success('Probelauf erfolgreich', { description: res.result });
      else toast.error('Probelauf mit Fehlern', { description: res.result });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setTesting(null);
    }
  };
  const remove = async (r: AutomationRule) => {
    if (!(await confirm(`Regel „${r.name}“ löschen?`, { danger: true }))) return;
    await a.remove(r.id).catch((e) => toast.error(errorMessage(e)));
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Workflow />}
        title="Automationen"
        description="Wenn etwas passiert, erledigt Tellr den Rest: z. B. bei einer Mail mit „dringend“ ein Ticket anlegen und das Team im Chat informieren."
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
            Neue Regel
          </Button>
        }
      />
      <Card title="Deine Regeln" icon={<Workflow />}>
        {isLoading ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : !rules?.length ? (
          <EmptyState icon={<Workflow />} title="Noch keine Regeln">
            Lege eine Regel an, z. B. „Verpasster Anruf von Kunden mit offenem Ticket → Aufgabe ‚Rückruf‘“.
          </EmptyState>
        ) : (
          <ul className="-mx-2 divide-y divide-border">
            {rules.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-2 py-2.5">
                <Switch checked={r.enabled} onChange={() => void toggle(r)} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{r.name}</div>
                  <div className="truncate text-xs text-muted">
                    {triggerSummary(r.trigger)} → {r.actions.map((x) => AUTOMATION_ACTION_LABELS[x.kind]).join(', ')}
                  </div>
                  {r.lastRunAt && (
                    <div className="mt-0.5 flex min-w-0 items-center gap-1 text-xs">
                      {r.lastOk ? <CheckCircle2 className="h-3 w-3 shrink-0 text-success" /> : <XCircle className="h-3 w-3 shrink-0 text-danger" />}
                      <span className="truncate text-muted">
                        {formatDistanceToNow(new Date(r.lastRunAt), { addSuffix: true, locale: de })}: {r.lastResult}
                      </span>
                    </div>
                  )}
                </div>
                {testing === r.id && <Spinner className="h-4 w-4" />}
                <Dropdown
                  align="right"
                  trigger={
                    <IconButton label="Aktionen" size="icon-sm">
                      <MoreHorizontal className="h-4 w-4" />
                    </IconButton>
                  }
                  items={[
                    { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(r) },
                    { label: 'Probelauf', icon: <FlaskConical />, onClick: () => void test(r) },
                    { label: `Protokoll (${r.runCount})`, icon: <History />, onClick: () => setRunsFor(r) },
                    { divider: true, label: '' },
                    { label: 'Löschen', icon: <Trash2 />, danger: true, onClick: () => void remove(r) },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="Gut zu wissen" icon={<Workflow />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>Regeln laufen mit deinen Rechten – Tickets, Nachrichten und Aufgaben entstehen in deinem Namen.</li>
          <li>Je Regel höchstens 20 Läufe pro Stunde, damit eine Mailflut keine Ticketflut auslöst.</li>
          <li>Texte können Platzhalter enthalten, z. B. {'{{subject}}'} oder {'{{host}}'} – welche es gibt, steht im Editor.</li>
          <li>Monitoring-Regeln reagieren auf neue, unbehandelte Probleme (Abfrage alle zwei Minuten).</li>
        </ul>
      </Card>
      <RuleEditor rule={editing === 'new' ? null : editing} open={editing !== null} askPassword={askPassword} onClose={() => (setEditing(null), setAskPassword(false))} />
      <RunsDialog rule={runsFor} onClose={() => setRunsFor(null)} />
      {dialog}
    </div>
  );
}

function RunsDialog({ rule, onClose }: { rule: AutomationRule | null; onClose: () => void }) {
  const { data, isLoading } = useRuns(rule?.id ?? null);
  return (
    <Modal open={!!rule} onClose={onClose} title={`Protokoll: ${rule?.name ?? ''}`} size="lg">
      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : !data?.length ? (
        <p className="text-sm text-muted">Die Regel ist noch nicht gelaufen.</p>
      ) : (
        <ul className="divide-y divide-border">
          {data.map((r, i) => (
            <li key={i} className="flex items-start gap-2 py-2 text-sm">
              {r.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger" />}
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{r.subject}</div>
                <div className="text-xs text-muted">{r.result}</div>
              </div>
              <span className="shrink-0 text-xs tabular-nums text-muted">{new Date(r.at).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' })}</span>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}

/* ───────────── Editor ───────────── */

function defaultAction(kind: AutomationActionKind, trigger: AutomationTriggerKind): AutomationAction {
  const title = trigger === 'mail' ? '{{subject}}' : trigger === 'call_missed' ? 'Rückruf: {{name}} {{number}}' : '{{state}}: {{host}} {{service}}';
  switch (kind) {
    case 'task':
      return { kind, title: trigger === 'mail' ? 'Antworten: {{subject}}' : title, due: 'today', importance: trigger === 'monitoring' ? 'high' : 'normal' };
    case 'chat':
      return {
        kind,
        conversationId: '',
        text: trigger === 'mail' ? 'Neue Mail von {{fromName}}: {{subject}}' : trigger === 'call_missed' ? 'Verpasster Anruf von {{name}} ({{number}})' : '{{state}} bei {{domain}}: {{host}} {{service}} – {{output}}',
      };
    case 'notify':
      return { kind, title };
    case 'zammad':
      return { kind, groupId: 0, title, customer: trigger === 'mail' ? '{{from}}' : '' };
    case 'webhook':
      return { kind, url: '' };
  }
}

function RuleEditor({ rule, open, askPassword, onClose }: { rule: AutomationRule | null; open: boolean; askPassword: boolean; onClose: () => void }) {
  const caps = useCapabilities();
  const a = useRuleActions();
  const [name, setName] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [trigger, setTrigger] = useState<AutomationTrigger>({ kind: 'mail' });
  const [actions, setActions] = useState<AutomationAction[]>([]);
  const [busy, setBusy] = useState(false);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [password, setPassword] = useState('');

  useEffect(() => {
    if (!open) return;
    setNeedsPassword(askPassword);
    setPassword('');
    setName(rule?.name ?? '');
    setEnabled(rule?.enabled ?? true);
    setTrigger(rule?.trigger ?? { kind: 'mail' });
    setActions(rule?.actions ?? [defaultAction('task', 'mail')]);
  }, [open, rule, askPassword]);

  const triggers = caps.data?.triggers ?? ['mail'];
  const actionKinds = caps.data?.actions ?? [];
  const setT = (patch: Partial<AutomationTrigger>) => setTrigger((t) => ({ ...t, ...patch }));
  const setA = (i: number, patch: Partial<AutomationAction>) => setActions((list) => list.map((x, j) => (j === i ? ({ ...x, ...patch } as AutomationAction) : x)));

  const save = async () => {
    setBusy(true);
    try {
      await a.save({ name: name.trim() || AUTOMATION_TRIGGER_LABELS[trigger.kind], enabled, trigger, actions, ...(needsPassword ? { password } : {}) }, rule?.id);
      toast.success('Regel gespeichert');
      onClose();
    } catch (e) {
      // Webhook-Aktion: Der Server verlangt das Passwort (außer bei SSO-Anmeldung)
      if (e instanceof ApiError && e.code === 'password_required') setNeedsPassword(true);
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const placeholders = AUTOMATION_PLACEHOLDERS[trigger.kind];

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={rule ? 'Regel bearbeiten' : 'Neue Regel'}
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={busy || !actions.length || (needsPassword && !password)} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex items-end gap-3">
          <Field label="Name" className="flex-1">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Dringende Kundenmails" maxLength={120} autoFocus />
          </Field>
          <div className="pb-2">
            <Switch checked={enabled} onChange={setEnabled} label="Aktiv" />
          </div>
        </div>

        <Section title="Wenn">
          <Select
            value={trigger.kind}
            onChange={(e) => {
              const kind = e.target.value as AutomationTriggerKind;
              setTrigger({ kind });
              setActions((list) => list.map((x) => defaultAction(x.kind, kind)));
            }}
          >
            {triggers.map((k) => (
              <option key={k} value={k}>
                {AUTOMATION_TRIGGER_LABELS[k]}
              </option>
            ))}
          </Select>
          <TriggerFields trigger={trigger} set={setT} />
        </Section>

        <Section title="Dann">
          <div className="space-y-2">
            {actions.map((x, i) => (
              <div key={i} className="space-y-2 rounded-xl border border-border p-3">
                <div className="flex items-center gap-2">
                  <span className="flex-1 text-sm font-medium">{AUTOMATION_ACTION_LABELS[x.kind]}</span>
                  <IconButton label="Entfernen" size="icon-sm" onClick={() => setActions((list) => list.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
                <ActionFields action={x} set={(p) => setA(i, p)} />
              </div>
            ))}
            {actions.length < AUTOMATION_MAX_ACTIONS && (
              <Dropdown
                trigger={
                  <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />}>
                    Aktion hinzufügen
                  </Button>
                }
                items={actionKinds.map((k) => ({ label: AUTOMATION_ACTION_LABELS[k], onClick: () => setActions((list) => [...list, defaultAction(k, trigger.kind)]) }))}
              />
            )}
          </div>
          <p className="text-xs text-muted">
            Platzhalter:{' '}
            {Object.entries(placeholders).map(([k, label], i) => (
              <span key={k}>
                {i > 0 && ', '}
                <code className="rounded bg-surface-2 px-1">{`{{${k}}}`}</code> {label}
              </span>
            ))}
          </p>
        </Section>
        {needsPassword && (
          <Field label="Aktuelles Passwort" hint="Der Webhook leitet Ereignisse dauerhaft nach außen – deshalb ist das Passwort zur Bestätigung nötig.">
            <Input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
          </Field>
        )}
      </div>
    </Modal>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-xs font-semibold uppercase tracking-wider text-subtle">{title}</h3>
      {children}
    </section>
  );
}

function TriggerFields({ trigger: t, set }: { trigger: AutomationTrigger; set: (p: Partial<AutomationTrigger>) => void }) {
  const accounts = useAccountsWith('mail');
  if (t.kind === 'mail') {
    return (
      <div className="grid gap-2 sm:grid-cols-3">
        <Field label="Postfach">
          <Select value={t.accountId ?? ''} onChange={(e) => set({ accountId: e.target.value || null })}>
            <option value="">Alle</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.email || acc.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Absender enthält">
          <Input value={t.from ?? ''} onChange={(e) => set({ from: e.target.value })} placeholder="@kunde.de" />
        </Field>
        <Field label="Betreff enthält" hint="Mehrere mit | trennen">
          <Input value={t.subject ?? ''} onChange={(e) => set({ subject: e.target.value })} placeholder="dringend|ausfall" />
        </Field>
      </div>
    );
  }
  if (t.kind === 'call_missed') {
    return (
      <div className="space-y-2">
        <Field label="Nummer enthält (optional)">
          <Input value={t.number ?? ''} onChange={(e) => set({ number: e.target.value })} placeholder="z. B. Vorwahl" />
        </Field>
        <Checkbox checked={!!t.withOpenCase} onChange={(v) => set({ withOpenCase: v })} label="Nur wenn der Anrufer offene Tickets bzw. Vorgänge hat" />
      </div>
    );
  }
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="Nur bei Firma (Domain, optional)">
        <Input value={t.domain ?? ''} onChange={(e) => set({ domain: e.target.value || null })} placeholder="kunde.de" />
      </Field>
      <Field label="Schwere">
        <Select value={t.severity ?? 'crit'} onChange={(e) => set({ severity: e.target.value as 'crit' | 'all' })}>
          <option value="crit">Nur CRIT, DOWN, UNKNOWN</option>
          <option value="all">Auch WARN</option>
        </Select>
      </Field>
    </div>
  );
}

function ActionFields({ action: x, set }: { action: AutomationAction; set: (p: Partial<AutomationAction>) => void }) {
  switch (x.kind) {
    case 'task':
      return (
        <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
          <Input value={x.title} onChange={(e) => set({ title: e.target.value })} placeholder="Titel der Aufgabe" />
          <Select value={x.due} onChange={(e) => set({ due: e.target.value as 'none' | 'today' | 'tomorrow' })}>
            <option value="today">fällig heute</option>
            <option value="tomorrow">fällig morgen</option>
            <option value="none">ohne Fälligkeit</option>
          </Select>
          <Select value={x.importance} onChange={(e) => set({ importance: e.target.value as 'normal' | 'high' })}>
            <option value="normal">normal</option>
            <option value="high">wichtig</option>
          </Select>
        </div>
      );
    case 'chat':
      return <ChatActionFields action={x} set={set} />;
    case 'notify':
      return <Input value={x.title} onChange={(e) => set({ title: e.target.value })} placeholder="Text der Benachrichtigung" />;
    case 'zammad':
      return <ZammadActionFields action={x} set={set} />;
    case 'webhook':
      return (
        <Field hint="Tellr sendet per POST ein JSON mit Auslöser, Beschreibung und allen Platzhalter-Werten.">
          <Input value={x.url} onChange={(e) => set({ url: e.target.value })} placeholder="https://…" />
        </Field>
      );
  }
}

function ChatActionFields({ action: x, set }: { action: Extract<AutomationAction, { kind: 'chat' }>; set: (p: Partial<AutomationAction>) => void }) {
  const { data } = useConversations();
  const me = useMe();
  const users = useUserMap();
  const convs = useMemo(() => (data ?? []).filter((c) => !c.source), [data]);
  return (
    <div className="space-y-2">
      <Select value={x.conversationId} onChange={(e) => set({ conversationId: e.target.value })}>
        <option value="">Unterhaltung wählen …</option>
        {convs.map((c) => (
          <option key={c.id} value={c.id}>
            {conversationTitle(c, me, users)}
          </option>
        ))}
      </Select>
      <Textarea value={x.text} onChange={(e) => set({ text: e.target.value })} className="min-h-16" placeholder="Nachricht" />
    </div>
  );
}

function ZammadActionFields({ action: x, set }: { action: Extract<AutomationAction, { kind: 'zammad' }>; set: (p: Partial<AutomationAction>) => void }) {
  const zammad = useFeature('zammad');
  const meta = useZammadMeta(zammad);
  const groups = meta.data?.groups ?? [];
  // Gruppen stammen aus der gewählten Instanz – dieselbe für das Ticket merken
  const instanceId = useInstanceId('zammad');
  useEffect(() => {
    if (!x.instanceId && instanceId) set({ instanceId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instanceId]);
  useEffect(() => {
    if (!x.groupId && groups[0]) set({ groupId: groups[0].id });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groups.length]);
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      <Field label="Gruppe">
        <Select value={x.groupId || ''} onChange={(e) => set({ groupId: Number(e.target.value) })}>
          {!groups.length && <option value="">{meta.isLoading ? 'Lädt …' : 'Keine Gruppen'}</option>}
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Kunde (Adresse)">
        <Input value={x.customer} onChange={(e) => set({ customer: e.target.value })} placeholder="{{from}} oder kunde@firma.de" />
      </Field>
      <Field label="Titel" className="sm:col-span-2">
        <Input value={x.title} onChange={(e) => set({ title: e.target.value })} />
      </Field>
      {meta.error && <p className="text-xs text-danger sm:col-span-2">{errorMessage(meta.error)}</p>}
      <p className="text-xs text-muted sm:col-span-2">
        Das Ticket entsteht mit deinem Zugriffstoken in der gewählten Zammad-Instanz; die Angaben des Ereignisses stehen als interne Notiz darin.
      </p>
    </div>
  );
}
