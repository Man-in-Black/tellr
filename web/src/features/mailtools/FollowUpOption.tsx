/**
 * Versandoption im Editor: „Erinnern, wenn bis … keine Antwort kommt“ (1/3/7 Tage oder eigener Zeitpunkt),
 * optional zusätzlich als Tellr-Aufgabe in der Liste „E-Mail“. Die Wahl für die Aufgabe merkt sich der Browser.
 */
import { useState } from 'react';
import { BellRing } from 'lucide-react';
import type { FollowUpOption as Option } from '@tellr/shared';
import { useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { Dropdown, type MenuItem } from '@/components/ui';
import type { ComposerExtensionProps } from '@/features/mail/extension-types';
import { daysLabel, FOLLOW_UP_DAYS, formatWhen } from './api';
import { openTimeDialog } from './dialogs';

const TASK_KEY = 'tellr.followup.task';
const loadTask = () => {
  try {
    return localStorage.getItem(TASK_KEY) === '1';
  } catch {
    return false;
  }
};
const saveTask = (v: boolean) => {
  try {
    localStorage.setItem(TASK_KEY, v ? '1' : '0');
  } catch {
    /* egal */
  }
};

function label(o: Option): string {
  if (o.at) return `Erinnern ${formatWhen(o.at)}`;
  if (o.days) return o.days === 1 ? 'Erinnern nach 1 Tag' : `Erinnern nach ${o.days} Tagen`;
  return 'Erinnern';
}

export function FollowUpComposerOption({ draft, updateMessage }: ComposerExtensionProps) {
  const localTasks = useFeature('localTasks');
  const current = draft.message.followUp ?? null;
  const [taskPref, setTaskPref] = useState(loadTask);
  const task = current ? !!current.task : taskPref;
  const set = (o: Option | null) => updateMessage({ followUp: o });
  const items: MenuItem[] = [
    { label: <span className="text-xs font-medium uppercase tracking-wide text-muted">Erinnern, wenn keine Antwort kommt</span>, disabled: true },
    ...FOLLOW_UP_DAYS.map((d) => ({ label: daysLabel(d), checked: !current?.at && current?.days === d, onClick: () => set({ days: d, task: localTasks && task }) })),
    {
      label: 'Datum und Uhrzeit wählen …',
      checked: !!current?.at,
      onClick: () =>
        openTimeDialog({
          title: 'Erinnern, wenn keine Antwort kommt',
          confirmLabel: 'Übernehmen',
          initial: current?.at ? new Date(current.at) : undefined,
          onPick: (d) => set({ at: d.toISOString(), task: localTasks && task }),
        }),
    },
    ...(localTasks
      ? [
          { divider: true, label: '' },
          {
            label: 'Zusätzlich als Aufgabe anlegen',
            checked: task,
            onClick: () => {
              saveTask(!task);
              setTaskPref(!task);
              if (current) set({ ...current, task: !task });
            },
          },
        ]
      : []),
    ...(current ? [{ divider: true, label: '' }, { label: 'Keine Erinnerung', onClick: () => set(null) }] : []),
  ];
  return (
    <Dropdown
      side="top"
      trigger={
        <button
          type="button"
          title={current ? `${label(current)}, falls keine Antwort kommt` : 'Erinnern, wenn keine Antwort kommt'}
          className={cn('inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs pointer-coarse:h-10', current ? 'bg-primary-soft text-primary' : 'text-muted hover:bg-hover')}
        >
          <BellRing className="h-4 w-4" />
          {current ? label(current) : <span className="max-sm:hidden">Erinnern</span>}
        </button>
      }
      items={items}
    />
  );
}
