/**
 * Einstellungsseite „Regeln“: eigene Mailregeln anlegen, sortieren, ein-/ausschalten und auf den
 * Posteingang anwenden – darunter die Regeln, die bei Microsoft im Postfach liegen (ServerRules.tsx).
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, ListFilter, MailMinus, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import { MAIL_RULE_ACTION_LABELS, MAIL_RULE_FIELD_LABELS, type MailRule } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { useAccountMap } from '@/lib/queries';
import { Button, EmptyState, IconButton, Spinner, Switch, useConfirm } from '@/components/ui';
import { applyRules, deleteRule, fetchRules, reorderRules, setRuleEnabled, toolKeys } from './api';
import { RuleEditorDialog } from './RuleEditor';
import { ServerRulesSection } from './ServerRules';

function useRuleSummary() {
  const accounts = useAccountMap();
  return (r: MailRule) => {
    const scope = r.accountId ? (accounts.get(r.accountId)?.name ?? '(Konto nicht mehr vorhanden)') : null;
    const conds = r.conditions
      .map((c) =>
        c.field === 'hasAttachment'
          ? 'hat Anhang'
          : c.field === 'account'
            ? `Konto ${accounts.get(c.value ?? '')?.name ?? '(unbekannt)'}`
            : `${MAIL_RULE_FIELD_LABELS[c.field]} „${c.value}“`,
      )
      .join(r.matchAll ? ' und ' : ' oder ');
    const acts = r.actions
      .map((a) => (a.type === 'move' ? `verschieben nach „${a.folderName || 'Ordner'}“${accounts.size > 1 ? ` (${accounts.get(a.accountId)?.name ?? '?'})` : ''}` : MAIL_RULE_ACTION_LABELS[a.type]))
      .join(', ');
    return { conds, acts, scope };
  };
}

export function RulesSettings() {
  const qc = useQueryClient();
  const { data: rules, isLoading } = useQuery({ queryKey: toolKeys.rules, queryFn: fetchRules });
  const [editing, setEditing] = useState<MailRule | 'new' | null>(null);
  const [applying, setApplying] = useState<string | null>(null);
  const summary = useRuleSummary();
  const { confirm, dialog } = useConfirm();
  const refresh = () => void qc.invalidateQueries({ queryKey: toolKeys.rules });

  const run = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      refresh();
    }
  };

  const move = (idx: number, delta: number) => {
    if (!rules) return;
    const ids = rules.map((r) => r.id);
    const j = idx + delta;
    if (j < 0 || j >= ids.length) return;
    [ids[idx], ids[j]] = [ids[j]!, ids[idx]!];
    qc.setQueryData<MailRule[]>(toolKeys.rules, ids.map((id) => rules.find((r) => r.id === id)!));
    void run(reorderRules(ids));
  };

  const apply = async (rule?: MailRule) => {
    if (!(await confirm(rule ? `Regel „${rule.name}“ jetzt auf die neuesten 100 Mails im Posteingang jedes Kontos anwenden?` : 'Alle aktiven Regeln jetzt auf die neuesten 100 Mails im Posteingang jedes Kontos anwenden?')))
      return;
    setApplying(rule?.id ?? 'all');
    try {
      const r = await applyRules(rule?.id);
      toast.success(`${r.checked} Mails geprüft, ${r.matched} betroffen${r.errors ? `, ${r.errors} Fehler` : ''}`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setApplying(null);
    }
  };

  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-lg font-semibold">Regeln</h2>
        <p className="text-sm text-muted">
          Regeln werden auf neue Mails im Posteingang angewendet – unabhängig vom Anbieter (Microsoft, Gmail, IMAP), solange Tellr läuft. Sie greifen von oben
          nach unten; „Weitere Regeln nicht anwenden“ beendet die Prüfung. Eine Regel lässt sich auch direkt aus einer Mail erstellen (Leseansicht, Wecker-Symbol).
        </p>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setEditing('new')}>
          Neue Regel
        </Button>
        <Button icon={<Play className="h-4 w-4" />} disabled={!rules?.some((r) => r.enabled)} loading={applying === 'all'} onClick={() => void apply()}>
          Jetzt auf Posteingang anwenden
        </Button>
        <span className="flex-1" />
        <Link to="/mail/newsletters" className="inline-flex items-center gap-1.5 self-center text-sm text-primary hover:underline">
          <MailMinus className="h-4 w-4" /> Newsletter aufräumen
        </Link>
      </div>

      {isLoading ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : !rules?.length ? (
        <EmptyState icon={<ListFilter />} title="Noch keine Regeln">
          Mit Regeln lassen sich z. B. Rechnungen automatisch in einen Ordner verschieben, Newsletter als gelesen markieren oder wichtige Absender immer melden.
        </EmptyState>
      ) : (
        <div className="divide-y divide-border rounded-lg border border-border bg-surface">
          {rules.map((r, i) => {
            const s = summary(r);
            return (
              <div key={r.id} className="flex items-start gap-3 px-3 py-3">
                <div className="pt-0.5">
                  <Switch checked={r.enabled} onChange={(v) => void run(setRuleEnabled(r.id, v))} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">
                    {r.name}
                    {r.stop && <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[11px] font-normal text-muted">Stopp</span>}
                  </div>
                  <div className="text-xs text-muted">
                    {s.scope && <span className="text-fg/70">Nur {s.scope} · </span>}
                    <span className="text-fg/70">{s.scope ? 'wenn' : 'Wenn'}</span> {s.conds} <span className="text-fg/70">→</span> {s.acts}
                  </div>
                </div>
                <div className="flex shrink-0 items-center">
                  <IconButton label="Nach oben" size="icon-sm" disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Nach unten" size="icon-sm" disabled={i === rules.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown className="h-4 w-4" />
                  </IconButton>
                  <IconButton label="Jetzt auf Posteingang anwenden" size="icon-sm" disabled={applying !== null} onClick={() => void apply(r)}>
                    {applying === r.id ? <Spinner className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  </IconButton>
                  <IconButton label="Bearbeiten" size="icon-sm" onClick={() => setEditing(r)}>
                    <Pencil className="h-4 w-4" />
                  </IconButton>
                  <IconButton
                    label="Löschen"
                    size="icon-sm"
                    onClick={async () => {
                      if (await confirm(`Regel „${r.name}“ löschen?`, { danger: true })) void run(deleteRule(r.id));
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

      <ServerRulesSection />

      <RuleEditorDialog open={editing !== null} rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      {dialog}
    </div>
  );
}
