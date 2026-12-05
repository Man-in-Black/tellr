/**
 * Board-Ansicht einer Aufgabenliste (Kanban). Tellr-eigene Listen haben die Spalten Offen / In Arbeit /
 * Erledigt mit frei wählbarer Reihenfolge innerhalb der Spalte; andere Quellen (To Do, Google, CalDAV)
 * kennen nur offen/erledigt. Verschieben per Drag & Drop oder über das Menü an jeder Karte (Touch).
 */
import { useMemo, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowRight, CalendarClock, Circle, CircleCheck, CircleDot, Mail, MessageSquare, MoreHorizontal, Star } from 'lucide-react';
import type { Task, TaskStage } from '@tellr/shared';
import { Dropdown, type MenuItem } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { dueInfo, sortTasks, updateTask } from './api';

const COLUMNS: Record<TaskStage, { label: string; icon: typeof Circle; tone: string }> = {
  open: { label: 'Offen', icon: Circle, tone: 'text-muted' },
  doing: { label: 'In Arbeit', icon: CircleDot, tone: 'text-primary' },
  done: { label: 'Erledigt', icon: CircleCheck, tone: 'text-success' },
};

/** Erledigte nur begrenzt anzeigen (die Spalte wächst sonst endlos) */
const MAX_DONE = 50;
const DRAG_TYPE = 'application/x-tellr-task';

export const stageOf = (t: Task, local: boolean): TaskStage => (t.completed ? 'done' : local && t.stage === 'doing' ? 'doing' : 'open');
/** Reihenfolge innerhalb der Spalte: eigene Sortierung, sonst Anlagezeit */
const sortValue = (t: Task) => t.sort ?? (t.createdAt ? Date.parse(t.createdAt) : 0);

export function TaskBoard({
  tasks,
  local,
  accountId,
  listId,
  activeKey,
  onOpen,
  onContextMenu,
  onChanged,
}: {
  tasks: Task[];
  /** Tellr-eigene Liste: drei Spalten und eigene Reihenfolge */
  local: boolean;
  accountId: string;
  listId: string;
  activeKey: string | null;
  onOpen: (t: Task) => void;
  onContextMenu: (e: ReactMouseEvent, t: Task) => void;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const stages: TaskStage[] = local ? ['open', 'doing', 'done'] : ['open', 'done'];
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [drop, setDrop] = useState<{ stage: TaskStage; index: number } | null>(null);
  const key = (t: Task) => `${t.accountId}|${t.listId}|${t.id}`;

  const columns = useMemo(() => {
    const map: Record<TaskStage, Task[]> = { open: [], doing: [], done: [] };
    for (const t of tasks) map[stageOf(t, local)].push(t);
    if (local) {
      map.open.sort((a, b) => sortValue(a) - sortValue(b));
      map.doing.sort((a, b) => sortValue(a) - sortValue(b));
    } else map.open = sortTasks(map.open);
    map.done.sort((a, b) => (b.completedAt ?? '').localeCompare(a.completedAt ?? ''));
    return map;
  }, [tasks, local]);

  /** Aufgabe in eine Spalte (an Position index) verschieben */
  const move = async (t: Task, stage: TaskStage, index?: number) => {
    const from = stageOf(t, local);
    const patch: Partial<Task> = {};
    if (local) {
      patch.stage = stage;
      patch.completed = stage === 'done';
      if (stage !== 'done') {
        const col = columns[stage].filter((x) => x.id !== t.id);
        const i = Math.max(0, Math.min(index ?? col.length, col.length));
        const prev = col[i - 1];
        const next = col[i];
        patch.sort = prev && next ? (sortValue(prev) + sortValue(next)) / 2 : prev ? sortValue(prev) + 1000 : next ? sortValue(next) - 1000 : Date.now();
      }
    } else {
      if (from === stage) return;
      patch.completed = stage === 'done';
    }
    if (from === stage && (stage === 'done' || patch.sort === t.sort)) return;
    if (patch.completed !== undefined) patch.completedAt = patch.completed ? (t.completedAt ?? new Date().toISOString()) : null;
    // Sofort anzeigen, Server bestätigt nachträglich
    qc.setQueriesData<Task[]>({ queryKey: ['tasks', 'items', accountId, listId] }, (old) => old?.map((x) => (x.id === t.id ? { ...x, ...patch } : x)));
    try {
      await updateTask(t.accountId, t.listId, t.id, local ? { stage, ...(patch.sort !== undefined ? { sort: patch.sort } : {}) } : { completed: stage === 'done' });
      if (stage === 'done' && from !== 'done') toast.success('Aufgabe erledigt', { duration: 2000 });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      onChanged();
    }
  };

  const onDragStart = (e: DragEvent, t: Task) => {
    e.dataTransfer.setData(DRAG_TYPE, key(t));
    e.dataTransfer.setData('text/plain', t.title);
    e.dataTransfer.effectAllowed = 'move';
    setDragKey(key(t));
  };
  const endDrag = () => {
    setDragKey(null);
    setDrop(null);
  };
  /** Position über einer Karte: obere Hälfte = davor, untere = danach */
  const overCard = (e: DragEvent, stage: TaskStage, index: number) => {
    if (!dragKey) return;
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const i = e.clientY < r.top + r.height / 2 ? index : index + 1;
    if (drop?.stage !== stage || drop.index !== i) setDrop({ stage, index: i });
  };
  const overColumn = (e: DragEvent, stage: TaskStage) => {
    if (!dragKey) return;
    e.preventDefault();
    if (drop?.stage !== stage) setDrop({ stage, index: columns[stage].length });
  };
  const onDrop = (e: DragEvent, stage: TaskStage) => {
    e.preventDefault();
    const k = e.dataTransfer.getData(DRAG_TYPE) || dragKey;
    const t = tasks.find((x) => key(x) === k);
    const target = drop?.stage === stage ? drop.index : columns[stage].length;
    endDrag();
    if (!t) return;
    // Index ohne die gezogene Karte selbst (sie steht ggf. weiter oben in derselben Spalte)
    const col = columns[stage];
    const own = col.findIndex((x) => x.id === t.id);
    void move(t, stage, own >= 0 && own < target ? target - 1 : target);
  };

  return (
    <div className="flex h-full min-h-0 snap-x gap-3 overflow-x-auto p-3 md:p-5">
      {stages.map((stage) => {
        const col = columns[stage];
        const shown = stage === 'done' ? col.slice(0, MAX_DONE) : col;
        const C = COLUMNS[stage];
        return (
          <section
            key={stage}
            className={cn(
              'flex max-h-full w-[85vw] max-w-[22rem] shrink-0 snap-start flex-col rounded-2xl border border-border bg-surface-2/60 sm:w-72',
              drop?.stage === stage && 'border-primary/50 bg-primary-soft/40',
            )}
            onDragOver={(e) => overColumn(e, stage)}
            onDrop={(e) => onDrop(e, stage)}
          >
            <header className="flex items-center gap-2 px-3 pb-2 pt-3">
              <C.icon className={cn('h-4 w-4', C.tone)} />
              <h3 className="flex-1 text-sm font-semibold">{C.label}</h3>
              <span className="rounded-full bg-surface px-2 text-xs tabular-nums text-muted">{col.length}</span>
            </header>
            <div className="min-h-[4rem] flex-1 space-y-2 overflow-y-auto px-2 pb-2">
              {shown.map((t, i) => (
                <div key={key(t)}>
                  {drop?.stage === stage && drop.index === i && <DropLine />}
                  <BoardCard
                    task={t}
                    stage={stage}
                    stages={stages}
                    active={activeKey === key(t)}
                    dragging={dragKey === key(t)}
                    onDragStart={(e) => onDragStart(e, t)}
                    onDragEnd={endDrag}
                    onDragOver={(e) => overCard(e, stage, i)}
                    onOpen={() => onOpen(t)}
                    onContextMenu={(e) => onContextMenu(e, t)}
                    onMove={(s) => void move(t, s)}
                  />
                </div>
              ))}
              {drop?.stage === stage && drop.index >= shown.length && <DropLine />}
              {col.length > shown.length && <div className="px-2 py-1 text-xs text-muted">+ {col.length - shown.length} ältere erledigte</div>}
              {!col.length && !drop && <div className="px-2 py-3 text-center text-xs text-muted">Keine Aufgaben</div>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function DropLine() {
  return <div className="mx-1 mb-2 h-0.5 rounded-full bg-primary" />;
}

function BoardCard({
  task: t,
  stage,
  stages,
  active,
  dragging,
  onDragStart,
  onDragEnd,
  onDragOver,
  onOpen,
  onContextMenu,
  onMove,
}: {
  task: Task;
  stage: TaskStage;
  stages: TaskStage[];
  active: boolean;
  dragging: boolean;
  onDragStart: (e: DragEvent) => void;
  onDragEnd: () => void;
  onDragOver: (e: DragEvent) => void;
  onOpen: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
  onMove: (stage: TaskStage) => void;
}) {
  const due = dueInfo(t);
  const moveItems: MenuItem[] = stages
    .filter((s) => s !== stage)
    .map((s) => ({ label: `Nach „${COLUMNS[s].label}“`, icon: <ArrowRight />, onClick: () => onMove(s) }));
  return (
    <div
      draggable
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onClick={onOpen}
      onContextMenu={onContextMenu}
      className={cn(
        'group cursor-pointer rounded-xl border border-border bg-surface p-2.5 shadow-sm transition-shadow hover:border-border-strong hover:shadow-card',
        active && 'border-primary/40 ring-1 ring-primary/20',
        dragging && 'opacity-40',
      )}
    >
      <div className="flex items-start gap-2">
        <span className={cn('min-w-0 flex-1 break-words text-sm', t.completed && 'text-muted line-through')}>{t.title || '(Ohne Titel)'}</span>
        {t.importance === 'high' && <Star className="mt-0.5 h-3.5 w-3.5 shrink-0 fill-current text-warning" aria-label="Wichtig" />}
        <span onClick={(e) => e.stopPropagation()} className="-mr-1 -mt-0.5 shrink-0">
          <Dropdown
            align="right"
            trigger={
              <button type="button" aria-label="Verschieben" className="rounded p-0.5 text-muted opacity-60 hover:bg-hover hover:text-fg group-hover:opacity-100">
                <MoreHorizontal className="h-4 w-4" />
              </button>
            }
            items={moveItems}
          />
        </span>
      </div>
      {(due || t.mailRef || t.chatRef || t.notes) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted">
          {due && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded px-1.5 py-0.5',
                due.tone === 'overdue' && !t.completed && 'bg-danger/10 font-medium text-danger',
                due.tone === 'today' && 'bg-primary-soft font-medium text-primary',
                due.tone === 'soon' && 'bg-warning/10 text-warning',
                (due.tone === 'normal' || (due.tone === 'overdue' && t.completed)) && 'bg-surface-2',
              )}
            >
              <CalendarClock className="h-3 w-3" />
              {due.label}
            </span>
          )}
          {t.mailRef && <Mail className="h-3 w-3" aria-label="Aus E-Mail" />}
          {t.chatRef && <MessageSquare className="h-3 w-3" aria-label="Aus Chat" />}
          {t.notes && <span className="line-clamp-2 basis-full">{t.notes.replace(/\s+/g, ' ')}</span>}
        </div>
      )}
    </div>
  );
}
