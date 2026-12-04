/**
 * Aufgaben aus E-Mails (Bausteine in linked-tasks): Vorlagen „Rückruf“, „Antworten“, „Nachfassen“, „Erledigen“ per
 * Klick in der Nachrichtenansicht, eigene Tellr-Liste „E-Mail“. Offene Tellr-Aufgaben erscheinen über der Mail,
 * als Hinweis in der Mailliste und im Abschnitt „Aufgaben“ der Seitenleiste und lassen sich dort abhaken.
 */
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, ListPlus, ListTodo, Mail } from 'lucide-react';
import type { MessageDetail, MessageSummary, Task, TaskMailRef } from '@tellr/shared';
import { Dropdown, IconButton, type MenuItem } from '@/components/ui';
import type { MessageExtensionProps } from '@/features/mail/extension-types';
import { messageUrl } from '@/features/mail/links';
import { cleanSubject, mailSource, type MailSource } from '@/features/mail/mail-source';
import { cn } from '@/lib/utils';
import { LOCAL_SOURCE_ID, toDueValue } from './api';
import { LinkedTaskDialog, NO_TASKS, TASK_PRESETS, TaskLine, TasksBar, createLinkedTask, shortText, useLinkedTasks, type BuildInput, type TaskPreset } from './linked-tasks';

/** Schlüssel einer Mail für die Zuordnung (Ordner kann sich durch Verschieben ändern, die ID je nach Anbieter auch) */
export const mailTaskKey = (accountId: string, messageId: string) => `${accountId}|${messageId}`;

function senderName(m: MessageSummary): string {
  return m.from?.name?.trim() || m.from?.address || 'Absender';
}

function presetTitle(id: TaskPreset, m: MessageSummary, src: MailSource): string {
  const subject = shortText(cleanSubject(src.subject), 80);
  if (id === 'callback') return `Rückruf: ${senderName(m)}`;
  if (id === 'reply') return `Antworten: ${subject}`;
  if (id === 'followup') return `Nachfassen: ${subject}`;
  return subject;
}

const builder =
  (src: MailSource): BuildInput =>
  (list, o) => {
    const isLocal = list.accountId === LOCAL_SOURCE_ID;
    const parts = [o.notes.trim()];
    // Andere Anbieter kennen den Mail-Verweis nicht – dann als Link in die Notizen
    if (!isLocal) parts.push(`E-Mail: ${src.subject}${src.fromLabel ? ` (von ${src.fromLabel})` : ''}\n${src.url}`);
    return {
      title: o.title.trim() || src.subject,
      notes: parts.filter(Boolean).join('\n\n'),
      due: toDueValue(o.due || null),
      importance: o.important ? 'high' : 'normal',
      ...(isLocal ? { mailRef: src.ref } : {}),
    };
  };

/* ───────────── Nachrichtenansicht: Knopf „Aufgabe“ ───────────── */

export function MailTaskAction({ accountId, folderId, message }: MessageExtensionProps) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<TaskPreset | null>(null);
  const src = useMemo(() => mailSource(accountId, folderId, message), [accountId, folderId, message]);
  const quick = (preset: TaskPreset) =>
    void createLinkedTask(qc, 'mail', preset, { title: presetTitle(preset, message, src), notes: '', build: builder(src) }, () => navigate('/tasks'));
  return (
    <>
      <Dropdown
        align="right"
        trigger={
          <IconButton label="Aufgabe erstellen" size="icon-sm">
            <ListPlus className="h-4 w-4" />
          </IconButton>
        }
        items={[
          ...TASK_PRESETS.map((p) => ({ label: `${p.label} (${p.hint})`, icon: p.icon, onClick: () => quick(p.id) })),
          { divider: true, label: '' },
          { label: 'Weitere Optionen …', icon: <ListPlus />, onClick: () => setDialog('todo') },
        ]}
      />
      {dialog && <MailTaskDialog message={message} src={src} initialPreset={dialog} onClose={() => setDialog(null)} onShow={() => navigate('/tasks')} />}
    </>
  );
}

function MailTaskDialog({ message, src, initialPreset, onClose, onShow }: { message: MessageSummary; src: MailSource; initialPreset: TaskPreset; onClose(): void; onShow(): void }) {
  return (
    <LinkedTaskDialog
      kind="mail"
      heading="Aufgabe aus E-Mail"
      initialPreset={initialPreset}
      presetTitle={(id) => presetTitle(id, message, src)}
      appendText={{ label: 'Text der E-Mail in die Notizen übernehmen', text: () => src.excerpt(4000) }}
      build={builder(src)}
      onClose={onClose}
      onShow={onShow}
      source={(isLocal) => (
        <div className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs text-muted">
          <Mail className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">
            <span className="block truncate font-medium text-fg">{src.subject}</span>
            {src.fromLabel && <span className="block truncate">von {src.fromLabel}</span>}
            <span className="block">{isLocal ? 'Die Aufgabe verlinkt auf diese E-Mail.' : 'Ein Link auf diese E-Mail kommt in die Notizen.'}</span>
          </span>
        </div>
      )}
    />
  );
}

/* ───────────── Rechtsklick in der Mailliste ───────────── */

/**
 * Menüeinträge „Aufgabe: Rückruf …“ für eine Mail der Liste plus den zugehörigen Dialog.
 * load holt für „Aufgabe anlegen …“ die ganze Mail (Text übernehmen); ohne bleibt es bei der Vorschau.
 */
export function useMailTaskMenu(load?: (m: MessageSummary) => Promise<MessageDetail>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [dialog, setDialog] = useState<{ message: MessageSummary } | null>(null);
  const show = () => navigate('/tasks');
  const items = (m: MessageSummary): MenuItem[] => {
    const src = mailSource(m.accountId, m.folderId, m);
    return [
      ...TASK_PRESETS.slice(0, 3).map((p) => ({
        label: `Aufgabe: ${p.label}`,
        icon: p.icon,
        hint: p.hint,
        onClick: () => void createLinkedTask(qc, 'mail', p.id, { title: presetTitle(p.id, m, src), notes: '', build: builder(src) }, show),
      })),
      {
        label: 'Aufgabe anlegen …',
        icon: <ListPlus />,
        onClick: () => {
          if (!load) return setDialog({ message: m });
          load(m).then(
            (detail) => setDialog({ message: detail }),
            () => setDialog({ message: m }),
          );
        },
      },
    ];
  };
  const node = dialog ? (
    <MailTaskDialog
      message={dialog.message}
      src={mailSource(dialog.message.accountId, dialog.message.folderId, dialog.message)}
      initialPreset="callback"
      onClose={() => setDialog(null)}
      onShow={show}
    />
  ) : null;
  return { items, dialog: node };
}

/* ───────────── Offene Aufgaben anzeigen ───────────── */

/** Offene Mail-Aufgaben je Mail */
export function useMailTaskIndex(): { byMessage: Map<string, Task[]>; all: Task[] } {
  const { data } = useLinkedTasks('mail');
  return useMemo(() => {
    const byMessage = new Map<string, Task[]>();
    for (const t of data ?? []) {
      const ref = t.mailRef;
      if (!ref) continue;
      const key = mailTaskKey(ref.accountId, ref.messageId);
      byMessage.set(key, [...(byMessage.get(key) ?? []), t]);
    }
    return { byMessage, all: data ?? NO_TASKS };
  }, [data]);
}

const refUrl = (r: TaskMailRef) => messageUrl({ accountId: r.accountId, folderId: r.folderId, id: r.messageId });

/** Banner über der Mail: offene Aufgaben dazu, direkt abhaken */
export function MailTasksBanner({ accountId, message }: MessageExtensionProps) {
  const { byMessage } = useMailTaskIndex();
  const tasks = byMessage.get(mailTaskKey(accountId, message.id)) ?? NO_TASKS;
  if (!tasks.length) return null;
  return <TasksBar tasks={tasks} className="rounded-lg border px-3 sm:px-3" />;
}

/** Seitenleiste der Mail: aufklappbarer Abschnitt „Aufgaben“ über den Favoriten */
export function MailTasksSection({ closed, onToggle, activeKey }: { closed: boolean; onToggle(): void; activeKey?: string | null }) {
  const navigate = useNavigate();
  const { all } = useMailTaskIndex();
  if (!all.length) return null;
  return (
    <div className="mt-4">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left hover:bg-hover">
        {closed ? <ChevronRight className="h-3.5 w-3.5 text-muted" /> : <ChevronDown className="h-3.5 w-3.5 text-muted" />}
        <ListTodo className="h-3 w-3 text-primary" />
        <span className="truncate text-xs font-semibold uppercase tracking-wide text-muted">Aufgaben</span>
        <span className="ml-auto pr-1 text-xs tabular-nums text-subtle">{all.length}</span>
      </button>
      {!closed && (
        <div className="mt-0.5">
          {all.map((t) => {
            const r = t.mailRef!;
            return (
              <TaskLine
                key={t.id}
                t={t}
                className={cn('rounded-md px-1.5 py-1 hover:bg-hover', activeKey === mailTaskKey(r.accountId, r.messageId) && 'bg-primary-soft')}
                onOpen={() => navigate(refUrl(r))}
                sub={r.from?.replace(/\s*<[^>]*>$/, '') || r.subject}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
