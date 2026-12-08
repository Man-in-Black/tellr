/**
 * Zuweisung einer Instanz an alle Benutzer, einzelne Benutzer oder Gruppen – gemeinsam für Paperless, Mail-Archiver,
 * BookStack, mailcow und 3CX.
 */
import { useMemo, useState, type ReactNode } from 'react';
import { CheckCircle2, Search } from 'lucide-react';
import type { ServicePrincipals } from '@tellr/shared';
import { Checkbox, EmptyState, Input, Skeleton, Switch, Tabs } from '@/components/ui';
import { cn } from '@/lib/utils';

export interface Assignment {
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
}

/** Kurzbeschreibung der Zuweisung */
export function assignmentLabel(a: Assignment): string {
  const parts: string[] = [];
  if (a.allUsers) parts.push('Alle Benutzer');
  if (a.userIds.length) parts.push(`${a.userIds.length} Benutzer`);
  if (a.groupIds.length) parts.push(`${a.groupIds.length} ${a.groupIds.length === 1 ? 'Gruppe' : 'Gruppen'}`);
  return parts.join(' · ') || 'Niemandem zugewiesen';
}

export function TestResult({ result }: { result: { ok: boolean; message: string } }) {
  return (
    <div
      className={cn(
        'flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm',
        result.ok ? 'border-success/30 bg-success/5' : 'border-danger/30 bg-danger/5 text-danger',
      )}
    >
      {result.ok && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
      <span>{result.message}</span>
    </div>
  );
}

const toggle = (list: string[], id: string, on: boolean) => (on ? [...new Set([...list, id])] : list.filter((x) => x !== id));

export function AssignmentEditor({
  value,
  onChange,
  principals,
  hint,
}: {
  value: Assignment;
  onChange: (v: Assignment) => void;
  principals: ServicePrincipals | undefined;
  hint?: ReactNode;
}) {
  const [tab, setTab] = useState<'users' | 'groups'>('users');
  const [q, setQ] = useState('');
  const { allUsers, userIds, groupIds } = value;

  const users = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    return [...(principals?.users ?? [])]
      .filter((u) => !term || `${u.name} ${u.email}`.toLocaleLowerCase('de').includes(term))
      .sort((a, b) => Number(userIds.includes(b.id)) - Number(userIds.includes(a.id)) || a.name.localeCompare(b.name, 'de'));
    // Sortierung nur beim Öffnen/Suchen neu – sonst springen Einträge beim Anhaken
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [principals, q]);

  const rowClass = (on: boolean) => cn('flex w-full gap-3 border-b border-border/60 px-3 py-2 last:border-b-0 hover:bg-hover', on && 'bg-primary-soft hover:bg-primary-soft');

  return (
    <div className="space-y-3 rounded-xl border border-border p-3">
      <div className="text-sm font-medium">Zuweisung</div>
      <div>
        <Switch checked={allUsers} onChange={(v) => onChange({ ...value, allUsers: v })} label="Für alle Benutzer (außer Gästen)" />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'users', label: `Benutzer (${userIds.length})` },
          { value: 'groups', label: `Gruppen (${groupIds.length})` },
        ]}
      />
      {!principals ? (
        <Skeleton className="h-32 w-full rounded-xl" />
      ) : tab === 'users' ? (
        <div className="space-y-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
            <Input className="pl-8" placeholder="Name oder E-Mail" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="max-h-[min(40vh,280px)] overflow-auto rounded-xl border border-border">
            {users.map((u) => {
              const on = userIds.includes(u.id);
              return (
                <Checkbox
                  key={u.id}
                  checked={on}
                  onChange={(v) => onChange({ ...value, userIds: toggle(userIds, u.id, v) })}
                  className={rowClass(on)}
                  label={
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{u.name}</span>
                      <span className="block truncate text-xs text-muted">{u.email}</span>
                    </span>
                  }
                />
              );
            })}
          </div>
        </div>
      ) : !principals.groups.length ? (
        <EmptyState title="Noch keine Gruppen">Gruppen legst du unter „Gäste &amp; Gruppen“ an.</EmptyState>
      ) : (
        <div className="max-h-[min(40vh,280px)] overflow-auto rounded-xl border border-border">
          {principals.groups.map((g) => {
            const on = groupIds.includes(g.id);
            return (
              <Checkbox
                key={g.id}
                checked={on}
                onChange={(v) => onChange({ ...value, groupIds: toggle(groupIds, g.id, v) })}
                className={rowClass(on)}
                label={<span className="min-w-0 flex-1 truncate text-sm font-medium">{g.name}</span>}
              />
            );
          })}
        </div>
      )}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}
