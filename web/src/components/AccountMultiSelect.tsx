/**
 * Auswahl mehrerer Konten als Menü mit Häkchen. Leere Auswahl = alle Konten.
 * Wird z. B. vom Newsletter-Aufräumer und vom Wochenrückblick genutzt.
 */
import { ChevronDown, Inbox } from 'lucide-react';
import type { AccountInfo } from '@tellr/shared';
import { Button, Dropdown, type MenuItem } from '@/components/ui';

export function AccountMultiSelect({
  accounts,
  value,
  onChange,
  allLabel = 'Alle Konten',
  align = 'right',
}: {
  accounts: AccountInfo[];
  /** Gewählte Konto-IDs; leer = alle */
  value: string[];
  onChange: (ids: string[]) => void;
  allLabel?: string;
  align?: 'left' | 'right';
}) {
  const chosen = value.filter((id) => accounts.some((a) => a.id === id));
  const label =
    chosen.length === 0 || chosen.length === accounts.length
      ? allLabel
      : chosen.length === 1
        ? (accounts.find((a) => a.id === chosen[0])?.name ?? '1 Konto')
        : `${chosen.length} Konten`;
  const toggle = (id: string) => {
    const base = chosen.length ? chosen : accounts.map((a) => a.id);
    const next = base.includes(id) ? base.filter((x) => x !== id) : [...base, id];
    // Alles oder nichts gewählt = alle Konten
    onChange(next.length === 0 || next.length === accounts.length ? [] : next);
  };
  const items: MenuItem[] = [
    { label: allLabel, checked: chosen.length === 0, keepOpen: true, onClick: () => onChange([]) },
    { divider: true, label: '' },
    ...accounts.map((a) => ({
      label: (
        <span className="flex min-w-0 flex-col">
          <span className="truncate">{a.name}</span>
          {a.email && a.email !== a.name && <span className="truncate text-xs text-muted">{a.email}</span>}
        </span>
      ),
      checked: chosen.length === 0 || chosen.includes(a.id),
      keepOpen: true,
      onClick: () => toggle(a.id),
    })),
  ];
  return (
    <Dropdown
      align={align}
      items={items}
      trigger={
        <Button icon={<Inbox className="h-3.5 w-3.5" />} aria-label="Konten auswählen">
          <span className="max-w-40 truncate">{label}</span>
          <ChevronDown className="h-3.5 w-3.5 text-muted" />
        </Button>
      }
    />
  );
}
