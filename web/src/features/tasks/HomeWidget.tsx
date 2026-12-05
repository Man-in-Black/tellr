/** Kachel „Fällige Aufgaben“ auf der Startseite: fällige und überfällige Aufgaben aller Quellen, direkt abhakbar */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckSquare, Circle, CircleCheck } from 'lucide-react';
import type { Task } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { dueDate, dueInfo, sortTasks, todayString, updateTask, useAllOpenTasks, useTaskLists } from './api';

const MAX_ROWS = 7;

const taskUrl = (t: Task) => `/tasks?${new URLSearchParams({ acc: t.accountId, list: t.listId, task: t.id }).toString()}`;

export function TasksHomeWidget() {
  const qc = useQueryClient();
  const { data: listData, isLoading: listsLoading } = useTaskLists();
  const lists = useMemo(() => listData?.lists ?? [], [listData]);
  const queries = useAllOpenTasks(lists, lists.length > 0);
  const [done, setDone] = useState<Set<string>>(new Set());
  const key = (t: Task) => `${t.accountId}|${t.listId}|${t.id}`;

  const tasks = useMemo(() => {
    const today = todayString();
    return sortTasks(
      queries
        .flatMap((q, i) => (q.data ?? []).map((t) => ({ ...t, accountId: lists[i]!.accountId, listId: t.listId || lists[i]!.id })))
        .filter((t) => {
          const d = dueDate(t);
          return !t.completed && d !== null && d <= today;
        }),
    );
  }, [queries, lists]);

  if (!listsLoading && !lists.length) return null;

  const loading = listsLoading || queries.some((q) => q.isLoading);
  const overdue = tasks.filter((t) => dueInfo(t)?.tone === 'overdue').length;
  const listName = (t: Task) => lists.find((l) => l.accountId === t.accountId && l.id === t.listId)?.name;

  const complete = async (t: Task) => {
    const k = key(t);
    setDone((s) => new Set(s).add(k));
    try {
      await updateTask(t.accountId, t.listId, t.id, { completed: true });
      toast.success('Aufgabe erledigt', { duration: 2000 });
      setTimeout(() => void qc.invalidateQueries({ queryKey: ['tasks', 'items', t.accountId, t.listId] }), 700);
    } catch (err) {
      toast.error(errorMessage(err));
      setDone((s) => {
        const n = new Set(s);
        n.delete(k);
        return n;
      });
    }
  };

  return (
    <HomeCard
      title="Fällige Aufgaben"
      icon={<CheckSquare />}
      tone={overdue ? 'danger' : 'primary'}
      count={tasks.filter((t) => !done.has(key(t))).length}
      to="/tasks"
      toLabel="Aufgaben"
      loading={loading && !tasks.length}
      empty={!tasks.length ? 'Nichts fällig – alles erledigt.' : undefined}
    >
      {tasks.slice(0, MAX_ROWS).map((t) => {
        const due = dueInfo(t);
        const isDone = done.has(key(t));
        return (
          <HomeRow
            key={key(t)}
            muted={isDone}
            leading={
              <button
                type="button"
                aria-label="Als erledigt markieren"
                disabled={isDone}
                onClick={() => void complete(t)}
                className={cn('rounded-full', isDone ? 'text-success' : 'text-muted hover:text-primary')}
              >
                {isDone ? <CircleCheck className="h-5 w-5" /> : <Circle className="h-5 w-5" />}
              </button>
            }
            title={t.title || '(Ohne Titel)'}
            subtitle={listName(t)}
            trailing={due && <span className={cn(due.tone === 'overdue' && 'font-medium text-danger', due.tone === 'today' && 'font-medium text-primary')}>{due.label}</span>}
            to={taskUrl(t)}
          />
        );
      })}
      <HomeMore count={tasks.length - MAX_ROWS} to="/tasks" />
    </HomeCard>
  );
}
