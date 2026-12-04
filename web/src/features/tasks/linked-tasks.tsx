/**
 * Aufgaben, die an einer Chat-Nachricht oder einer Mail hängen – gemeinsame Bausteine für Chat und E-Mail:
 * Vorlagen „Rückruf“, „Antworten“, „Nachfassen“, „Erledigen“ (ein Klick), eigene Tellr-Listen „Chat“ bzw. „E-Mail“,
 * offene Aufgaben abrufen, direkt abhaken (mit „Rückgängig“), Fälligkeit und der Dialog „Weitere Optionen“.
 * Ohne Tellr-Aufgaben landet eine Aufgabe in der zuletzt benutzten bzw. der Standardliste (Verweis dann als Link).
 */
import { useMemo, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { addDays, format, nextMonday } from 'date-fns';
import { toast } from 'sonner';
import { CalendarClock, Circle, CircleCheck, ListTodo, PhoneCall, Reply } from 'lucide-react';
import type { Task, TaskInput, TaskList } from '@tellr/shared';
import { Button, Checkbox, Field, Input, Modal, Select, Spinner, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAccountMap, useAppInfo, useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { LOCAL_SOURCE_ID, createTask, dueInfo, lastUsedList, listKey, updateTask, useTaskLists, type AccountError } from './api';

export type TaskPreset = 'callback' | 'reply' | 'followup' | 'todo';
export type DueChoice = 'today' | 'tomorrow' | 'nextweek' | 'none';
/** Woran die Aufgaben hängen */
export type LinkedKind = 'chat' | 'mail';

export interface PresetMeta {
  id: TaskPreset;
  label: string;
  /** Kurztext im Menü */
  hint: string;
  icon: ReactNode;
  due: DueChoice;
}

export const TASK_PRESETS: PresetMeta[] = [
  { id: 'callback', label: 'Rückruf', hint: 'heute', icon: <PhoneCall />, due: 'today' },
  { id: 'reply', label: 'Antworten', hint: 'heute', icon: <Reply />, due: 'today' },
  { id: 'followup', label: 'Nachfassen', hint: 'morgen', icon: <CalendarClock />, due: 'tomorrow' },
  { id: 'todo', label: 'Erledigen', hint: 'ohne Termin', icon: <CircleCheck />, due: 'none' },
];

export const presetMeta = (id: TaskPreset) => TASK_PRESETS.find((p) => p.id === id)!;

export const shortText = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

export function dueValue(choice: DueChoice): string {
  const d = new Date();
  if (choice === 'today') return format(d, 'yyyy-MM-dd');
  if (choice === 'tomorrow') return format(addDays(d, 1), 'yyyy-MM-dd');
  if (choice === 'nextweek') return format(nextMonday(d), 'yyyy-MM-dd');
  return '';
}

/** Menüeinträge „Aufgabe: Rückruf …“ für Kontextmenüs */
export function taskPresetMenuItems(onPick: (preset: TaskPreset | null) => void, icon: ReactNode) {
  return [
    ...TASK_PRESETS.slice(0, 3).map((p) => ({ label: `Aufgabe: ${p.label} (${p.hint})`, icon: p.icon, onClick: () => onPick(p.id) })),
    { label: 'Aufgabe anlegen …', icon, onClick: () => onPick(null) },
  ];
}

/* ───────────── Zielliste ───────────── */

/** Vorauswahl ohne eigene Liste: zuletzt benutzte Liste, sonst Tellr-Standardliste, sonst irgendeine Standardliste */
function defaultList(lists: TaskList[]): TaskList | undefined {
  const last = lastUsedList();
  return (
    (last ? lists.find((l) => listKey(l) === last) : undefined) ??
    lists.find((l) => l.accountId === LOCAL_SOURCE_ID && l.isDefault) ??
    lists.find((l) => l.isDefault) ??
    lists[0]
  );
}

/** Eigene Tellr-Liste „Chat“ bzw. „E-Mail“ (legt der Server beim ersten Gebrauch an); null = Tellr-Aufgaben nicht verfügbar */
const specialListQuery = (kind: LinkedKind) => ({
  queryKey: ['tasks', 'special-list', kind] as const,
  queryFn: () => api<TaskList>(`/localtasks/special-lists/${kind}`, { method: 'POST', body: {} }).catch(() => null),
  staleTime: 5 * 60_000,
});

async function targetList(qc: QueryClient, kind: LinkedKind): Promise<TaskList | undefined> {
  const special = await qc.fetchQuery(specialListQuery(kind));
  if (special) return special;
  const data = await qc.fetchQuery({
    queryKey: ['tasks', 'lists'],
    queryFn: () => api<{ lists: TaskList[]; errors: AccountError[] }>('/tasks/lists'),
    staleTime: 5 * 60_000,
  });
  return defaultList(data?.lists ?? []);
}

/** Werte aus Vorlage bzw. Dialog → Eingabe für den Anbieter (Verweis nur bei Tellr-Aufgaben, sonst als Link) */
export type BuildInput = (list: TaskList, o: { title: string; due: string; notes: string; important: boolean }) => TaskInput;

async function save(qc: QueryClient, kind: LinkedKind, list: TaskList, input: TaskInput, onShow?: () => void) {
  await createTask(list.accountId, list.id, input);
  // Die zuletzt benutzte Liste bleibt unberührt – Chat- und Mail-Aufgaben haben ihre eigene
  void qc.invalidateQueries({ queryKey: ['tasks', 'lists'] });
  void qc.invalidateQueries({ queryKey: linkedKey(kind) });
  await qc.invalidateQueries({ queryKey: ['tasks', 'items', list.accountId, list.id] });
  toast.success(`Aufgabe „${input.title}“ angelegt`, {
    description: list.name,
    action: onShow ? { label: 'Anzeigen', onClick: onShow } : undefined,
  });
}

/** Ein Klick: Aufgabe nach Vorlage in der eigenen Liste anlegen */
export async function createLinkedTask(
  qc: QueryClient,
  kind: LinkedKind,
  preset: TaskPreset,
  o: { title: string; notes: string; build: BuildInput },
  onShow?: () => void,
) {
  try {
    const list = await targetList(qc, kind);
    if (!list) {
      toast.error('Keine Aufgabenliste vorhanden');
      return;
    }
    const input = o.build(list, { title: o.title, due: dueValue(presetMeta(preset).due), notes: o.notes, important: false });
    await save(qc, kind, list, input, onShow);
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/* ───────────── Dialog ───────────── */

/** Dialog mit Vorlagen zum Anklicken, Fälligkeit, Liste und Notizen */
export function LinkedTaskDialog({
  kind,
  heading,
  source,
  presetTitle,
  initialPreset,
  initialNotes = '',
  appendText,
  build,
  onClose,
  onShow,
}: {
  kind: LinkedKind;
  heading: string;
  /** Kasten mit der Herkunft (Chat bzw. Mail); bekommt, ob die Aufgabe verlinkt wird */
  source(isLocal: boolean): ReactNode;
  presetTitle(id: TaskPreset): string;
  initialPreset?: TaskPreset;
  initialNotes?: string;
  /** Optional: Haken „Text übernehmen“ (z. B. Mailtext) */
  appendText?: { label: string; text(): string };
  build: BuildInput;
  onClose(): void;
  onShow?: () => void;
}) {
  const qc = useQueryClient();
  const accountMap = useAccountMap();
  const { data, isLoading } = useTaskLists();
  const special = useQuery(specialListQuery(kind));
  const lists = useMemo(() => {
    const all = data?.lists ?? [];
    // Frisch angelegte eigene Liste fehlt evtl. noch in der zwischengespeicherten Übersicht
    return special.data && !all.some((l) => listKey(l) === listKey(special.data!)) ? [...all, special.data] : all;
  }, [data, special.data]);
  const start = initialPreset ?? 'callback';
  const [preset, setPreset] = useState<TaskPreset>(start);
  const [title, setTitle] = useState(() => presetTitle(start));
  const [titleEdited, setTitleEdited] = useState(false);
  const [dueChoice, setDueChoice] = useState<DueChoice | 'custom'>(presetMeta(start).due);
  const [due, setDue] = useState(() => dueValue(presetMeta(start).due));
  const [pickedKey, setPickedKey] = useState<string | null>(null);
  const [important, setImportant] = useState(false);
  const [notes, setNotes] = useState(initialNotes);
  const [withText, setWithText] = useState(false);
  const [saving, setSaving] = useState(false);

  const preselected = special.data ?? defaultList(lists);
  const selectedKey = pickedKey ?? (preselected ? listKey(preselected) : '');
  const list = lists.find((l) => listKey(l) === selectedKey);
  const isLocal = list?.accountId === LOCAL_SOURCE_ID;
  const grouped = useMemo(() => {
    const m = new Map<string, TaskList[]>();
    for (const l of lists) m.set(l.accountId, [...(m.get(l.accountId) ?? []), l]);
    return [...m.entries()];
  }, [lists]);

  const pickPreset = (id: TaskPreset) => {
    setPreset(id);
    if (!titleEdited) setTitle(presetTitle(id));
    setDueChoice(presetMeta(id).due);
    setDue(dueValue(presetMeta(id).due));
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
      const allNotes = [notes.trim(), withText && appendText ? appendText.text() : ''].filter(Boolean).join('\n\n');
      await save(qc, kind, list, build(list, { title: title.trim() || presetTitle(preset), due, notes: allNotes, important }), onShow);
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
      title={heading}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={saving} disabled={!list} onClick={() => void submit()}>
            Aufgabe anlegen
          </Button>
        </>
      }
    >
      {isLoading || special.isLoading ? (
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
            {TASK_PRESETS.map((p) => (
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
          {source(isLocal)}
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
          {appendText && <Checkbox checked={withText} onChange={setWithText} label={appendText.label} />}
          <button type="submit" className="hidden" />
        </form>
      )}
    </Modal>
  );
}

/* ───────────── Offene Aufgaben anzeigen und abhaken ───────────── */

export const NO_TASKS: Task[] = [];
export const linkedKey = (kind: LinkedKind) => ['tasks', kind] as const;

/** Offene Tellr-Aufgaben aus Chat bzw. Mails (nur mit Tellr-Aufgaben, nicht für Gäste) */
export function useLinkedTasks(kind: LinkedKind) {
  const enabled = useFeature('localTasks') && !useAppInfo().data?.user?.isGuest;
  return useQuery({ queryKey: linkedKey(kind), queryFn: () => api<Task[]>('/localtasks/linked-tasks', { query: { kind } }), staleTime: 30_000, enabled });
}

export const tasksOf = (map: Map<string, Task[]>, id: string): Task[] => map.get(id) ?? NO_TASKS;

/** Abhaken direkt am Chat bzw. an der Mail – sofort ausgeblendet, mit „Rückgängig“ */
export async function completeLinkedTask(qc: QueryClient, t: Task) {
  const keys = [linkedKey('chat'), linkedKey('mail')];
  const prev = keys.map((k) => [k, qc.getQueryData<Task[]>(k)] as const);
  for (const k of keys) qc.setQueryData<Task[]>(k, (l) => l?.filter((x) => x.id !== t.id));
  const refresh = () => {
    for (const k of keys) void qc.invalidateQueries({ queryKey: k });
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
    for (const [k, v] of prev) if (v) qc.setQueryData(k, v);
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
export function TaskLine({ t, onOpen, sub, className }: { t: Task; onOpen?: () => void; sub?: ReactNode; className?: string }) {
  const qc = useQueryClient();
  return (
    <div className={cn('group/task flex min-w-0 items-center gap-2', className)}>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          void completeLinkedTask(qc, t);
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

/** Hinweis „hier ist etwas zu tun“ in Listen: Symbol mit Zahl, Farbe nach der dringendsten Fälligkeit */
export function TaskHint({ tasks, className }: { tasks: Task[]; className?: string }) {
  if (!tasks.length) return null;
  const tones = tasks.map((t) => dueInfo(t)?.tone);
  const tone = tones.includes('overdue') ? 'text-danger' : tones.includes('today') ? 'text-primary' : 'text-muted';
  const label = tasks.length === 1 ? `Aufgabe: ${tasks[0]!.title}` : `${tasks.length} offene Aufgaben`;
  return (
    <span className={cn('inline-flex shrink-0 items-center gap-0.5 text-[11px] font-medium tabular-nums', tone, className)} title={label} aria-label={label}>
      <ListTodo className="h-3.5 w-3.5" />
      {tasks.length > 1 && tasks.length}
    </span>
  );
}

/** Leiste mit offenen Aufgaben (Kopf einer Unterhaltung bzw. über einer Mail); bei mehreren zum Aufklappen */
export function TasksBar({ tasks, onOpen, openLabel, className }: { tasks: Task[]; onOpen?: (t: Task) => (() => void) | undefined; openLabel?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  const first = tasks[0]!;
  return (
    <div className={cn('shrink-0 border-b border-border bg-surface-2/60 px-3 py-1.5 sm:px-5', className)}>
      {tasks.length === 1 || open ? (
        <div className="flex flex-col gap-1">
          {tasks.map((t) => {
            const action = onOpen?.(t);
            return <TaskLine key={t.id} t={t} onOpen={action} sub={action ? openLabel : undefined} />;
          })}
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
