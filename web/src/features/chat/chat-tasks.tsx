/**
 * Aufgaben direkt aus dem Chat (Bausteine in features/tasks/linked-tasks): Vorlagen „Rückruf“, „Antworten“,
 * „Nachfassen“, „Erledigen“ legen mit einem Klick eine Aufgabe in der eigenen Tellr-Liste „Chat“ an.
 * Tellr-eigene Aufgaben merken sich Unterhaltung und Nachricht (chatRef) und erscheinen im Chat – an der Nachricht,
 * im Kopf der Unterhaltung, in der Liste und im Abschnitt „Aufgaben“ – und lassen sich dort abhaken.
 * Bei anderen Anbietern steht stattdessen ein Link in den Notizen.
 */
import { useMemo, type ReactNode } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import type { Task, TaskChatRef } from '@tellr/shared';
import { cn } from '@/lib/utils';
import { LOCAL_SOURCE_ID, toDueValue } from '@/features/tasks/api';
import {
  LinkedTaskDialog,
  NO_TASKS,
  TASK_PRESETS,
  TaskLine,
  TasksBar,
  createLinkedTask,
  shortText,
  taskPresetMenuItems,
  useLinkedTasks,
  type BuildInput,
  type TaskPreset,
} from '@/features/tasks/linked-tasks';
import { chatPath } from './api';

export { tasksOf } from '@/features/tasks/linked-tasks';
export type ChatTaskPreset = TaskPreset;

/** Woraus die Aufgabe entsteht */
export interface ChatTaskSource {
  conversationId: string;
  /** Name der Unterhaltung (Person oder Gruppe) */
  conversationTitle: string;
  messageId?: string;
  seq?: number;
  /** Absender der Nachricht (bei eigenen Nachrichten das Gegenüber bzw. die Gruppe) */
  from?: string | null;
  /** Text der Nachricht */
  excerpt?: string;
}

const who = (src: ChatTaskSource) => src.from || src.conversationTitle;

function presetTitle(id: TaskPreset, s: ChatTaskSource): string {
  if (id === 'callback') return `Rückruf: ${who(s)}`;
  if (id === 'reply') return `Antworten: ${who(s)}`;
  if (id === 'followup') return `Nachfassen: ${who(s)}`;
  return s.excerpt?.trim() ? shortText(s.excerpt, 80) : `Aufgabe aus Chat: ${who(s)}`;
}

export const CHAT_TASK_PRESETS = TASK_PRESETS;

const builder =
  (src: ChatTaskSource): BuildInput =>
  (list, o) => {
    const isLocal = list.accountId === LOCAL_SOURCE_ID;
    const ref: TaskChatRef = {
      conversationId: src.conversationId,
      ...(src.messageId ? { messageId: src.messageId } : {}),
      ...(src.seq ? { seq: src.seq } : {}),
      title: src.conversationTitle.slice(0, 500),
      ...(src.from ? { from: src.from.slice(0, 500) } : {}),
    };
    const parts = [o.notes.trim()];
    // Andere Anbieter kennen den Chat-Verweis nicht – dann als Link in die Notizen
    if (!isLocal) parts.push(`Chat: ${src.conversationTitle}\n${window.location.origin}${chatPath(src.conversationId, src.seq)}`);
    return {
      title: o.title.trim() || presetTitle('todo', src),
      notes: parts.filter(Boolean).join('\n\n'),
      due: toDueValue(o.due || null),
      importance: o.important ? 'high' : 'normal',
      ...(isLocal ? { chatRef: ref } : {}),
    };
  };

/** Ein Klick: Aufgabe nach Vorlage in der Liste „Chat“ anlegen */
export function createChatTask(qc: QueryClient, src: ChatTaskSource, preset: ChatTaskPreset, onShow?: () => void) {
  return createLinkedTask(qc, 'chat', preset, { title: presetTitle(preset, src), notes: src.excerpt ? shortText(src.excerpt, 4000) : '', build: builder(src) }, onShow);
}

/** Menüeinträge „Aufgabe: Rückruf …“ für Kontextmenüs */
export const chatTaskMenuItems = taskPresetMenuItems;

export function ChatTaskDialog({ source, initialPreset, onClose, onShow }: { source: ChatTaskSource; initialPreset?: ChatTaskPreset; onClose(): void; onShow?: () => void }) {
  return (
    <LinkedTaskDialog
      kind="chat"
      heading="Aufgabe aus Chat"
      initialPreset={initialPreset}
      initialNotes={source.excerpt ? shortText(source.excerpt, 4000) : ''}
      presetTitle={(id) => presetTitle(id, source)}
      build={builder(source)}
      onClose={onClose}
      onShow={onShow}
      source={(isLocal) => (
        <div className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs text-muted">
          <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0">
            <span className="block truncate font-medium text-fg">{source.conversationTitle}</span>
            {source.from && source.from !== source.conversationTitle && <span className="block truncate">von {source.from}</span>}
            <span className="block">{isLocal ? 'Die Aufgabe verlinkt auf diesen Chat.' : 'Ein Link auf diesen Chat kommt in die Notizen.'}</span>
          </span>
        </div>
      )}
    />
  );
}

/* ═════════════════════════════ Aufgaben im Chat anzeigen ═════════════════════════════ */

/** Offene Chat-Aufgaben je Unterhaltung und je Nachricht */
export function useChatTaskIndex(): { byConversation: Map<string, Task[]>; byMessage: Map<string, Task[]>; all: Task[] } {
  const { data } = useLinkedTasks('chat');
  return useMemo(() => {
    const byConversation = new Map<string, Task[]>();
    const byMessage = new Map<string, Task[]>();
    for (const t of data ?? []) {
      const ref = t.chatRef;
      if (!ref) continue;
      byConversation.set(ref.conversationId, [...(byConversation.get(ref.conversationId) ?? []), t]);
      if (ref.messageId) byMessage.set(ref.messageId, [...(byMessage.get(ref.messageId) ?? []), t]);
    }
    return { byConversation, byMessage, all: data ?? NO_TASKS };
  }, [data]);
}

export const ChatTaskLine = TaskLine;

/** Aufgaben unter einer Nachricht */
export function MessageTasks({ tasks, align }: { tasks: Task[]; align: 'left' | 'right' }) {
  if (!tasks.length) return null;
  return (
    <div className={cn('mt-1 flex w-full max-w-[320px] flex-col gap-0.5 rounded-lg border border-border bg-surface px-2 py-1 shadow-soft', align === 'right' && 'self-end')}>
      {tasks.map((t) => (
        <TaskLine key={t.id} t={t} />
      ))}
    </div>
  );
}

/** Leiste unter dem Kopf einer Unterhaltung: offene Aufgaben, Klick springt zur Nachricht */
export function ConversationTasksBar({ tasks, onJump }: { tasks: Task[]; onJump(messageId: string): void }): ReactNode {
  return <TasksBar tasks={tasks} openLabel="zur Nachricht springen" onOpen={(t) => (t.chatRef?.messageId ? () => onJump(t.chatRef!.messageId!) : undefined)} />;
}
