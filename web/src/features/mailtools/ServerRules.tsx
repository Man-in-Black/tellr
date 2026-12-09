/**
 * Posteingangsregeln, die bei Microsoft im Postfach liegen (Exchange / Outlook) – je Konto und Postfach anzeigen,
 * ein-/ausschalten, sortieren, bearbeiten und löschen. Sie laufen beim Anbieter, also auch ohne Tellr.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import {
  SERVER_RULE_ACTION_LABELS,
  SERVER_RULE_FLAG_LABELS,
  SERVER_RULE_IMPORTANCE_LABELS,
  SERVER_RULE_LIST_LABELS,
  type AccountInfo,
  type ServerMailRule,
  type ServerRuleActions,
  type ServerRuleFlagField,
  type ServerRuleListField,
  type ServerRuleMailbox,
  type ServerRulePredicates,
} from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { useAccountsWith } from '@/lib/queries';
import { Badge, Button, ColorDot, IconButton, Spinner, Switch, useConfirm } from '@/components/ui';
import { folderLabel } from '@/features/mail/api';
import { useFolders } from '@/features/mail/hooks';
import { deleteServerRule, fetchServerRules, reorderServerRules, serverRuleKeys, setServerRuleEnabled } from './api';
import { ServerRuleEditorDialog } from './ServerRuleEditor';

/** Kontotypen, deren Postfachregeln Tellr kennt */
export const SERVER_RULE_ACCOUNT_TYPES = ['microsoft'];

const LIST_FIELDS = Object.keys(SERVER_RULE_LIST_LABELS) as ServerRuleListField[];
const FLAG_FIELDS = Object.keys(SERVER_RULE_FLAG_LABELS) as ServerRuleFlagField[];

const quoted = (values: string[]) => `„${values.join('“ oder „')}“`;

export function describePredicates(p: ServerRulePredicates): string[] {
  const parts: string[] = [];
  for (const f of LIST_FIELDS) if (p[f]?.length) parts.push(`${SERVER_RULE_LIST_LABELS[f]} ${quoted(p[f]!)}`);
  for (const f of FLAG_FIELDS) if (p[f]) parts.push(SERVER_RULE_FLAG_LABELS[f]);
  if (p.importance) parts.push(`Wichtigkeit ${SERVER_RULE_IMPORTANCE_LABELS[p.importance]}`);
  return parts;
}

function describeActions(a: ServerRuleActions, folderName: (id: string) => string): string[] {
  const parts: string[] = [];
  if (a.moveToFolder) parts.push(`verschieben nach „${folderName(a.moveToFolder)}“`);
  if (a.copyToFolder) parts.push(`kopieren nach „${folderName(a.copyToFolder)}“`);
  if (a.delete) parts.push('löschen');
  if (a.markAsRead) parts.push('als gelesen markieren');
  if (a.markImportance) parts.push(`Wichtigkeit ${SERVER_RULE_IMPORTANCE_LABELS[a.markImportance]}`);
  if (a.assignCategories?.length) parts.push(`Kategorie ${quoted(a.assignCategories)}`);
  if (a.forwardTo?.length) parts.push(`${SERVER_RULE_ACTION_LABELS.forwardTo.toLowerCase()} ${a.forwardTo.join(', ')}`);
  if (a.forwardAsAttachmentTo?.length) parts.push(`als Anlage weiterleiten an ${a.forwardAsAttachmentTo.join(', ')}`);
  if (a.redirectTo?.length) parts.push(`umleiten an ${a.redirectTo.join(', ')}`);
  return parts;
}

export function ServerRulesSection() {
  const accounts = useAccountsWith('mail').filter((a) => SERVER_RULE_ACCOUNT_TYPES.includes(a.type));
  if (!accounts.length) return null;
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-base font-semibold">Regeln im Postfach</h3>
        <p className="text-sm text-muted">
          Diese Regeln liegen bei Microsoft (Exchange / Outlook) und laufen dort auch, wenn Tellr geschlossen ist – es sind dieselben, die Outlook unter
          „Regeln“ zeigt. Sie greifen beim Eingang der Mail, also vor den Tellr-Regeln oben.
        </p>
      </div>
      {accounts.map((a) => (
        <AccountServerRules key={a.id} account={a} showAccount={accounts.length > 1} />
      ))}
    </div>
  );
}

function AccountServerRules({ account, showAccount }: { account: AccountInfo; showAccount: boolean }) {
  const { data, isLoading, error } = useQuery({
    queryKey: serverRuleKeys.account(account.id),
    queryFn: () => fetchServerRules(account.id),
    retry: false,
    staleTime: 60_000,
  });
  const [editing, setEditing] = useState<{ box: ServerRuleMailbox; rule: ServerMailRule | null } | null>(null);

  return (
    <div className="space-y-3">
      {showAccount && (
        <div className="flex items-center gap-2 text-sm font-medium">
          <ColorDot color={account.color} />
          {account.name}
          <span className="font-normal text-muted">{account.email}</span>
        </div>
      )}
      {isLoading ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : error ? (
        <p className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-sm">{errorMessage(error)}</p>
      ) : (
        data?.map((box) => <MailboxRules key={box.id} account={account} box={box} onEdit={(rule) => setEditing({ box, rule })} />)
      )}
      <ServerRuleEditorDialog
        open={editing !== null}
        account={account}
        mailbox={editing?.box ?? null}
        rule={editing?.rule ?? null}
        onClose={() => setEditing(null)}
      />
    </div>
  );
}

function MailboxRules({ account, box, onEdit }: { account: AccountInfo; box: ServerRuleMailbox; onEdit: (rule: ServerMailRule | null) => void }) {
  const qc = useQueryClient();
  const key = serverRuleKeys.account(account.id);
  const { data: folders } = useFolders(account.id);
  const { confirm, dialog } = useConfirm();
  const [busy, setBusy] = useState(false);

  const folderName = (id: string) => {
    const f = folders?.folders.find((x) => x.id === id);
    return f ? folderLabel(f) : folders ? '(Ordner nicht gefunden)' : 'Ordner';
  };

  /** Liste lokal anpassen (sofortige Rückmeldung), Vorgang ausführen, danach neu laden */
  const run = async (p: () => Promise<unknown>, local?: (rules: ServerMailRule[]) => ServerMailRule[]) => {
    if (local)
      qc.setQueryData<ServerRuleMailbox[]>(key, (list) => list?.map((b) => (b.id === box.id ? { ...b, rules: local(b.rules) } : b)));
    setBusy(true);
    try {
      await p();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: key });
    }
  };

  const move = (idx: number, delta: number) => {
    const ids = box.rules.map((r) => r.id);
    const j = idx + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    void run(
      () => reorderServerRules(account.id, box.id, ids),
      (rules) => ids.map((id) => rules.find((r) => r.id === id)!).filter(Boolean),
    );
  };

  return (
    <div className="rounded-lg border border-border bg-surface">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div className="min-w-0 flex-1">
          <span className="font-medium">{box.name}</span>
          {box.name !== box.address && <span className="ml-2 text-xs text-muted">{box.address}</span>}
          {box.shared && (
            <Badge className="ml-2" tone="info">
              freigegeben
            </Badge>
          )}
        </div>
        {busy && <Spinner className="h-4 w-4" />}
        {!box.error && (
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => onEdit(null)}>
            Neue Regel
          </Button>
        )}
      </div>
      {box.error ? (
        <p className="px-3 py-3 text-sm text-muted">{box.error}</p>
      ) : !box.rules.length ? (
        <p className="px-3 py-3 text-sm text-muted">Keine Regeln in diesem Postfach.</p>
      ) : (
        <div className="divide-y divide-border">
          {box.rules.map((r, i) => {
            const conds = describePredicates(r.conditions);
            const except = describePredicates(r.exceptions);
            const acts = describeActions(r.actions, folderName);
            return (
              <div key={r.id} className="flex items-start gap-3 px-3 py-3">
                <div className="pt-0.5">
                  <Switch
                    checked={r.enabled}
                    disabled={r.readOnly}
                    onChange={(v) =>
                      void run(
                        () => setServerRuleEnabled(account.id, box.id, r.id, v),
                        (rules) => rules.map((x) => (x.id === r.id ? { ...x, enabled: v } : x)),
                      )
                    }
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5 font-medium">
                    <span className="truncate">{r.name || '(ohne Namen)'}</span>
                    {r.actions.stopProcessingRules && <Badge>Stopp</Badge>}
                    {r.readOnly && <Badge tone="warning">nur in Outlook änderbar</Badge>}
                    {r.hasError && <Badge tone="danger">fehlerhaft</Badge>}
                  </div>
                  <div className="text-xs text-muted">
                    <span className="text-fg/70">Wenn</span> {conds.length ? conds.join(' und ') : 'jede eingehende Mail'}
                    {except.length > 0 && (
                      <>
                        {' '}
                        <span className="text-fg/70">außer</span> {except.join(' oder ')}
                      </>
                    )}{' '}
                    <span className="text-fg/70">→</span> {acts.length ? acts.join(', ') : '(keine Aktion, die Tellr anzeigen kann)'}
                  </div>
                  {r.other.length > 0 && <div className="mt-0.5 text-xs text-muted">Außerdem: {r.other.join(', ')}</div>}
                </div>
                <div className="flex shrink-0 items-center">
                  <IconButton label="Nach oben" size="icon-sm" disabled={i === 0 || busy} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Nach unten" size="icon-sm" disabled={i === box.rules.length - 1 || busy} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-4 w-4" />
                  </IconButton>
                  <IconButton label={r.readOnly ? 'Nur in Outlook änderbar' : 'Bearbeiten'} size="icon-sm" disabled={r.readOnly} onClick={() => onEdit(r)}>
                    <Pencil className="h-4 w-4" />
                  </IconButton>
                  <IconButton
                    label="Löschen"
                    size="icon-sm"
                    disabled={busy}
                    onClick={async () => {
                      if (await confirm(`Regel „${r.name}“ im Postfach ${box.address} löschen? Sie wird auch in Outlook entfernt.`, { danger: true }))
                        void run(
                          () => deleteServerRule(account.id, box.id, r.id),
                          (rules) => rules.filter((x) => x.id !== r.id),
                        );
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
      {dialog}
    </div>
  );
}
