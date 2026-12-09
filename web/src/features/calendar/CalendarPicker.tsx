/**
 * Auswahl von Kalendern als Ausschlussliste in den Benutzereinstellungen (Schlüssel `accountId|calendarId`).
 * Genutzt für „Mein Tag“ und die automatischen KI-Briefings – neue Kalender sind automatisch ausgewählt.
 */
import { useMemo, useState } from 'react';
import type { AccountInfo, CalendarInfo, UserSettings } from '@tellr/shared';
import { Button, ColorDot, Modal } from '@/components/ui';
import { useUpdateSettings } from '@/lib/queries';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { calKeyOf } from './api';

export interface CalendarPickerProps {
  open: boolean;
  onClose: () => void;
  calendars: CalendarInfo[];
  accounts: Map<string, AccountInfo>;
  title: string;
  description: string;
  /** Hinweis, wenn kein Kalender ausgewählt ist */
  emptyHint: string;
  /** Gespeicherte Ausschlussliste */
  hidden: string[];
  /** Macht aus der neuen Ausschlussliste die zu speichernde Änderung der Einstellungen */
  toPatch: (hidden: string[]) => Partial<UserSettings>;
  onSaved?: () => void;
}

export function CalendarPicker(props: CalendarPickerProps) {
  if (!props.open) return null;
  return <PickerDialog {...props} />;
}

function PickerDialog({ onClose, calendars, accounts, title, description, emptyHint, hidden: stored, toPatch, onSaved }: CalendarPickerProps) {
  const save = useUpdateSettings();
  const [hidden, setHidden] = useState(() => new Set(stored));

  // Nach Konto gruppiert, in der Reihenfolge, in der die Kalender geliefert werden
  const groups = useMemo(() => {
    const m = new Map<string, CalendarInfo[]>();
    for (const c of calendars) m.set(c.accountId, [...(m.get(c.accountId) ?? []), c]);
    return [...m.entries()];
  }, [calendars]);

  const toggle = (keys: string[], show: boolean) =>
    setHidden((prev) => {
      const next = new Set(prev);
      for (const k of keys) (show ? next.delete(k) : next.add(k));
      return next;
    });

  const shownCount = calendars.filter((c) => !hidden.has(calKeyOf(c))).length;

  const submit = () => {
    // Schlüssel unbekannter Kalender (z. B. Konto gerade nicht erreichbar) bleiben erhalten
    const known = new Set(calendars.map(calKeyOf));
    const keep = stored.filter((k) => !known.has(k));
    const next = [...new Set([...keep, ...[...hidden].filter((k) => known.has(k))])];
    save.mutate(toPatch(next), {
      onSuccess: () => {
        onSaved?.();
        onClose();
      },
      onError: (e) => toast.error(e instanceof Error ? e.message : 'Speichern fehlgeschlagen'),
    });
  };

  return (
    <Modal
      open
      size="sm"
      title={title}
      description={description}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={submit} loading={save.isPending}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {groups.map(([accountId, cals]) => {
          const account = accounts.get(accountId);
          const keys = cals.map(calKeyOf);
          const allShown = keys.every((k) => !hidden.has(k));
          return (
            <div key={accountId}>
              <div className="flex items-center gap-1.5 px-1 pb-1">
                <ColorDot color={account?.color} />
                <span className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-muted">{account?.name ?? 'Konto'}</span>
                <button type="button" className="px-1 text-[11px] text-muted hover:text-fg" onClick={() => toggle(keys, !allShown)}>
                  {allShown ? 'keine' : 'alle'}
                </button>
              </div>
              <ul>
                {cals.map((c) => {
                  const key = calKeyOf(c);
                  const checked = !hidden.has(key);
                  return (
                    <li key={key}>
                      <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-hover" title={c.owner ?? c.name}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggle([key], !checked)}
                          className="h-4 w-4 rounded"
                          style={{ accentColor: c.color || account?.color || '#2563eb' }}
                        />
                        <span className={cn('min-w-0 flex-1 truncate', !checked && 'text-muted')}>{c.name}</span>
                        {c.isDefault && <span className="text-[10px] text-muted">Standard</span>}
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
        {!calendars.length && <p className="px-1 text-xs text-muted">Keine Kalender verbunden.</p>}
        {calendars.length > 0 && shownCount === 0 && <p className="px-1 text-xs text-warning">{emptyHint}</p>}
      </div>
    </Modal>
  );
}
