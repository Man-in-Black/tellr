/**
 * Postfachregel (Exchange) bearbeiten bzw. neu anlegen: Bedingungen, Ausnahmen, Aktionen. Mehrere Werte je Zeile
 * werden mit „;“ getrennt (Adressen auch mit „,“) – Microsoft wertet sie als „einer davon“. Teile, die Tellr nicht
 * abbildet, zeigt der Dialog nur an; der Server übernimmt sie beim Speichern aus der bisherigen Regel.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import {
  SERVER_RULE_ACTION_LABELS,
  SERVER_RULE_ADDRESS_FIELDS,
  SERVER_RULE_FLAG_LABELS,
  SERVER_RULE_IMPORTANCE_LABELS,
  SERVER_RULE_LIMITS,
  SERVER_RULE_LIST_LABELS,
  type AccountInfo,
  type ServerMailRule,
  type ServerMailRuleInput,
  type ServerRuleActionType,
  type ServerRuleActions,
  type ServerRuleFlagField,
  type ServerRuleImportance,
  type ServerRuleListField,
  type ServerRuleMailbox,
  type ServerRulePredicates,
} from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { Button, Checkbox, Field, IconButton, Input, Modal, Select } from '@/components/ui';
import { buildFolderTree, flattenTree, folderLabel } from '@/features/mail/api';
import { useFolders } from '@/features/mail/hooks';
import { saveServerRule, serverRuleKeys } from './api';

type PredicateField = ServerRuleListField | ServerRuleFlagField | 'importance';

interface PredicateRow {
  field: PredicateField;
  text: string;
  importance: ServerRuleImportance;
}

interface ActionRow {
  type: ServerRuleActionType;
  text: string;
  folderId: string;
  importance: ServerRuleImportance;
}

interface Draft {
  name: string;
  enabled: boolean;
  stop: boolean;
  conditions: PredicateRow[];
  exceptions: PredicateRow[];
  actions: ActionRow[];
}

const LIST_FIELDS = Object.keys(SERVER_RULE_LIST_LABELS) as ServerRuleListField[];
const FLAG_FIELDS = Object.keys(SERVER_RULE_FLAG_LABELS) as ServerRuleFlagField[];
const PREDICATE_FIELDS: PredicateField[] = [...LIST_FIELDS, ...FLAG_FIELDS, 'importance'];
const ACTION_TYPES = Object.keys(SERVER_RULE_ACTION_LABELS) as ServerRuleActionType[];
const IMPORTANCES = Object.keys(SERVER_RULE_IMPORTANCE_LABELS) as ServerRuleImportance[];

const predicateLabel = (f: PredicateField) =>
  f === 'importance' ? 'Wichtigkeit ist' : f in SERVER_RULE_LIST_LABELS ? SERVER_RULE_LIST_LABELS[f as ServerRuleListField] : SERVER_RULE_FLAG_LABELS[f as ServerRuleFlagField];

const isList = (f: string): f is ServerRuleListField => f in SERVER_RULE_LIST_LABELS;
const isFlag = (f: string): f is ServerRuleFlagField => f in SERVER_RULE_FLAG_LABELS;
const isAddress = (f: string) => SERVER_RULE_ADDRESS_FIELDS.includes(f);
const TEXT_ACTIONS: ServerRuleActionType[] = ['assignCategories', 'forwardTo', 'forwardAsAttachmentTo', 'redirectTo'];
const FOLDER_ACTIONS: ServerRuleActionType[] = ['moveToFolder', 'copyToFolder'];

/** Eingabe → Werte: „;“ und Zeilenumbruch trennen immer, bei Adressen auch „,“ */
const splitValues = (text: string, address: boolean) =>
  text
    .split(address ? /[;,\n]/ : /[;\n]/)
    .map((v) => v.trim())
    .filter(Boolean);

const ADDRESS_RE = /^[^\s@]+@[^\s@]+$/;

function toRows(p: ServerRulePredicates): PredicateRow[] {
  const rows: PredicateRow[] = [];
  for (const f of LIST_FIELDS) if (p[f]?.length) rows.push({ field: f, text: p[f]!.join('; '), importance: 'high' });
  for (const f of FLAG_FIELDS) if (p[f]) rows.push({ field: f, text: '', importance: 'high' });
  if (p.importance) rows.push({ field: 'importance', text: '', importance: p.importance });
  return rows;
}

function fromRows(rows: PredicateRow[]): ServerRulePredicates {
  const out: ServerRulePredicates = {};
  for (const r of rows) {
    if (isList(r.field)) out[r.field] = splitValues(r.text, isAddress(r.field));
    else if (isFlag(r.field)) out[r.field] = true;
    else out.importance = r.importance;
  }
  return out;
}

function toActionRows(a: ServerRuleActions): ActionRow[] {
  const row = (type: ServerRuleActionType, p: Partial<ActionRow> = {}): ActionRow => ({ type, text: '', folderId: '', importance: 'high', ...p });
  const rows: ActionRow[] = [];
  if (a.moveToFolder) rows.push(row('moveToFolder', { folderId: a.moveToFolder }));
  if (a.copyToFolder) rows.push(row('copyToFolder', { folderId: a.copyToFolder }));
  if (a.delete) rows.push(row('delete'));
  if (a.markAsRead) rows.push(row('markAsRead'));
  if (a.markImportance) rows.push(row('markImportance', { importance: a.markImportance }));
  for (const t of TEXT_ACTIONS) {
    const v = a[t as 'assignCategories'];
    if (v?.length) rows.push(row(t, { text: v.join('; ') }));
  }
  return rows;
}

function fromActionRows(rows: ActionRow[], stop: boolean): ServerRuleActions {
  const out: ServerRuleActions = {};
  for (const r of rows) {
    if (r.type === 'moveToFolder' || r.type === 'copyToFolder') out[r.type] = r.folderId;
    else if (r.type === 'delete' || r.type === 'markAsRead') out[r.type] = true;
    else if (r.type === 'markImportance') out.markImportance = r.importance;
    else out[r.type] = splitValues(r.text, isAddress(r.type));
  }
  if (stop) out.stopProcessingRules = true;
  return out;
}

const emptyDraft = (): Draft => ({
  name: '',
  enabled: true,
  stop: false,
  conditions: [{ field: 'fromAddresses', text: '', importance: 'high' }],
  exceptions: [],
  actions: [{ type: 'moveToFolder', text: '', folderId: '', importance: 'high' }],
});

/** Probleme einer Werte-Zeile (leer, zu viele/lange Werte, ungültige Adresse) */
function valueProblem(field: string, text: string): string | null {
  const values = splitValues(text, isAddress(field));
  if (!values.length) return 'Bei einer Zeile fehlt der Wert';
  if (values.length > SERVER_RULE_LIMITS.values) return `Höchstens ${SERVER_RULE_LIMITS.values} Werte je Zeile`;
  if (values.some((v) => v.length > SERVER_RULE_LIMITS.value)) return `Ein Wert ist länger als ${SERVER_RULE_LIMITS.value} Zeichen`;
  if (isAddress(field)) {
    const bad = values.find((v) => !ADDRESS_RE.test(v));
    if (bad) return `„${bad}“ ist keine E-Mail-Adresse`;
  }
  return null;
}

function MailboxFolderSelect({ accountId, mailboxId, value, onChange }: { accountId: string; mailboxId: string; value: string; onChange: (id: string) => void }) {
  const { data } = useFolders(accountId);
  const nodes = useMemo(
    () => flattenTree(buildFolderTree((data?.folders ?? []).filter((f) => (f.mailboxId ?? 'me') === mailboxId))).filter((n) => n.folder.selectable !== false),
    [data, mailboxId],
  );
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Ordner wählen …</option>
      {nodes.map((n) => (
        <option key={n.folder.id} value={n.folder.id}>
          {'  '.repeat(n.depth)}
          {folderLabel(n.folder)}
        </option>
      ))}
      {value && data && !nodes.some((n) => n.folder.id === value) && <option value={value}>(Ordner nicht gefunden)</option>}
    </Select>
  );
}

function PredicateRows({ rows, onChange, addLabel }: { rows: PredicateRow[]; onChange: (rows: PredicateRow[]) => void; addLabel: string }) {
  const used = new Set(rows.map((r) => r.field));
  const set = (i: number, r: PredicateRow) => onChange(rows.map((x, j) => (j === i ? r : x)));
  const nextField = PREDICATE_FIELDS.find((f) => !used.has(f));
  return (
    <>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <Select className="w-52! shrink-0" value={r.field} onChange={(e) => set(i, { ...r, field: e.target.value as PredicateField })}>
              {PREDICATE_FIELDS.filter((f) => f === r.field || !used.has(f)).map((f) => (
                <option key={f} value={f}>
                  {predicateLabel(f)}
                </option>
              ))}
            </Select>
            <div className="min-w-0 flex-1">
              {isList(r.field) ? (
                <Input
                  value={r.text}
                  onChange={(e) => set(i, { ...r, text: e.target.value })}
                  placeholder={isAddress(r.field) ? 'name@firma.de; zweite@firma.de' : 'Text; weiterer Text'}
                />
              ) : r.field === 'importance' ? (
                <Select value={r.importance} onChange={(e) => set(i, { ...r, importance: e.target.value as ServerRuleImportance })}>
                  {IMPORTANCES.map((v) => (
                    <option key={v} value={v}>
                      {SERVER_RULE_IMPORTANCE_LABELS[v]}
                    </option>
                  ))}
                </Select>
              ) : (
                <span className="block text-sm text-muted">trifft zu, wenn ja</span>
              )}
            </div>
            <IconButton label="Zeile entfernen" size="icon-sm" onClick={() => onChange(rows.filter((_, j) => j !== i))}>
              <X className="h-4 w-4" />
            </IconButton>
          </div>
        ))}
      </div>
      {nextField && (
        <Button size="sm" variant="ghost" className="mt-1" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => onChange([...rows, { field: nextField, text: '', importance: 'high' }])}>
          {addLabel}
        </Button>
      )}
    </>
  );
}

export function ServerRuleEditorDialog({
  open,
  account,
  mailbox,
  rule,
  onClose,
}: {
  open: boolean;
  account: AccountInfo;
  mailbox: ServerRuleMailbox | null;
  /** null = neue Regel */
  rule: ServerMailRule | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>(emptyDraft);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setDraft(
      rule
        ? {
            name: rule.name,
            enabled: rule.enabled,
            stop: !!rule.actions.stopProcessingRules,
            conditions: toRows(rule.conditions),
            exceptions: toRows(rule.exceptions),
            actions: toActionRows(rule.actions),
          }
        : emptyDraft(),
    );
  }, [open, rule]);

  const patch = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const setAction = (i: number, a: ActionRow) => patch({ actions: draft.actions.map((x, j) => (j === i ? a : x)) });
  const usedActions = new Set(draft.actions.map((a) => a.type));
  const nextAction = ACTION_TYPES.find((t) => !usedActions.has(t));

  const problems: string[] = [];
  if (!draft.name.trim()) problems.push('Name fehlt');
  for (const r of [...draft.conditions, ...draft.exceptions]) {
    const p = isList(r.field) ? valueProblem(r.field, r.text) : null;
    if (p) problems.push(p);
  }
  for (const a of draft.actions) {
    if (FOLDER_ACTIONS.includes(a.type) && !a.folderId) problems.push('Zielordner fehlt');
    const p = TEXT_ACTIONS.includes(a.type) ? valueProblem(a.type, a.text) : null;
    if (p) problems.push(p);
  }
  if (!draft.actions.length) problems.push('Mindestens eine Aktion');

  const forwards = draft.actions.some((a) => a.type === 'forwardTo' || a.type === 'forwardAsAttachmentTo' || a.type === 'redirectTo');

  const save = async () => {
    if (!mailbox) return;
    setSaving(true);
    try {
      const input: ServerMailRuleInput = {
        name: draft.name.trim(),
        enabled: draft.enabled,
        conditions: fromRows(draft.conditions),
        exceptions: fromRows(draft.exceptions),
        actions: fromActionRows(draft.actions, draft.stop),
      };
      await saveServerRule(account.id, mailbox.id, rule?.id ?? null, input);
      toast.success(rule ? 'Regel im Postfach gespeichert' : 'Regel im Postfach angelegt');
      void qc.invalidateQueries({ queryKey: serverRuleKeys.account(account.id) });
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={rule ? 'Postfachregel bearbeiten' : 'Neue Postfachregel'}
      description={mailbox ? `Wird bei Microsoft im Postfach ${mailbox.address} gespeichert und gilt für neue Mails im Posteingang.` : undefined}
      footer={
        <>
          {problems.length > 0 && <span className="mr-auto self-center text-xs text-muted">{problems[0]}</span>}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={saving} disabled={problems.length > 0 || !mailbox} onClick={() => void save()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Name">
          <Input value={draft.name} maxLength={SERVER_RULE_LIMITS.name} onChange={(e) => patch({ name: e.target.value })} placeholder="z. B. Rechnungen ablegen" autoFocus />
        </Field>

        {rule && rule.other.length > 0 && (
          <p className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-muted">
            Diese Teile der Regel kann Tellr nicht bearbeiten; sie bleiben beim Speichern unverändert: {rule.other.join(', ')}.
          </p>
        )}

        <div>
          <div className="mb-2 text-sm font-medium">Wenn alle Bedingungen zutreffen</div>
          <PredicateRows rows={draft.conditions} onChange={(conditions) => patch({ conditions })} addLabel="Bedingung" />
          {!draft.conditions.length && <p className="mt-1 text-xs text-warning">Ohne Bedingung gilt die Regel für jede eingehende Mail.</p>}
          <p className="mt-1 text-xs text-muted">Mehrere Werte in einer Zeile mit „;“ trennen – einer davon genügt.</p>
        </div>

        <div>
          <div className="mb-2 text-sm font-medium">Außer wenn eine davon zutrifft</div>
          <PredicateRows rows={draft.exceptions} onChange={(exceptions) => patch({ exceptions })} addLabel="Ausnahme" />
        </div>

        <div>
          <div className="mb-2 text-sm font-medium">Dann</div>
          <div className="space-y-2">
            {draft.actions.map((a, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select
                  className="w-56! shrink-0"
                  value={a.type}
                  onChange={(e) => setAction(i, { type: e.target.value as ServerRuleActionType, text: '', folderId: '', importance: 'high' })}
                >
                  {ACTION_TYPES.filter((t) => t === a.type || !usedActions.has(t)).map((t) => (
                    <option key={t} value={t}>
                      {SERVER_RULE_ACTION_LABELS[t]}
                    </option>
                  ))}
                </Select>
                <div className="min-w-48 flex-1">
                  {FOLDER_ACTIONS.includes(a.type) && mailbox ? (
                    <MailboxFolderSelect accountId={account.id} mailboxId={mailbox.id} value={a.folderId} onChange={(folderId) => setAction(i, { ...a, folderId })} />
                  ) : a.type === 'markImportance' ? (
                    <Select value={a.importance} onChange={(e) => setAction(i, { ...a, importance: e.target.value as ServerRuleImportance })}>
                      {IMPORTANCES.map((v) => (
                        <option key={v} value={v}>
                          {SERVER_RULE_IMPORTANCE_LABELS[v]}
                        </option>
                      ))}
                    </Select>
                  ) : TEXT_ACTIONS.includes(a.type) ? (
                    <Input
                      value={a.text}
                      onChange={(e) => setAction(i, { ...a, text: e.target.value })}
                      placeholder={a.type === 'assignCategories' ? 'Kategorie; weitere Kategorie' : 'name@firma.de; zweite@firma.de'}
                    />
                  ) : a.type === 'delete' ? (
                    <span className="block text-sm text-muted">in „Gelöschte Elemente“</span>
                  ) : null}
                </div>
                <IconButton label="Aktion entfernen" size="icon-sm" disabled={draft.actions.length <= 1} onClick={() => patch({ actions: draft.actions.filter((_, j) => j !== i) })}>
                  <X className="h-4 w-4" />
                </IconButton>
              </div>
            ))}
          </div>
          {nextAction && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1"
              icon={<Plus className="h-3.5 w-3.5" />}
              onClick={() => patch({ actions: [...draft.actions, { type: nextAction, text: '', folderId: '', importance: 'high' }] })}
            >
              Aktion
            </Button>
          )}
          {forwards && <p className="mt-1 text-xs text-muted">Weiterleitungen nach außen kann die Exchange-Verwaltung sperren – dann lehnt Microsoft die Regel ab.</p>}
        </div>

        <div className="space-y-2">
          <div>
            <Checkbox checked={draft.stop} onChange={(v) => patch({ stop: v })} label="Weitere Regeln nicht anwenden, wenn diese zutrifft" />
          </div>
          <div>
            <Checkbox checked={draft.enabled} onChange={(v) => patch({ enabled: v })} label="Regel aktiv" />
          </div>
        </div>
      </div>
    </Modal>
  );
}
