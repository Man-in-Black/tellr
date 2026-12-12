/**
 * Anruf-Karte mit Kontext: bei eingehenden Anrufen alle Kontakte mit der Nummer (auf die man Zugriff hat;
 * keiner → „Als Kontakt anlegen“), kompakt die letzte Mail, der nächste Termin und offene
 * Vorgänge (z. B. Tickets) der anrufenden Person – über den Kontakt-Zeitstrahl – sowie „Zeit für das
 * Gespräch buchen“ (startet einen Timer der Zeiterfassung). Nach dem Auflegen fragt der CallService,
 * ob der Timer gestoppt werden soll.
 *
 * Die Karte ist kein Hinweis (Toast), sondern ein eigenes schwebendes Fenster: Es bleibt offen, solange das
 * Gespräch läuft, lässt sich verschieben (Position wird gemerkt) und schließen. Im Bereich „Telefon“
 * zeigt das laufende Gespräch denselben Kontext.
 */
import { useEffect, useMemo, useState, useSyncExternalStore, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Building2, ChevronDown, Clock, GripHorizontal, History, PanelTopOpen, Phone, PhoneIncoming, UserPlus, UserRound, X } from 'lucide-react';
import type { ThreeCxCallerMatch, ThreeCxIncomingCall, TimelineItem, TtStartInput } from '@tellr/shared';
import { Button, Dropdown, Spinner, type MenuItem } from '@/components/ui';
import { useAccountMap, useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { canOpenTimeline, openTimeline, useTimeline } from '@/features/timeline/api';
import { contactKey, useAddressBooks } from '@/features/contacts/api';
import { useCallerMatches, useThreeCxLine } from './api';
import { formatItemDate, itemDate, useOpenItem } from '@/features/timeline/items';
import { useEntryActions, useMasterData, useRecent } from '@/features/timetrack/api';
import { companyPath } from '@/features/companies/api';
import { useExtensions } from '@/modules/context';

/* ───────────── Zustand der Anrufe (Folgemeldungen aktualisieren die offene Karte) ───────────── */

const calls = new Map<string, ThreeCxIncomingCall>();
/** Zeitpunkt der Annahme je Anruf (für die Gesprächsdauer auf der Karte) */
const answeredAt = new Map<string, number>();
/** Aus dem Popup gestartete Timer je Anruf */
const timers = new Map<string, { entryId: string; label: string }>();
/** Gerade als schwebende Karte gezeigte Anrufe (Reihenfolge = Anzeige) */
let openCards: string[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function setCallState(c: ThreeCxIncomingCall) {
  calls.set(c.key, c);
  if (c.state === 'answered' && !answeredAt.has(c.key)) answeredAt.set(c.key, Date.now());
  // Nicht unbegrenzt wachsen lassen
  if (calls.size > 50) {
    const old = calls.keys().next().value!;
    calls.delete(old);
    answeredAt.delete(old);
  }
  emit();
}

/** Timer dieses Anrufs (einmalig) abholen – für „Timer stoppen?“ nach dem Auflegen */
export function takeCallTimer(key: string) {
  const t = timers.get(key);
  timers.delete(key);
  emit();
  return t;
}

/** Selbst geschlossene Karten – gehen bei der nächsten Meldung desselben Anrufs nicht wieder auf */
const closed = new Set<string>();

export const getCallState = (key: string) => calls.get(key)?.state;

/** Karte zeigen (nicht, wenn man sie für diesen Anruf selbst geschlossen hat) */
export function showCallCard(key: string, reopen = false) {
  if (reopen) closed.delete(key);
  if (closed.has(key) || openCards.includes(key)) return;
  openCards = [...openCards, key];
  emit();
}

/** Karte ausblenden (z. B. klingelt zu lange) – bei der Annahme geht sie wieder auf */
export function hideCallCard(key: string) {
  if (!openCards.includes(key)) return;
  openCards = openCards.filter((k) => k !== key);
  emit();
}

/** Anruf vorbei: Karte weg, „selbst geschlossen“ vergessen */
export function forgetCallCard(key: string) {
  closed.delete(key);
  hideCallCard(key);
}

function closeCallCard(key: string) {
  closed.add(key);
  hideCallCard(key);
}

const RING_STALE_MS = 2 * 60_000;

/** Laufender bzw. klingelnder gemeldeter Anruf (der neueste) – für die Markierung am Telefon-Symbol */
export function useLiveCall() {
  return useSyncExternalStore(subscribe, () => {
    let hit: ThreeCxIncomingCall | undefined;
    for (const c of calls.values()) {
      // Klingeln ohne Folgemeldung (z. B. Verbindung kurz weg) nicht ewig anzeigen
      if (c.state === 'answered' || (c.state === 'ringing' && Date.now() - Date.parse(c.at) < RING_STALE_MS)) hit = c;
    }
    return hit;
  });
}

export const callAnsweredAt = (key: string) => answeredAt.get(key);

function useCall(key: string) {
  return useSyncExternalStore(subscribe, () => calls.get(key));
}

function useCallTimer(key: string) {
  return useSyncExternalStore(subscribe, () => timers.get(key));
}

const useOpenCards = () => useSyncExternalStore(subscribe, () => openCards);

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');

/** Gemeldeter Anruf zu einer Gegenstelle (letzte acht Ziffern), der noch nicht vorbei ist */
function findCall(number: string | null) {
  const d = digits(number).slice(-8);
  if (!d) return undefined;
  let hit: ThreeCxIncomingCall | undefined;
  for (const c of calls.values()) if ((c.state === 'ringing' || c.state === 'answered') && digits(c.number).slice(-8) === d) hit = c;
  return hit;
}

/* ───────────── Schwebendes Fenster (verschiebbar, Position wird gemerkt) ───────────── */

/** Abstand zum rechten/oberen Fensterrand in px */
type Pos = { right: number; top: number };
const POS_KEY = 'tellr.threecx.cardPos';
const DEFAULT_POS: Pos = { right: 16, top: 64 };
const EDGE = 8;
const NO_DRAG = 'button, a, input, select, textarea, [role="menu"], [role="menuitem"]';

function loadPos(): Pos {
  try {
    const v = JSON.parse(localStorage.getItem(POS_KEY) ?? 'null') as Partial<Pos> | null;
    if (v && typeof v.right === 'number' && typeof v.top === 'number') return { right: v.right, top: v.top };
  } catch {
    /* ungültig oder nicht verfügbar */
  }
  return DEFAULT_POS;
}

function savePos(pos: Pos) {
  try {
    localStorage.setItem(POS_KEY, JSON.stringify(pos));
  } catch {
    /* egal */
  }
}

/** Fenster sichtbar halten: links/rechts ganz, oben mindestens der Kopf (die Karte wächst nach unten) */
function clampPos(pos: Pos, width: number): Pos {
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, EDGE), Math.max(EDGE, max)));
  return { right: clamp(pos.right, window.innerWidth - width - EDGE), top: clamp(pos.top, window.innerHeight - 80) };
}

/** Alle offenen Anruf-Karten als ein verschiebbarer Stapel (vom CallService eingebunden) */
export function CallWindows() {
  const keys = useOpenCards();
  const [pos, setPos] = useState(loadPos);

  // Browserfenster verkleinert → Karte im sichtbaren Bereich halten
  useEffect(() => {
    const fit = () => setPos((p) => clampPos(p, Math.min(356, window.innerWidth - 32)));
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);

  if (!keys.length) return null;

  // Ziehen erst ab ein paar Pixeln (sonst bleibt es ein Klick); Knöpfe und Links ziehen nicht
  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(NO_DRAG)) return;
    const win = e.currentTarget;
    const rect = win.getBoundingClientRect();
    const start = { x: e.clientX, y: e.clientY, right: window.innerWidth - rect.right, top: rect.top };
    let next: Pos = { right: start.right, top: start.top };
    let moved = false;
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - start.x;
      const dy = ev.clientY - start.y;
      if (!moved) {
        if (Math.hypot(dx, dy) < 5) return;
        moved = true;
        document.body.style.userSelect = 'none';
        win.style.cursor = 'grabbing';
      }
      next = clampPos({ right: start.right - dx, top: start.top + dy }, rect.width);
      win.style.right = `${next.right}px`;
      win.style.top = `${next.top}px`;
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!moved) return;
      document.body.style.userSelect = '';
      win.style.cursor = '';
      // Den Klick nach dem Loslassen schlucken (z. B. auf eine Kontextzeile)
      const swallow = (ev: MouseEvent) => {
        ev.stopPropagation();
        ev.preventDefault();
      };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
      setPos(next);
      savePos(next);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };

  return createPortal(
    <div
      className="fixed z-[65] flex w-[356px] max-w-[calc(100vw-2rem)] touch-none flex-col gap-2"
      style={{ right: pos.right, top: pos.top }}
      onPointerDown={startDrag}
      role="region"
      aria-label="Anrufe"
    >
      {keys.map((k) => (
        <CallContextCard key={k} callKey={k} />
      ))}
    </div>,
    document.body,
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

/** Gesprächsdauer seit der Annahme, sekündlich */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const m = Math.floor(s / 60);
  const text = m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
  return <span className="tabular-nums">{text}</span>;
}

export function CallContextCard({ callKey }: { callKey: string }) {
  const call = useCall(callKey);
  const navigate = useNavigate();
  const timeline = useFeature('timeline');

  if (!call) return null;
  const who = call.name ?? call.number ?? 'Unbekannt';
  const answered = call.state === 'answered';
  const since = answeredAt.get(call.key);
  const details = [call.name ? call.number : null, call.company, call.internal ? 'intern' : null, call.via ? `über ${call.via}` : null].filter(Boolean).join(' · ');
  const withContext = timeline && !call.internal && !!call.number;
  const close = () => closeCallCard(callKey);

  return (
    <div className="animate-scale-in cursor-grab rounded-xl border border-border bg-surface p-3 text-fg shadow-pop">
      <div className="flex items-start gap-2.5">
        <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', answered ? 'bg-success/15 text-success' : 'bg-primary-soft text-primary')}>
          {answered ? <Phone className="h-4 w-4" /> : <PhoneIncoming className="h-4 w-4 animate-pulse" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold">{answered ? `Im Gespräch mit ${who}` : `${who} ruft an`}</div>
          <div className="truncate text-xs text-muted">
            {answered && since !== undefined && (
              <>
                <Elapsed since={since} />
                {details ? ' · ' : ''}
              </>
            )}
            {details || (answered ? '' : 'Eingehender Anruf')}
          </div>
        </div>
        <GripHorizontal className="mt-1 h-3.5 w-3.5 shrink-0 text-muted/60" aria-hidden />
        <button type="button" onClick={close} aria-label="Schließen" title="Schließen (im Bereich „Telefon“ wieder öffnen)" className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <CallerMatches call={call} />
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

/**
 * Kontext zu einem laufenden Gespräch im Bereich „Telefon“ (auch bei ausgehenden Anrufen): letzte Mail,
 * nächster Termin, offene Vorgänge, „Zeit buchen“, Verlauf – und die schwebende Karte wieder öffnen.
 */
export function ActiveCallContext({ participantId, number, name }: { participantId: number; number: string | null; name: string | null }) {
  const timeline = useFeature('timeline');
  const timetrack = useFeature('timetrack');
  const known = useSyncExternalStore(subscribe, () => findCall(number));
  const cardOpen = useSyncExternalStore(subscribe, () => (known ? openCards.includes(known.key) : false));
  const { line } = useThreeCxLine();
  // Ausgehend oder nicht gemeldet: Anruf aus den Angaben der Anlage zusammensetzen
  const call = useMemo<ThreeCxIncomingCall>(
    () =>
      known ?? {
        key: `active-${participantId}`,
        instanceId: line?.instanceId ?? '',
        instanceName: line?.instanceName ?? '',
        state: 'answered',
        number,
        name,
        company: null,
        internal: digits(number).length > 0 && digits(number).length <= 5,
        via: null,
        at: new Date().toISOString(),
      },
    [known, participantId, number, name, line?.instanceId, line?.instanceName],
  );
  const withContext = timeline && !call.internal && !!call.number;
  if (!withContext && !timetrack && (call.internal || !call.number)) return null;
  return (
    <div className="mt-2">
      <CallerMatches call={call} />
      {withContext && <CallContext call={call} />}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        <TimerButton call={call} />
        {withContext && canOpenTimeline() && (
          <Button size="sm" variant="ghost" icon={<History className="h-3.5 w-3.5" />} onClick={() => openTimeline({ phones: [call.number!], name: call.name, company: call.company })}>
            Verlauf
          </Button>
        )}
        {known && !cardOpen && (
          <Button size="sm" variant="ghost" icon={<PanelTopOpen className="h-3.5 w-3.5" />} onClick={() => showCallCard(known.key, true)}>
            Als Fenster
          </Button>
        )}
      </div>
    </div>
  );
}

/* ───────────── Kontakte zur Nummer ───────────── */

const SHOWN_MATCHES = 3;

/**
 * Alle Kontakte mit der Nummer des Anrufers, auf die man Zugriff hat (Klick öffnet den Kontakt); keiner →
 * „Als Kontakt anlegen“. Die Treffer kommen mit der Meldung der Anlage; fehlen sie noch (Suche läuft,
 * ausgehender Anruf), fragt die Karte selbst nach.
 */
function CallerMatches({ call }: { call: ThreeCxIncomingCall }) {
  const navigate = useNavigate();
  const lookup = !call.internal && !!call.number;
  const fetched = useCallerMatches(call.number, call.instanceId || null, lookup && call.matches === undefined);
  const { data: booksData } = useAddressBooks();
  const accountMap = useAccountMap();
  const [all, setAll] = useState(false);
  const books = booksData?.addressBooks ?? [];
  const matches = call.matches ?? fetched.data;

  if (!lookup) return null;
  if (!matches) {
    if (!fetched.isLoading) return null;
    return (
      <div className="mt-2 flex items-center gap-2 text-xs text-muted">
        <Spinner className="h-3 w-3" /> Kontakte werden gesucht …
      </div>
    );
  }
  if (!matches.length) {
    if (!books.some((b) => !b.readOnly)) return null;
    return (
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted">
        <span className="min-w-0 truncate">Kein Kontakt mit dieser Nummer</span>
        <Button size="sm" variant="ghost" icon={<UserPlus className="h-3.5 w-3.5" />} onClick={() => navigate(`/contacts?new=1&phone=${encodeURIComponent(call.number!)}`)}>
          Als Kontakt anlegen
        </Button>
      </div>
    );
  }

  /** Herkunft: Konto bzw. Kontaktquelle (bei mehreren Adressbüchern mit Adressbuch) oder 3CX-Telefonbuch */
  const origin = (m: ThreeCxCallerMatch) => {
    if (!m.contact) return '3CX-Telefonbuch';
    const { accountId, addressBookId } = m.contact;
    const own = books.filter((b) => b.accountId === accountId);
    const book = own.find((b) => b.id === addressBookId);
    return [book?.sourceName ?? accountMap.get(accountId)?.name, own.length > 1 ? book?.name : null].filter(Boolean).join(' · ');
  };
  const shown = all ? matches : matches.slice(0, SHOWN_MATCHES);
  return (
    <div className="mt-2 rounded-lg bg-surface-2 p-2 text-xs">
      <div className="text-muted">{matches.length === 1 ? 'Kontakt' : `Kontakte (${matches.length})`}</div>
      {shown.map((m, i) => {
        const hint = [m.company, origin(m)].filter(Boolean).join(' · ');
        const row = (
          <>
            <UserRound className="h-3 w-3 shrink-0 self-center text-muted" aria-hidden />
            <span className="min-w-0 truncate font-medium">{m.name}</span>
            {hint && <span className="min-w-0 flex-1 truncate text-muted">{hint}</span>}
          </>
        );
        const contact = m.contact;
        return contact ? (
          <button
            key={i}
            type="button"
            title="Kontakt öffnen"
            onClick={() => navigate(`/contacts?q=${encodeURIComponent(m.name)}&id=${encodeURIComponent(contactKey(contact))}`)}
            className="flex w-full min-w-0 items-baseline gap-1.5 text-left hover:underline"
          >
            {row}
          </button>
        ) : (
          <div key={i} className="flex min-w-0 items-baseline gap-1.5">
            {row}
          </div>
        );
      })}
      {matches.length > SHOWN_MATCHES && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-0.5 text-muted hover:text-fg hover:underline">
          {all ? 'Weniger zeigen' : `+ ${matches.length - SHOWN_MATCHES} weitere`}
        </button>
      )}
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
  const domain = data?.subject.domain ?? null;
  const companyName = data?.subject.company || domain;
  const company = domain && companyName ? <CallCompany domain={domain} name={companyName} /> : null;
  if (!ctx.lastMail && !ctx.nextEvent && !ctx.cases.length) return company;
  return (
    <>
    {company}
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
    </>
  );
}

/** Firma des Anrufers: Sprung zur Firmenseite und kompakte Hinweise anderer Module (Monitoring, Fernwartung …) */
function CallCompany({ domain, name }: { domain: string; name: string }) {
  const navigate = useNavigate();
  const companies = useFeature('companies');
  const actions = useExtensions('companyActions');
  if (!companies && !actions.length) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
      {companies && (
        <button type="button" onClick={() => navigate(companyPath(domain))} className="inline-flex min-w-0 items-center gap-1 rounded-md px-1 py-0.5 text-muted hover:bg-hover hover:text-fg" title="Firmenseite öffnen">
          <Building2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{name}</span>
        </button>
      )}
      {actions.map((A, i) => (
        <A key={i} domain={domain} name={name} compact />
      ))}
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
