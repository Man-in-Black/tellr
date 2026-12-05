/**
 * Dialoge der Mail-Werkzeuge, global öffenbar (Tastenkürzel, Kontextmenü, Leseansicht):
 * Wiedervorlage-Zeitpunkt, eigener Zeitpunkt (z. B. fürs Nachfassen) und Regel-Editor.
 * Gerendert vom unsichtbaren Dienst MailToolsDialogs (nur mit aktivem Modul).
 */
import { useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlarmClock } from 'lucide-react';
import type { MailRuleInput, MessageSummary } from '@tellr/shared';
import { Button, Field, Input, Modal, type MenuItem } from '@/components/ui';
import { formatWhen, snoozeMessages, snoozePresets, toLocalInput } from './api';
import { RuleEditorDialog } from './RuleEditor';

type DialogState =
  | { kind: 'snooze'; messages: MessageSummary[] }
  | { kind: 'time'; title: string; confirmLabel: string; initial?: Date; onPick: (d: Date) => void }
  | { kind: 'rule'; prefill?: Partial<MailRuleInput> }
  | null;

let state: DialogState = null;
const listeners = new Set<() => void>();
const set = (s: DialogState) => {
  state = s;
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** Wiedervorlage-Dialog (Vorschläge + eigener Zeitpunkt) für Nachrichten öffnen */
export function openSnoozeDialog(messages: MessageSummary[]) {
  if (messages.length) set({ kind: 'snooze', messages });
}

/** Zeitpunkt wählen (Datum + Uhrzeit) */
export function openTimeDialog(opts: { title: string; confirmLabel?: string; initial?: Date; onPick: (d: Date) => void }) {
  set({ kind: 'time', title: opts.title, confirmLabel: opts.confirmLabel ?? 'Übernehmen', initial: opts.initial, onPick: opts.onPick });
}

/** Regel-Editor (neu, optional vorbelegt – z. B. „Regel aus dieser Mail erstellen“) */
export function openRuleEditor(prefill?: Partial<MailRuleInput>) {
  set({ kind: 'rule', prefill });
}

/** Menüeinträge „Wiedervorlage“: Vorschläge + „Datum wählen …“ */
export function snoozeMenuItems(onPick: (d: Date) => void, customTitle = 'Wiedervorlage'): MenuItem[] {
  return [
    ...snoozePresets().map((p) => ({ label: p.label, hint: formatWhen(p.date), onClick: () => onPick(p.date) })),
    { label: 'Datum und Uhrzeit wählen …', onClick: () => openTimeDialog({ title: customTitle, confirmLabel: 'Wiedervorlegen', onPick }) },
  ];
}

/** Wiedervorlage über die Menüeinträge direkt ausführen */
export function useSnoozeItems(messages: () => MessageSummary[]): MenuItem[] {
  const qc = useQueryClient();
  return snoozeMenuItems((d) => void snoozeMessages(qc, messages(), d));
}

function TimeDialog({ title, confirmLabel, initial, onPick, onClose }: { title: string; confirmLabel: string; initial?: Date; onPick: (d: Date) => void; onClose: () => void }) {
  const [value, setValue] = useState(() => toLocalInput(initial ?? new Date(Date.now() + 24 * 3600_000)));
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime()) && date.getTime() > Date.now() + 30_000;
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={title}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            variant="primary"
            disabled={!valid}
            onClick={() => {
              onPick(date);
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field label="Datum und Uhrzeit" hint={valid ? formatWhen(date) : 'Bitte einen Zeitpunkt in der Zukunft wählen'}>
        <Input type="datetime-local" value={value} min={toLocalInput(new Date())} onChange={(e) => setValue(e.target.value)} autoFocus />
      </Field>
    </Modal>
  );
}

function SnoozeDialog({ messages, onClose }: { messages: MessageSummary[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [custom, setCustom] = useState(false);
  const pick = (d: Date) => {
    void snoozeMessages(qc, messages, d);
    onClose();
  };
  if (custom) return <TimeDialog title="Wiedervorlage" confirmLabel="Wiedervorlegen" onPick={pick} onClose={onClose} />;
  const subject = messages.length === 1 ? messages[0]!.subject || '(ohne Betreff)' : `${messages.length} Nachrichten`;
  return (
    <Modal open onClose={onClose} size="sm" title="Wiedervorlage" description={subject}>
      <div className="space-y-2">
        {snoozePresets().map((p) => (
          <button
            key={p.label}
            type="button"
            onClick={() => pick(p.date)}
            className="flex w-full items-center justify-between rounded-md border border-border px-3 py-2 text-left text-sm hover:bg-hover"
          >
            <span className="flex items-center gap-2">
              <AlarmClock className="h-4 w-4 text-muted" />
              {p.label}
            </span>
            <span className="text-xs text-muted">{formatWhen(p.date)}</span>
          </button>
        ))}
        <button type="button" onClick={() => setCustom(true)} className="w-full rounded-md border border-dashed border-border px-3 py-2 text-left text-sm hover:bg-hover">
          Datum und Uhrzeit wählen …
        </button>
      </div>
    </Modal>
  );
}

/** Unsichtbarer Dienst: rendert den gerade geöffneten Dialog */
export function MailToolsDialogs() {
  const s = useSyncExternalStore(subscribe, () => state);
  const close = () => set(null);
  if (!s) return null;
  if (s.kind === 'snooze') return <SnoozeDialog messages={s.messages} onClose={close} />;
  if (s.kind === 'time') return <TimeDialog title={s.title} confirmLabel={s.confirmLabel} initial={s.initial} onPick={s.onPick} onClose={close} />;
  return <RuleEditorDialog open rule={null} prefill={s.prefill} onClose={close} />;
}
