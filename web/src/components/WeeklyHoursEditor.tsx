/**
 * Wöchentliche Zeitfenster bearbeiten (je Tag an/aus, mehrere Fenster je Tag) – für Arbeitszeiten im Profil
 * und die Verfügbarkeit von Buchungsseiten.
 */
import { Plus, Trash2 } from 'lucide-react';
import type { WeeklyWindow } from '@tellr/shared';
import { Checkbox, IconButton, Input } from '@/components/ui';

export const WEEKDAY_NAMES = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
/** Montag zuerst */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

export function WeeklyHoursEditor({
  value,
  onChange,
  emptyLabel = 'nicht verfügbar',
  defaultWindow = { start: '09:00', end: '17:00' },
}: {
  value: WeeklyWindow[];
  onChange: (v: WeeklyWindow[]) => void;
  emptyLabel?: string;
  defaultWindow?: { start: string; end: string };
}) {
  const setDay = (day: number, list: WeeklyWindow[]) => onChange([...value.filter((w) => w.day !== day), ...list]);
  return (
    <div className="divide-y divide-border rounded-xl border border-border">
      {DAY_ORDER.map((day) => {
        const list = value.filter((w) => w.day === day).sort((a, b) => a.start.localeCompare(b.start));
        return (
          <div key={day} className="flex flex-wrap items-start gap-3 px-3 py-2">
            <div className="w-32 pt-1.5">
              <Checkbox checked={list.length > 0} onChange={(v) => setDay(day, v ? [{ day, ...defaultWindow }] : [])} label={WEEKDAY_NAMES[day]} />
            </div>
            <div className="min-w-0 flex-1 space-y-1.5">
              {list.length === 0 && <div className="pt-1.5 text-sm text-muted">{emptyLabel}</div>}
              {list.map((w, i) => (
                <div key={i} className="flex items-center gap-2">
                  <Input
                    type="time"
                    className="w-28"
                    value={w.start}
                    aria-label={`${WEEKDAY_NAMES[day]}: Beginn`}
                    onChange={(e) => setDay(day, list.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))}
                  />
                  <span className="text-muted">–</span>
                  <Input
                    type="time"
                    className="w-28"
                    value={w.end}
                    aria-label={`${WEEKDAY_NAMES[day]}: Ende`}
                    onChange={(e) => setDay(day, list.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))}
                  />
                  <IconButton label="Zeitraum entfernen" size="icon-sm" onClick={() => setDay(day, list.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                  {i === list.length - 1 && (
                    <IconButton
                      label="Zeitraum hinzufügen"
                      size="icon-sm"
                      onClick={() => setDay(day, [...list, { day, start: w.end < '23:00' ? w.end : '18:00', end: '23:59' }])}
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </IconButton>
                  )}
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** Ungültige Fenster (Ende nicht nach Beginn, leere Felder) – für Hinweise vor dem Speichern */
export const invalidWindows = (list: WeeklyWindow[]) => list.filter((w) => !w.start || !w.end || w.end <= w.start);
