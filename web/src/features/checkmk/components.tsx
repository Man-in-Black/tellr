/** Bausteine der Checkmk-Anbindung: Zustand, Problemzeile mit Aktionen, Dialog für die Firmen-Zuordnung. */
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { formatDistanceToNowStrict } from 'date-fns';
import { de } from 'date-fns/locale';
import { Building2, CheckCheck, Server, Clock, ExternalLink, LifeBuoy, MoreHorizontal, Plus, Trash2, Wrench } from 'lucide-react';
import { CHECKMK_MAPPING_LABELS, CHECKMK_STATE_LABELS, type CheckmkMapping, type CheckmkMappingKind, type CheckmkProblem, type CheckmkState } from '@tellr/shared';
import { Badge, Button, Dropdown, Field, IconButton, Input, Modal, Select, Spinner, type MenuItem } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { cn, openExternal } from '@/lib/utils';
import { companyPath } from '@/features/companies/api';
import { NewTicketDialog } from '@/features/zammad/NewTicketDialog';
import { useCheckmkActions, useCheckmkConfig, useMappingOptions } from './api';

const STATE_TONE: Record<CheckmkState, string> = {
  up: 'bg-success/15 text-success',
  ok: 'bg-success/15 text-success',
  pending: 'bg-surface-2 text-muted',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
  unknown: 'bg-orange-500/15 text-orange-700 dark:text-orange-400',
  crit: 'bg-danger/15 text-danger',
  down: 'bg-danger/15 text-danger',
  unreachable: 'bg-danger/15 text-danger',
};

export function StateBadge({ state, className }: { state: CheckmkState; className?: string }) {
  return (
    <span className={cn('inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold tracking-wide', STATE_TONE[state], className)}>
      {CHECKMK_STATE_LABELS[state]}
    </span>
  );
}

const since = (iso: string | null) => (iso ? formatDistanceToNowStrict(new Date(iso), { locale: de }) : null);

const DOWNTIMES: { label: string; minutes: number }[] = [
  { label: '1 Stunde', minutes: 60 },
  { label: '4 Stunden', minutes: 240 },
  { label: 'Bis morgen (24 Stunden)', minutes: 24 * 60 },
  { label: '1 Woche', minutes: 7 * 24 * 60 },
];

/** Problemzeile: Zustand, Host/Service, Ausgabe, Firmen und Aktionen (quittieren, Wartung, Ticket, in Checkmk) */
export function ProblemRow({ problem: p, showCompanies = true, showInstance, highlight }: { problem: CheckmkProblem; showCompanies?: boolean; showInstance?: boolean; highlight?: boolean }) {
  const a = useCheckmkActions();
  const zammad = useFeature('zammad');
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState(false);

  const run = async (fn: () => Promise<void>, done: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const handled = p.acknowledged || p.downtime;
  const what = p.service ? `${p.host}: ${p.service}` : p.host;
  const items: MenuItem[] = [
    ...DOWNTIMES.map((d) => ({ label: `Wartung: ${d.label}`, icon: <Wrench />, onClick: () => void run(() => a.downtime(p, d.minutes), `Wartung für ${what} eingeplant`) })),
    { divider: true, label: '' },
    ...(zammad ? [{ label: 'Zammad-Ticket anlegen …', icon: <LifeBuoy />, onClick: () => setTicket(true) }] : []),
    { label: 'In Checkmk öffnen', icon: <ExternalLink />, onClick: () => openExternal(p.url) },
  ];

  return (
    <li className={cn('flex items-start gap-2.5 rounded-lg px-2 py-2', handled && 'opacity-70', highlight && 'bg-primary-soft/60')}>
      <StateBadge state={p.state} className="mt-0.5 w-[58px] justify-center" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5">
          <span className="truncate text-sm font-medium">{p.hostAlias ? `${p.hostAlias} (${p.host})` : p.host}</span>
          {p.service && <span className="truncate text-sm text-fg/85">· {p.service}</span>}
          {showInstance && <InstanceTag name={p.instanceName} className="self-center" />}
        </div>
        {p.output && <div className="line-clamp-2 break-words text-xs text-muted">{p.output}</div>}
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {since(p.since) && (
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" /> seit {since(p.since)}
            </span>
          )}
          {p.acknowledged && (
            <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">
              quittiert
            </Badge>
          )}
          {p.downtime && (
            <Badge tone="info" className="px-1.5 py-0 text-[10px]">
              Wartung
            </Badge>
          )}
          {showCompanies &&
            p.domains.map((d) => (
              <Link key={d} to={companyPath(d)} className="inline-flex items-center gap-0.5 rounded px-1 hover:bg-hover hover:text-fg">
                <Building2 className="h-3 w-3" /> {d}
              </Link>
            ))}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {busy ? (
          <Spinner className="m-1.5 h-4 w-4" />
        ) : (
          !p.acknowledged && (
            <IconButton label="Quittieren" size="icon-sm" onClick={() => void run(() => a.acknowledge(p), `${what} quittiert`)}>
              <CheckCheck className="h-4 w-4" />
            </IconButton>
          )
        )}
        <Dropdown
          align="right"
          trigger={
            <IconButton label="Weitere Aktionen" size="icon-sm" disabled={busy}>
              <MoreHorizontal className="h-4 w-4" />
            </IconButton>
          }
          items={items}
        />
      </div>
      {zammad && (
        <NewTicketDialog
          open={ticket}
          onClose={() => setTicket(false)}
          initial={{
            title: `${CHECKMK_STATE_LABELS[p.state]}: ${what}`,
            text: [`Checkmk meldet ${CHECKMK_STATE_LABELS[p.state]} für ${what}${p.since ? ` seit ${new Date(p.since).toLocaleString('de-DE')}` : ''}.`, p.output, p.url].filter(Boolean).join('\n\n'),
          }}
        />
      )}
    </li>
  );
}

/** Checkmk-Site (Instanz) als Kennzeichen – bei mehreren Sites an jedem Problem und Host */
export function InstanceTag({ name, className }: { name: string; className?: string }) {
  return (
    <span
      title={`Checkmk-Site: ${name}`}
      className={cn('inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-surface-2 px-1.5 py-px text-[11px] font-medium text-fg/80', className)}
    >
      <Server className="h-3 w-3 text-muted" />
      {name}
    </span>
  );
}

/** Zusammenfassung „x Probleme“ als Farbpunkt + Text (Anrufkarte, Firmenkopf) */
export function ProblemSummary({ problems, className }: { problems: CheckmkProblem[]; className?: string }) {
  const open = problems.filter((p) => !p.acknowledged && !p.downtime);
  const worst = open.find((p) => p.state !== 'warn') ? 'danger' : open.length ? 'warning' : 'neutral';
  if (!problems.length) return null;
  return (
    <span className={cn('inline-flex items-center gap-1', className)}>
      <span className={cn('h-2 w-2 rounded-full', worst === 'danger' ? 'bg-danger' : worst === 'warning' ? 'bg-amber-500' : 'bg-muted')} />
      {open.length ? `${open.length} ${open.length === 1 ? 'offenes Problem' : 'offene Probleme'}` : `${problems.length} behandelt`}
    </span>
  );
}

/* ───────────── Zuordnung Firma ↔ Hosts ───────────── */

const KIND_HINT: Record<CheckmkMappingKind, string> = {
  folder: 'Ordner in Checkmk, z. B. kunden/muster – mit allen Unterordnern',
  label: 'Host-Label als Schlüssel:Wert, z. B. kunde:muster',
  hostgroup: 'Name der Host-Gruppe',
  host: 'Host-Name, * als Platzhalter, z. B. muster-*',
};

export function MappingDialog({ open, onClose, domain, name, current }: { open: boolean; onClose: () => void; domain: string; name: string; current: CheckmkMapping[] }) {
  const { data: cfg } = useCheckmkConfig();
  const instances = cfg?.ready ?? [];
  const a = useCheckmkActions();
  const [rows, setRows] = useState<{ instanceId: string; kind: CheckmkMappingKind; value: string }[]>([]);
  const [saving, setSaving] = useState(false);
  const [optFor, setOptFor] = useState<string | null>(null);
  const options = useMappingOptions(open ? optFor : null);

  useEffect(() => {
    if (!open) return;
    const first = instances[0]?.id ?? '';
    setRows(current.length ? current.map((m) => ({ instanceId: m.instanceId, kind: m.kind, value: m.value })) : [{ instanceId: first, kind: 'folder', value: '' }]);
    setOptFor(first || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const listId = `checkmk-opts-${domain}`;
  const suggestions = useMemo(() => {
    const kind = rows.find((r) => r.instanceId === optFor)?.kind ?? 'folder';
    return kind === 'folder' ? (options.data?.folders ?? []) : kind === 'hostgroup' ? (options.data?.hostgroups ?? []) : [];
  }, [options.data, rows, optFor]);

  const set = (i: number, patch: Partial<(typeof rows)[number]>) => {
    setRows((list) => list.map((r, j) => (j === i ? { ...r, ...patch } : r)));
    if (patch.instanceId) setOptFor(patch.instanceId);
  };
  const save = async () => {
    setSaving(true);
    try {
      await a.saveMappings(
        domain,
        rows.filter((r) => r.value.trim() && r.instanceId).map((r) => ({ ...r, value: r.value.trim() })),
      );
      toast.success('Zuordnung gespeichert');
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title={`Monitoring für ${name}`}
      description="Welche Hosts in Checkmk gehören zu dieser Firma? Die Zuordnung gilt für alle, die die Site nutzen – Checkmk selbst bleibt unverändert."
      footer={
        <>
          <Button onClick={onClose} disabled={saving}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving} icon={saving ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
            Speichern
          </Button>
        </>
      }
    >
      <datalist id={listId}>
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      <div className="space-y-2">
        {rows.map((r, i) => (
          <div key={i} className="flex flex-wrap items-end gap-1.5 rounded-xl border border-border p-2 sm:flex-nowrap">
            {instances.length > 1 && (
              <Field label={i === 0 ? 'Site' : undefined} className="w-full sm:w-36">
                <Select value={r.instanceId} onChange={(e) => set(i, { instanceId: e.target.value })}>
                  {instances.map((inst) => (
                    <option key={inst.id} value={inst.id}>
                      {inst.name}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field label={i === 0 ? 'Art' : undefined} className="w-full sm:w-36">
              <Select
                value={r.kind}
                onChange={(e) => {
                  set(i, { kind: e.target.value as CheckmkMappingKind });
                  setOptFor(r.instanceId);
                }}
              >
                {(Object.keys(CHECKMK_MAPPING_LABELS) as CheckmkMappingKind[]).map((k) => (
                  <option key={k} value={k}>
                    {CHECKMK_MAPPING_LABELS[k]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={i === 0 ? 'Wert' : undefined} className="min-w-0 flex-1">
              <Input
                value={r.value}
                list={r.kind === 'folder' || r.kind === 'hostgroup' ? listId : undefined}
                onFocus={() => setOptFor(r.instanceId)}
                onChange={(e) => set(i, { value: e.target.value })}
                placeholder={KIND_HINT[r.kind]}
                title={KIND_HINT[r.kind]}
                className="font-mono text-sm"
              />
            </Field>
            <IconButton label="Entfernen" size="icon-sm" className="mb-1.5" onClick={() => setRows((list) => list.filter((_, j) => j !== i))}>
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </div>
        ))}
        <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setRows((list) => [...list, { instanceId: instances[0]?.id ?? '', kind: 'folder', value: '' }])}>
          Weitere Zuordnung
        </Button>
        {options.error && <p className="text-xs text-muted">Ordner und Gruppen konnten nicht geladen werden ({errorMessage(options.error)}) – Werte bitte von Hand eintragen.</p>}
      </div>
    </Modal>
  );
}
