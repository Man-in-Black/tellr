/**
 * Anruf-Popup mit Kontext: bei eingehenden Anrufen kompakt die letzte Mail, der nächste Termin und offene
 * Vorgänge (z. B. Tickets) der anrufenden Person – über den Kontakt-Zeitstrahl – sowie „Zeit für das
 * Gespräch buchen“ (startet einen Timer der Zeiterfassung). Nach dem Auflegen fragt der CallService,
 * ob der Timer gestoppt werden soll.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ChevronDown, Clock, History, Phone, PhoneIncoming, X } from 'lucide-react';
import type { ThreeCxIncomingCall, TimelineItem, TtStartInput } from '@tellr/shared';
import { Button, Dropdown, Spinner, type MenuItem } from '@/components/ui';
import { useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { canOpenTimeline, openTimeline, useTimeline } from '@/features/timeline/api';
import { formatItemDate, itemDate, useOpenItem } from '@/features/timeline/items';
import { useEntryActions, useMasterData, useRecent } from '@/features/timetrack/api';

/* ───────────── Zustand der Anrufe (Folgemeldungen aktualisieren die offene Karte) ───────────── */

const calls = new Map<string, ThreeCxIncomingCall>();
/** Aus dem Popup gestartete Timer je Anruf */
const timers = new Map<string, { entryId: string; label: string }>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function setCallState(c: ThreeCxIncomingCall) {
  calls.set(c.key, c);
  // Nicht unbegrenzt wachsen lassen
  if (calls.size > 50) calls.delete(calls.keys().next().value!);
  emit();
}

/** Timer dieses Anrufs (einmalig) abholen – für „Timer stoppen?“ nach dem Auflegen */
export function takeCallTimer(key: string) {
  const t = timers.get(key);
  timers.delete(key);
  emit();
  return t;
}

function useCall(key: string) {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => calls.get(key),
  );
}

function useCallTimer(key: string) {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => timers.get(key),
  );
}

/* ───────────── Karte ───────────── */

const norm = (s: string | null | undefined) =>
  (s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/\b(gmbh|mbh|ug|ag|kg|ohg|gbr|co)\b/g, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();

/** Firmenname und Kundenname passen grob zueinander */
const sameCompany = (a: string | null | undefined, b: string | null | undefined) => {
  const x = norm(a);
  const y = norm(b);
  return x.length >= 3 && y.length >= 3 && (x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `));
};

export function CallContextCard({ callKey, toastId }: { callKey: string; toastId: string | number }) {
  const call = useCall(callKey);
  const navigate = useNavigate();
  const timeline = useFeature('timeline');
  const ref = useRef<HTMLDivElement>(null);
  const shown = !!call;

  // sonner misst die Höhe eines Toasts nur, wenn er neu gesetzt wird, und gibt sie ihm beim Aufklappen
  // (Maus darüber) fest vor. Die Karte wächst aber, sobald der Kontext geladen ist – mit der alten Höhe
  // rutscht sie unter der Maus weg, der Stapel klappt zu, die Karte rutscht zurück: Flackern.
  // Deshalb bei Größenänderungen den Toast mit gleicher ID neu setzen, damit sonner neu misst.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let last = -1;
    const ro = new ResizeObserver(() => {
      const h = el.offsetHeight;
      if (last >= 0 && h !== last && toast.getToasts().some((t) => t.id === toastId)) {
        toast.custom((id) => <CallContextCard callKey={callKey} toastId={id} />, { id: toastId });
      }
      last = h;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [callKey, toastId, shown]);

  if (!call) return null;
  const who = call.name ?? call.number ?? 'Unbekannt';
  const answered = call.state === 'answered';
  const details = [call.name ? call.number : null, call.company, call.internal ? 'intern' : null, call.via ? `über ${call.via}` : null].filter(Boolean).join(' · ');
  const withContext = timeline && !call.internal && !!call.number;
  const close = () => toast.dismiss(toastId);

  return (
    <div ref={ref} className="w-[356px] max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-surface p-3 text-fg shadow-pop">
      <div className="flex items-start gap-2.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', answered ? 'bg-success/15 text-success' : 'bg-primary-soft text-primary')}>
          {answered ? <Phone className="h-4 w-4" /> : <PhoneIncoming className="h-4 w-4 animate-pulse" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{answered ? `Im Gespräch mit ${who}` : `${who} ruft an`}</div>
          <div className="truncate text-xs text-muted">{details || 'Eingehender Anruf'}</div>
        </div>
        <button type="button" onClick={close} aria-label="Schließen" className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {withContext && <CallContext call={call} />}

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <TimerButton call={call} />
        {withContext && canOpenTimeline() && (
          <Button size="sm" variant="ghost" icon={<History className="h-3.5 w-3.5" />} onClick={() => openTimeline({ phones: [call.number!], name: call.name, company: call.company })}>
            Verlauf
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          icon={<Phone className="h-3.5 w-3.5" />}
          onClick={() => {
            navigate('/phone');
            if (!answered) close();
          }}
        >
          Telefon
        </Button>
      </div>
    </div>
  );
}

/** Letzte Mail, nächster Termin und offene Vorgänge der anrufenden Person */
function CallContext({ call }: { call: ThreeCxIncomingCall }) {
  const { data, isLoading } = useTimeline({ phones: [call.number!], name: call.name, company: call.company }, 'person', { limit: 30, timeoutMs: 5000 });
  const open = useOpenItem();
  const ctx = useMemo(() => {
    const items = data?.items ?? [];
    const now = Date.now();
    const lastMail = items.find((i) => i.type === 'mail' && itemDate(i.at).getTime() <= now);
    const nextEvent = items.filter((i) => i.type === 'event' && itemDate(i.at).getTime() > now).pop();
    const labels = new Map((data?.sources ?? []).map((s) => [s.id, s.label]));
    // Offene Vorgänge je Quelle (z. B. Tickets), höchstens drei
    const cases = items.filter((i) => i.type === 'case' && i.open).slice(0, 3);
    const casesLabel = cases.length ? (labels.get(cases[0]!.source) ?? 'Vorgänge') : null;
    const allCases = items.filter((i) => i.type === 'case' && i.open).length;
    return { lastMail, nextEvent, cases, casesLabel, allCases };
  }, [data]);

  if (isLoading) {
    return (
      <div className="mt-2 flex items-center gap-2 text-xs text-muted">
        <Spinner className="h-3 w-3" /> Kontext wird geladen …
      </div>
    );
  }
  if (!ctx.lastMail && !ctx.nextEvent && !ctx.cases.length) return null;
  return (
    <div className="mt-2 space-y-1 rounded-lg bg-surface-2 p-2 text-xs">
      {ctx.lastMail && <ContextLine label="Letzte Mail" item={ctx.lastMail} onOpen={open} />}
      {ctx.nextEvent && <ContextLine label="Nächster Termin" item={ctx.nextEvent} onOpen={open} />}
      {ctx.cases.length > 0 && (
        <div>
          <div className="text-muted">
            Offene {ctx.casesLabel} ({ctx.allCases})
          </div>
          {ctx.cases.map((i) => (
            <button key={i.id} type="button" onClick={() => open(i)} className="block w-full truncate text-left hover:underline">
              {i.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ContextLine({ label, item, onOpen }: { label: string; item: TimelineItem; onOpen: (i: TimelineItem) => void }) {
  return (
    <button type="button" onClick={() => onOpen(item)} className="flex w-full min-w-0 items-baseline gap-1.5 text-left hover:underline">
      <span className="shrink-0 text-muted">{label}:</span>
      <span className="min-w-0 flex-1 truncate">{item.title}</span>
      <span className="shrink-0 tabular-nums text-muted">{formatItemDate(item.at)}</span>
    </button>
  );
}

/* ───────────── Zeit buchen ───────────── */

interface Choice {
  label: string;
  input: Omit<TtStartInput, 'description'>;
}

/** „Zeit für das Gespräch buchen“: Timer „Telefonat mit …“ auf das passende Projekt (Firma) bzw. das zuletzt genutzte */
function TimerButton({ call }: { call: ThreeCxIncomingCall }) {
  const enabled = useFeature('timetrack');
  const running = useCallTimer(call.key);
  const { data: master } = useMasterData();
  const { data: recent } = useRecent();
  const { start, stop } = useEntryActions();
  const navigate = useNavigate();

  const choices = useMemo<Choice[]>(() => {
    if (!master) return [];
    const out: Choice[] = [];
    const seen = new Set<string>();
    const add = (c: Choice) => {
      if (seen.has(c.input.projectId) || out.length >= 8) return;
      seen.add(c.input.projectId);
      out.push(c);
    };
    const customers = new Map(master.customers.map((c) => [c.id, c]));
    // Projekte der Firma des Anrufers zuerst
    if (call.company) {
      for (const p of master.projects) {
        const cust = customers.get(p.customerId);
        if (p.visible && cust?.visible && sameCompany(cust.name, call.company)) add({ label: `${cust.name} · ${p.name}`, input: { projectId: p.id } });
      }
    }
    for (const r of recent ?? []) add({ label: `${r.customerName} · ${r.projectName}${r.activityName ? ` · ${r.activityName}` : ''}`, input: { projectId: r.projectId, activityId: r.activityId } });
    return out;
  }, [master, recent, call.company]);

  if (!enabled) return null;
  const description = `Telefonat mit ${call.name ?? call.number ?? 'Unbekannt'}`;

  if (running) {
    return (
      <Button size="sm" variant="secondary" icon={<Clock className="h-3.5 w-3.5 text-success" />} loading={stop.isPending} onClick={() => stop.mutate(running.entryId, { onSuccess: () => takeCallTimer(call.key) })}>
        Timer stoppen
      </Button>
    );
  }

  const book = async (c: Choice | undefined) => {
    if (!c) {
      toast.info('Für den Timer fehlt ein Projekt – bitte in der Zeiterfassung zuerst einen Eintrag anlegen');
      navigate('/time');
      return;
    }
    const entry = await start.mutateAsync({ ...c.input, description }).catch(() => null);
    if (!entry) return;
    timers.set(call.key, { entryId: entry.id, label: `${description} (${entry.projectName})` });
    emit();
    toast.success(`Timer läuft: ${description}`, { description: `${entry.customerName} · ${entry.projectName}` });
  };

  const items: MenuItem[] = choices.map((c, i) => ({ label: c.label, onClick: () => void book(c), checked: i === 0 }));
  return (
    <div className="inline-flex">
      <Button
        size="sm"
        variant="primary"
        className={choices.length > 1 ? 'rounded-r-none' : undefined}
        icon={<Clock className="h-3.5 w-3.5" />}
        loading={start.isPending}
        title={choices[0] ? `Timer auf ${choices[0].label}` : undefined}
        onClick={() => void book(choices[0])}
      >
        Zeit buchen
      </Button>
      {choices.length > 1 && (
        <Dropdown
          align="left"
          side="top"
          items={items}
          trigger={
            <Button size="sm" variant="primary" className="rounded-l-none border-l border-white/25 px-1.5" aria-label="Projekt wählen">
              <ChevronDown className="h-3.5 w-3.5" />
            </Button>
          }
        />
      )}
    </div>
  );
}
