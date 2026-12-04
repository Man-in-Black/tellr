/**
 * Aufgaben direkt aus dem Chat: Vorlagen „Rückruf“, „Antworten“, „Nachfassen“, „Erledigen“ legen mit einem Klick
 * eine Aufgabe in der eigenen Tellr-Liste „Chat“ an (ohne Tellr-Aufgaben: zuletzt benutzte bzw. Standardliste).
 * Tellr-eigene Aufgaben merken sich Unterhaltung und Nachricht (chatRef) und erscheinen im Chat – an der Nachricht,
 * im Kopf der Unterhaltung, in der Liste und im Abschnitt „Aufgaben“ – und lassen sich dort abhaken.
 * Bei anderen Anbietern steht stattdessen ein Link in den Notizen.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { addDays, format, nextMonday } from 'date-fns';
import { toast } from 'sonner';
import { CalendarClock, Circle, CircleCheck, ListTodo, MessageSquare, PhoneCall, Reply } from 'lucide-react';
import type { Task, TaskChatRef, TaskInput, TaskList } from '@tellr/shared';
import { Button, Checkbox, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAccountMap, useAppInfo, useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { LOCAL_SOURCE_ID, createTask, dueInfo, lastUsedList, listKey, toDueValue, updateTask, useTaskLists, type AccountError } from '@/features/tasks/api';
import { chatPath } from './api';

export type ChatTaskPreset = 'callback' | 'reply' | 'followup' | 'todo';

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

type DueChoice = 'today' | 'tomorrow' | 'nextweek' | 'none';

interface PresetDef {
  id: ChatTaskPreset;
  label: string;
  /** Kurztext im Menü */
  hint: string;
  icon: ReactNode;
  due: DueChoice;
  title(src: ChatTaskSource): string;
}

const short = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const who = (src: ChatTaskSource) => src.from || src.conversationTitle;

export const CHAT_TASK_PRESETS: PresetDef[] = [
  { id: 'callback', label: 'Rückruf', hint: 'heute', icon: <PhoneCall />, due: 'today', title: (s) => `Rückruf: ${who(s)}` },
  { id: 'reply', label: 'Antworten', hint: 'heute', icon: <Reply />, due: 'today', title: (s) => `Antworten: ${who(s)}` },
  { id: 'followup', label: 'Nachfassen', hint: 'morgen', icon: <CalendarClock />, due: 'tomorrow', title: (s) => `Nachfassen: ${who(s)}` },
  {
    id: 'todo',
    label: 'Erledigen',
    hint: 'ohne Termin',
    icon: <CircleCheck />,
    due: 'none',
    title: (s) => (s.excerpt?.trim() ? short(s.excerpt, 80) : `Aufgabe aus Chat: ${who(s)}`),
  },
];

const presetDef = (id: ChatTaskPreset) => CHAT_TASK_PRESETS.find((p) => p.id === id)!;

function dueValue(choice: DueChoice): string {
  const d = new Date();
  if (choice === 'today') return format(d, 'yyyy-MM-dd');
  if (choice === 'tomorrow') return format(addDays(d, 1), 'yyyy-MM-dd');
  if (choice === 'nextweek') return format(nextMonday(d), 'yyyy-MM-dd');
  return '';
}

/** Vorauswahl: zuletzt benutzte Liste, sonst Tellr-Standardliste, sonst irgendeine Standardliste */
function defaultList(lists: TaskList[]): TaskList | undefined {
  const last = lastUsedList();
  return (
    (last ? lists.find((l) => listKey(l) === last) : undefined) ??
    lists.find((l) => l.accountId === LOCAL_SOURCE_ID && l.isDefault) ??
    lists.find((l) => l.isDefault) ??
    lists[0]
  );
}

function buildInput(src: ChatTaskSource, list: TaskList, o: { title: string; due: string; notes: string; important: boolean }): TaskInput {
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
    title: o.title.trim() || presetDef('todo').title(src),
    notes: parts.filter(Boolean).join('\n\n'),
    due: toDueValue(o.due || null),
    importance: o.important ? 'high' : 'normal',
    ...(isLocal ? { chatRef: ref } : {}),
  };
}

/** Eigene Tellr-Liste „Chat“ (legt der Server beim ersten Gebrauch an); null = Tellr-Aufgaben nicht verfügbar */
const chatListQuery = {
  queryKey: ['tasks', 'chat-list'] as const,
  queryFn: () => api<TaskList>('/localtasks/chat-list', { method: 'POST', body: {} }).catch(() => null),
  staleTime: 5 * 60_000,
};

async function save(qc: QueryClient, list: TaskList, input: TaskInput, onShow?: () => void) {
  await createTask(list.accountId, list.id, input);
  // Die zuletzt benutzte Liste (Aufgabe aus Mail) bleibt unberührt – Chat-Aufgaben haben ihre eigene
  void qc.invalidateQueries({ queryKey: ['tasks', 'lists'] });
  void qc.invalidateQueries({ queryKey: ['tasks', 'chat'] });
  await qc.invalidateQueries({ queryKey: ['tasks', 'items', list.accountId, list.id] });
  toast.success(`Aufgabe „${input.title}“ angelegt`, {
    description: list.name,
    action: onShow ? { label: 'Anzeigen', onClick: onShow } : undefined,
  });
}

/** Ein Klick: Aufgabe nach Vorlage in der Liste „Chat“ anlegen */
export async function createChatTask(qc: QueryClient, src: ChatTaskSource, preset: ChatTaskPreset, onShow?: () => void) {
  try {
    let list = (await qc.fetchQuery(chatListQuery)) ?? undefined;
    if (!list) {
      const data = await qc.fetchQuery({
        queryKey: ['tasks', 'lists'],
        queryFn: () => api<{ lists: TaskList[]; errors: AccountError[] }>('/tasks/lists'),
        staleTime: 5 * 60_000,
      });
      list = defaultList(data?.lists ?? []);
    }
    if (!list) {
      toast.error('Keine Aufgabenliste vorhanden');
      return;
    }
    const def = presetDef(preset);
    await save(qc, list, buildInput(src, list, { title: def.title(src), due: dueValue(def.due), notes: src.excerpt ? short(src.excerpt, 4000) : '', important: false }), onShow);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/** Menüeinträge „Aufgabe: Rückruf …“ für Kontextmenüs */
export function chatTaskMenuItems(onPick: (preset: ChatTaskPreset | null) => void, icon: ReactNode) {
  return [
    ...CHAT_TASK_PRESETS.slice(0, 3).map((p) => ({ label: `Aufgabe: ${p.label} (${p.hint})`, icon: p.icon, onClick: () => onPick(p.id) })),
    { label: 'Aufgabe anlegen …', icon, onClick: () => onPick(null) },
  ];
}

/** Dialog mit Vorlagen zum Anklicken, Fälligkeit, Liste und Notizen */
export function ChatTaskDialog({ source, initialPreset, onClose, onShow }: { source: ChatTaskSource; initialPreset?: ChatTaskPreset; onClose(): void; onShow?: () => void }) {
  const qc = useQueryClient();
  const accountMap = useAccountMap();
  const { data, isLoading } = useTaskLists();
  const chatList = useQuery(chatListQuery);
  const lists = useMemo(() => {
    const all = data?.lists ?? [];
    // Frisch angelegte Liste „Chat“ fehlt evtl. noch in der zwischengespeicherten Übersicht
    return chatList.data && !all.some((l) => listKey(l) === listKey(chatList.data!)) ? [...all, chatList.data] : all;
  }, [data, chatList.data]);
  const [preset, setPreset] = useState<ChatTaskPreset>(initialPreset ?? 'callback');
  const [title, setTitle] = useState(() => presetDef(initialPreset ?? 'callback').title(source));
  const [titleEdited, setTitleEdited] = useState(false);
  const [dueChoice, setDueChoice] = useState<DueChoice | 'custom'>(presetDef(initialPreset ?? 'callback').due);
  const [due, setDue] = useState(() => dueValue(presetDef(initialPreset ?? 'callback').due));
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [important, setImportant] = useState(false);
  const [notes, setNotes] = useState(() => (source.excerpt ? short(source.excerpt, 4000) : ''));
  const [saving, setSaving] = useState(false);

  const preselected = chatList.data ?? defaultList(lists);
  const selectedKey = pickedKey ?? (preselected ? listKey(preselected) : '');
  const list = lists.find((l) => listKey(l) === selectedKey);
  const isLocal = list?.accountId === LOCAL_SOURCE_ID;
  const grouped = useMemo(() => {
    const m = new Map<string, TaskList[]>();
    for (const l of lists) m.set(l.accountId, [...(m.get(l.accountId) ?? []), l]);
    return [...m.entries()];
  }, [lists]);

  const pickPreset = (id: ChatTaskPreset) => {
    setPreset(id);
    const def = presetDef(id);
    if (!titleEdited) setTitle(def.title(source));
    setDueChoice(def.due);
    setDue(dueValue(def.due));
  };
  const pickDue = (c: DueChoice) => {
    setDueChoice(c);
    setDue(dueValue(c));
  };

  const submit = async () => {
    if (!list) {
      toast.error('Bitte eine Aufgabenliste wählen');
      return;
    }
    setSaving(true);
    try {
      await save(qc, list, buildInput(source, list, { title, due, notes, important }), onShow);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const chip = (active: boolean) =>
    cn(
      'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors [&_svg]:h-4 [&_svg]:w-4',
      active ? 'border-primary/50 bg-primary-soft font-medium text-primary' : 'border-border text-fg hover:bg-hover',
    );

  return (
    <Modal
      open
      onClose={onClose}
      title="Aufgabe aus Chat"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={saving} disabled={!list} onClick={() => void submit()}>
            Aufgabe anlegen
          </Button>
        </>
      }
    >
      {isLoading || chatList.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-wrap gap-2">
            {CHAT_TASK_PRESETS.map((p) => (
              <button key={p.id} type="button" className={chip(preset === p.id)} onClick={() => pickPreset(p.id)}>
                {p.icon}
                {p.label}
              </button>
            ))}
          </div>
          <Input
            autoFocus
            placeholder="Was ist zu tun?"
            className="h-11 text-base font-medium"
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleEdited(true);
            }}
          />
          <div className="flex items-start gap-2 rounded-md bg-surface-2 px-3 py-2 text-xs text-muted">
            <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0">
              <span className="block truncate font-medium text-fg">{source.conversationTitle}</span>
              {source.from && source.from !== source.conversationTitle && <span className="block truncate">von {source.from}</span>}
              <span className="block">{isLocal ? 'Die Aufgabe verlinkt auf diesen Chat.' : 'Ein Link auf diesen Chat kommt in die Notizen.'}</span>
            </span>
          </div>
          <Field label="Fällig">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['today', 'Heute'],
                  ['tomorrow', 'Morgen'],
                  ['nextweek', 'Nächste Woche'],
                  ['none', 'Ohne'],
                ] as const
              ).map(([id, label]) => (
                <button key={id} type="button" className={chip(dueChoice === id)} onClick={() => pickDue(id)}>
                  {label}
                </button>
              ))}
              <Input
                type="date"
                className="w-auto"
                value={due}
                onChange={(e) => {
                  setDue(e.target.value);
                  setDueChoice('custom');
                }}
              />
            </div>
          </Field>
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <Field label="Liste">
              <Select value={selectedKey} onChange={(e) => setPickedKey(e.target.value)}>
                {!list && <option value="">– Liste wählen –</option>}
                {grouped.map(([accId, ls]) => (
                  <optgroup key={accId} label={ls[0]?.sourceName ?? accountMap.get(accId)?.name ?? accId}>
                    {ls.map((l) => (
                      <option key={listKey(l)} value={listKey(l)}>
                        {l.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </Field>
            <div className="pb-2">
              <Checkbox checked={important} onChange={setImportant} label="Wichtig" />
            </div>
          </div>
          <Field label="Notizen">
            <Textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </Field>
          <button type="submit" className="hidden" />
        </form>
      )}
    </Modal>
  );
}

/* ═════════════════════════════ Aufgaben im Chat anzeigen ═════════════════════════════ */

const NO_TASKS: Task[] = [];

/** Offene Tellr-Aufgaben aus dem Chat (nur mit Tellr-Aufgaben, nicht für Gäste) */
export function useChatTasks() {
  const enabled = useFeature('localTasks') && !useAppInfo().data?.user?.isGuest;
  return useQuery({ queryKey: ['tasks', 'chat'], queryFn: () => api<Task[]>('/localtasks/chat-tasks'), staleTime: 30_000, enabled });
}

/** Offene Chat-Aufgaben je Unterhaltung und je Nachricht */
export function useChatTaskIndex(): { byConversation: Map<string, Task[]>; byMessage: Map<string, Task[]>; all: Task[] } {
  const { data } = useChatTasks();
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

export const tasksOf = (map: Map<string, Task[]>, id: string): Task[] => map.get(id) ?? NO_TASKS;

/** Abhaken direkt im Chat – sofort ausgeblendet, mit „Rückgängig“ */
export async function completeChatTask(qc: QueryClient, t: Task) {
  const key = ['tasks', 'chat'];
  const prev = qc.getQueryData<Task[]>(key);
  qc.setQueryData<Task[]>(key, (l) => l?.filter((x) => x.id !== t.id));
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['tasks', 'items', t.accountId, t.listId] });
  };
  try {
    await updateTask(t.accountId, t.listId, t.id, { completed: true });
    toast.success(`„${t.title}“ erledigt`, {
      action: {
        label: 'Rückgängig',
        onClick: () => void updateTask(t.accountId, t.listId, t.id, { completed: false }).then(refresh, (err) => toast.error(errorMessage(err))),
      },
    });
    refresh();
  } catch (err) {
    if (prev) qc.setQueryData(key, prev);
    toast.error(errorMessage(err));
  }
}

/** Fälligkeit kurz und farbig (überfällig rot, heute blau, morgen gelb) */
export function DueLabel({ t, className }: { t: Task; className?: string }) {
  const due = dueInfo(t);
  if (!due) return null;
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1 text-[10.5px] leading-4',
        due.tone === 'overdue' && 'bg-danger/10 font-medium text-danger',
        due.tone === 'today' && 'bg-primary-soft font-medium text-primary',
        due.tone === 'soon' && 'bg-warning/10 text-warning',
        due.tone === 'normal' && 'bg-surface-2 text-muted',
        className,
      )}
    >
      {due.label}
    </span>
  );
}

/** Eine offene Aufgabe als Zeile: Kreis zum Abhaken, Titel, Fälligkeit */
export function ChatTaskLine({ t, onOpen, sub, className }: { t: Task; onOpen?: () => void; sub?: ReactNode; className?: string }) {
  const qc = useQueryClient();
  return (
    <div className={cn('group/task flex min-w-0 items-center gap-2', className)}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void completeChatTask(qc, t);
        }}
        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted hover:text-success"
        title="Als erledigt markieren"
        aria-label={`„${t.title}“ als erledigt markieren`}
      >
        <Circle className="h-4 w-4 group-hover/task:hidden" />
        <CircleCheck className="hidden h-4 w-4 group-hover/task:block" />
      </button>
      <button type="button" onClick={onOpen} disabled={!onOpen} className="min-w-0 flex-1 text-left disabled:cursor-default">
        <span className={cn('block truncate text-[13px]', t.importance === 'high' && 'font-semibold')}>{t.title}</span>
        {sub && <span className="block truncate text-[11px] text-muted">{sub}</span>}
      </button>
      <DueLabel t={t} />
    </div>
  );
}

/** Aufgaben unter einer Nachricht */
export function MessageTasks({ tasks, align }: { tasks: Task[]; align: 'left' | 'right' }) {
  if (!tasks.length) return null;
  return (
    <div className={cn('mt-1 flex w-full max-w-[320px] flex-col gap-0.5 rounded-lg border border-border bg-surface px-2 py-1 shadow-soft', align === 'right' && 'self-end')}>
      {tasks.map((t) => (
        <ChatTaskLine key={t.id} t={t} />
      ))}
    </div>
  );
}

/** Leiste unter dem Kopf einer Unterhaltung: offene Aufgaben, Klick springt zur Nachricht */
export function ConversationTasksBar({ tasks, onJump }: { tasks: Task[]; onJump(messageId: string): void }) {
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  const first = tasks[0]!;
  return (
    <div className="shrink-0 border-b border-border bg-surface-2/60 px-3 py-1.5 sm:px-5">
      {tasks.length === 1 || open ? (
        <div className="flex flex-col gap-1">
          {tasks.map((t) => (
            <ChatTaskLine key={t.id} t={t} onOpen={t.chatRef?.messageId ? () => onJump(t.chatRef!.messageId!) : undefined} sub={t.chatRef?.messageId ? 'zur Nachricht springen' : undefined} />
          ))}
          {tasks.length > 1 && (
            <button type="button" className="self-start text-[11px] text-muted hover:text-fg" onClick={() => setOpen(false)}>
              Weniger anzeigen
            </button>
          )}
        </div>
      ) : (
        <button type="button" onClick={() => setOpen(true)} className="flex w-full min-w-0 items-center gap-2 text-left text-[13px]">
          <ListTodo className="h-4 w-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium">{tasks.length} offene Aufgaben</span>
            <span className="text-muted"> · {first.title}</span>
          </span>
          <DueLabel t={first} />
        </button>
      )}
    </div>
  );
}
