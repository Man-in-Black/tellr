/**
 * Regel bearbeiten bzw. neu anlegen: Bedingungen (alle/eine), Aktionen, „Weitere Regeln nicht anwenden“.
 */
import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import {
  MAIL_RULE_ACTION_LABELS,
  MAIL_RULE_FIELD_LABELS,
  MAIL_RULE_LIMITS,
  type MailRule,
  type MailRuleAction,
  type MailRuleActionType,
  type MailRuleCondition,
  type MailRuleField,
  type MailRuleInput,
} from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { Button, Checkbox, Field, IconButton, Input, Modal, Select } from '@/components/ui';
import { buildFolderTree, flattenTree, folderLabel } from '@/features/mail/api';
import { useFolders, useMailAccounts } from '@/features/mail/hooks';
import { createRule, toolKeys, updateRule } from './api';

const FIELDS = Object.keys(MAIL_RULE_FIELD_LABELS) as MailRuleField[];
const ACTIONS = Object.keys(MAIL_RULE_ACTION_LABELS) as MailRuleActionType[];

const emptyRule = (): MailRuleInput => ({
  name: '',
  enabled: true,
  matchAll: true,
  conditions: [{ field: 'from', value: '' }],
  actions: [{ type: 'markRead' }],
  stop: false,
  accountId: null,
});

function FolderSelect({ accountId, value, onChange }: { accountId: string; value: string; onChange: (folderId: string, name: string) => void }) {
  const { data } = useFolders(accountId || undefined);
  const nodes = useMemo(() => flattenTree(buildFolderTree(data?.folders ?? [])).filter((n) => n.folder.selectable !== false), [data]);
  return (
    <Select
      value={value}
      onChange={(e) => {
        const n = nodes.find((x) => x.folder.id === e.target.value);
        onChange(e.target.value, n ? folderLabel(n.folder) : '');
      }}
    >
      <option value="">Ordner wählen …</option>
      {nodes.map((n) => (
        <option key={n.folder.id} value={n.folder.id}>
          {'  '.repeat(n.depth)}
          {folderLabel(n.folder)}
        </option>
      ))}
      {value && !nodes.some((n) => n.folder.id === value) && <option value={value}>(Ordner nicht gefunden)</option>}
    </Select>
  );
}

export function RuleEditorDialog({
  open,
  rule,
  prefill,
  onClose,
}: {
  open: boolean;
  /** null = neue Regel */
  rule: MailRule | null;
  prefill?: Partial<MailRuleInput>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const accounts = useMailAccounts();
  const localTasks = useFeature('localTasks');
  const [draft, setDraft] = useState<MailRuleInput>(emptyRule);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (rule) setDraft({ name: rule.name, enabled: rule.enabled, matchAll: rule.matchAll, conditions: rule.conditions, actions: rule.actions, stop: rule.stop, accountId: rule.accountId });
    else setDraft({ ...emptyRule(), ...prefill });
  }, [open, rule, prefill]);

  const patch = (p: Partial<MailRuleInput>) => setDraft((d) => ({ ...d, ...p }));
  const setCondition = (i: number, c: MailRuleCondition) => patch({ conditions: draft.conditions.map((x, j) => (j === i ? c : x)) });
  const setAction = (i: number, a: MailRuleAction) => patch({ actions: draft.actions.map((x, j) => (j === i ? a : x)) });

  const newAction = (type: MailRuleActionType): MailRuleAction =>
    type === 'move' ? { type: 'move', accountId: draft.accountId || accounts[0]?.id || '', folderId: '' } : ({ type } as MailRuleAction);

  const problems: string[] = [];
  if (!draft.name.trim()) problems.push('Name fehlt');
  if (draft.conditions.some((c) => c.field !== 'hasAttachment' && !c.value?.trim())) problems.push('Bei einer Bedingung fehlt der Wert');
  if (draft.actions.some((a) => a.type === 'move' && (!a.accountId || !a.folderId))) problems.push('Zielordner fehlt');
  const types = draft.actions.map((a) => a.type);
  if (types.includes('notify') && types.includes('silence')) problems.push('„Benachrichtigen“ und „Nicht benachrichtigen“ schließen sich aus');
  if (types.filter((t) => t === 'move').length > 1) problems.push('Nur eine Verschiebe-Aktion je Regel');
  if (!draft.conditions.length) problems.push('Mindestens eine Bedingung');
  if (!draft.actions.length) problems.push('Mindestens eine Aktion');

  const save = async () => {
    setSaving(true);
    try {
      const input: MailRuleInput = { ...draft, name: draft.name.trim(), conditions: draft.conditions.map((c) => ({ ...c, value: c.value?.trim() })) };
      if (rule) await updateRule(rule.id, input);
      else await createRule(input);
      toast.success(rule ? 'Regel gespeichert' : 'Regel angelegt');
      void qc.invalidateQueries({ queryKey: toolKeys.rules });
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
      title={rule ? 'Regel bearbeiten' : 'Neue Regel'}
      description={draft.accountId ? 'Gilt für neue Mails im Posteingang des gewählten Kontos.' : 'Gilt für neue Mails im Posteingang aller Konten.'}
      footer={
        <>
          {problems.length > 0 && <span className="mr-auto self-center text-xs text-muted">{problems[0]}</span>}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={saving} disabled={problems.length > 0} onClick={() => void save()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Name">
          <Input value={draft.name} maxLength={200} onChange={(e) => patch({ name: e.target.value })} placeholder="z. B. Rechnungen ablegen" autoFocus />
        </Field>

        {(accounts.length > 1 || draft.accountId) && (
          <Field label="Gilt für">
            <Select
              value={draft.accountId ?? ''}
              onChange={(e) => {
                const accountId = e.target.value || null;
                // Verschiebe-Ziel auf das gewählte Konto umstellen – in anderen Konten würde es nie greifen
                const actions = accountId
                  ? draft.actions.map((a): MailRuleAction => (a.type === 'move' && a.accountId !== accountId ? { type: 'move', accountId, folderId: '' } : a))
                  : draft.actions;
                patch({ accountId, actions });
              }}
            >
              <option value="">Alle Konten</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.email})
                </option>
              ))}
              {draft.accountId && !accounts.some((a) => a.id === draft.accountId) && <option value={draft.accountId}>(Konto nicht mehr vorhanden)</option>}
            </Select>
          </Field>
        )}

        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-medium">Wenn</span>
            <Select className="w-auto!" value={draft.matchAll ? 'all' : 'any'} onChange={(e) => patch({ matchAll: e.target.value === 'all' })}>
              <option value="all">alle Bedingungen zutreffen</option>
              <option value="any">eine der Bedingungen zutrifft</option>
            </Select>
          </div>
          <div className="space-y-2">
            {draft.conditions.map((c, i) => (
              <div key={i} className="flex items-center gap-2">
                <Select
                  className="w-48! shrink-0"
                  value={c.field}
                  onChange={(e) => {
                    const field = e.target.value as MailRuleField;
                    setCondition(i, { field, value: field === 'account' ? (accounts[0]?.id ?? '') : field === 'hasAttachment' ? undefined : c.field === 'account' ? '' : c.value });
                  }}
                >
                  {FIELDS.map((f) => (
                    <option key={f} value={f}>
                      {MAIL_RULE_FIELD_LABELS[f]}
                    </option>
                  ))}
                </Select>
                <div className="min-w-0 flex-1">
                {c.field === 'account' ? (
                  <Select value={c.value ?? ''} onChange={(e) => setCondition(i, { ...c, value: e.target.value })}>
                    {accounts.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.name} ({a.email})
                      </option>
                    ))}
                    {c.value && !accounts.some((a) => a.id === c.value) && <option value={c.value}>(Konto nicht mehr vorhanden)</option>}
                  </Select>
                ) : c.field === 'hasAttachment' ? (
                  <span className="block text-sm text-muted">Nachricht hat mindestens einen Anhang</span>
                ) : (
                  <Input
                    value={c.value ?? ''}
                    maxLength={MAIL_RULE_LIMITS.value}
                    onChange={(e) => setCondition(i, { ...c, value: e.target.value })}
                    placeholder={c.field === 'subject' ? 'Text im Betreff' : 'Name oder Adresse, z. B. @firma.de'}
                  />
                )}
                </div>
                <IconButton label="Bedingung entfernen" size="icon-sm" disabled={draft.conditions.length <= 1} onClick={() => patch({ conditions: draft.conditions.filter((_, j) => j !== i) })}>
                  <X className="h-4 w-4" />
                </IconButton>
              </div>
            ))}
          </div>
          {draft.conditions.length < MAIL_RULE_LIMITS.conditions && (
            <Button size="sm" variant="ghost" className="mt-1" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => patch({ conditions: [...draft.conditions, { field: 'subject', value: '' }] })}>
              Bedingung
            </Button>
          )}
        </div>

        <div>
          <div className="mb-2 text-sm font-medium">Dann</div>
          <div className="space-y-2">
            {draft.actions.map((a, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2">
                <Select className="w-56! shrink-0" value={a.type} onChange={(e) => setAction(i, newAction(e.target.value as MailRuleActionType))}>
                  {ACTIONS.filter((t) => t !== 'task' || localTasks || a.type === 'task').map((t) => (
                    <option key={t} value={t}>
                      {MAIL_RULE_ACTION_LABELS[t]}
                    </option>
                  ))}
                </Select>
                {a.type === 'move' && (
                  <>
                    {accounts.length > 1 && !draft.accountId && (
                      <Select className="w-48!" value={a.accountId} onChange={(e) => setAction(i, { type: 'move', accountId: e.target.value, folderId: '' })}>
                        {accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            {acc.name}
                          </option>
                        ))}
                      </Select>
                    )}
                    <div className="min-w-48 flex-1">
                      <FolderSelect accountId={a.accountId} value={a.folderId} onChange={(folderId, folderName) => setAction(i, { ...a, folderId, folderName })} />
                    </div>
                  </>
                )}
                {a.type === 'task' && <span className="text-xs text-muted">in der Liste „E-Mail“</span>}
                <span className="flex-1" />
                <IconButton label="Aktion entfernen" size="icon-sm" disabled={draft.actions.length <= 1} onClick={() => patch({ actions: draft.actions.filter((_, j) => j !== i) })}>
                  <X className="h-4 w-4" />
                </IconButton>
              </div>
            ))}
          </div>
          {draft.actions.length < MAIL_RULE_LIMITS.actions && (
            <Button size="sm" variant="ghost" className="mt-1" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => patch({ actions: [...draft.actions, newAction('flag')] })}>
              Aktion
            </Button>
          )}
          {draft.actions.some((a) => a.type === 'move') && (
            <p className="mt-1 text-xs text-muted">Verschoben wird nur innerhalb des gewählten Kontos – Mails anderer Konten bleiben, wo sie sind.</p>
          )}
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
