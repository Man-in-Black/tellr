/**
 * Markierungen am Telefon-Symbol (Navigation und Seitenleiste rechts):
 *  – Zähler verpasster Anrufe seit dem letzten Blick in „Telefon“ (Badge, je Gerät gemerkt)
 *  – Punkt während eines Anrufs: pulsierend beim Klingeln, grün im Gespräch; in der aufgeklappten
 *    Navigation darunter „Im Gespräch mit … 3:12“
 */
import { useSyncExternalStore } from 'react';
import { NavLink } from 'react-router-dom';
import type { ThreeCxIncomingCall } from '@tellr/shared';
import { cn } from '@/lib/utils';
import { callAnsweredAt, Elapsed, useLiveCall } from './CallContextCard';

/* ───────────── Verpasste Anrufe ───────────── */

const MISSED_KEY = 'tellr.threecx.missed';
const listeners = new Set<() => void>();

function loadMissed(): number {
  try {
    const n = Number(localStorage.getItem(MISSED_KEY) ?? 0);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

let missed = loadMissed();

function setMissed(n: number) {
  if (n === missed) return;
  missed = n;
  try {
    localStorage.setItem(MISSED_KEY, String(n));
  } catch {
    /* dann nur bis zum Neuladen */
  }
  listeners.forEach((l) => l());
}

// Andere Tabs desselben Browsers mitziehen (z. B. dort „Telefon“ geöffnet)
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== MISSED_KEY) return;
    missed = loadMissed();
    listeners.forEach((l) => l());
  });
}

export const bumpMissedCalls = () => setMissed(missed + 1);
/** „Telefon“ angesehen → Zähler zurücksetzen */
export const clearMissedCalls = () => setMissed(0);

/** Badge am Telefon-Symbol (NavItem/SidePanelDef.useBadge) */
export function useMissedCalls(): number {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => missed,
  );
}

/* ───────────── Laufender Anruf ───────────── */

const callTitle = (c: ThreeCxIncomingCall) => {
  const who = c.name ?? c.number ?? 'Unbekannt';
  return c.state === 'answered' ? `Im Gespräch mit ${who}` : `${who} ruft an`;
};

function CallDot({ call, className }: { call: ThreeCxIncomingCall; className: string }) {
  const answered = call.state === 'answered';
  return (
    <span className={cn('pointer-events-none absolute flex', className)} title={callTitle(call)} aria-label={callTitle(call)}>
      <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', answered ? 'bg-success' : 'bg-warning')} />
      <span className={cn('relative inline-flex h-full w-full rounded-full ring-2 ring-sidebar', answered ? 'bg-success' : 'bg-warning')} />
    </span>
  );
}

/** Navigation links: Punkt am Symbol bzw. aufgeklappt eine Zeile unter dem Eintrag */
export function PhoneNavStatus({ variant }: { variant: 'rail' | 'dot' | 'icon' }) {
  const call = useLiveCall();
  if (!call) return null;
  if (variant === 'dot') return <CallDot call={call} className="bottom-1 right-1.5 h-2.5 w-2.5" />;
  if (variant === 'icon') return <CallDot call={call} className="-bottom-1 -right-1.5 h-2.5 w-2.5" />;
  const answered = call.state === 'answered';
  const since = callAnsweredAt(call.key);
  return (
    <NavLink to="/phone" className="-mt-0.5 mb-1 flex items-center gap-1.5 rounded-lg py-1 pl-[2.375rem] pr-2.5 text-xs hover:bg-hover" title={callTitle(call)}>
      <span className="relative flex h-1.5 w-1.5 shrink-0">
        <span className={cn('absolute inline-flex h-full w-full animate-ping rounded-full opacity-60', answered ? 'bg-success' : 'bg-warning')} />
        <span className={cn('relative inline-flex h-1.5 w-1.5 rounded-full', answered ? 'bg-success' : 'bg-warning')} />
      </span>
      <span className="min-w-0 flex-1 truncate text-fg/80">{call.name ?? call.number ?? 'Unbekannt'}</span>
      <span className={cn('shrink-0 font-mono tabular-nums', answered ? 'text-success' : 'text-warning')}>{answered && since !== undefined ? <Elapsed since={since} /> : 'klingelt'}</span>
    </NavLink>
  );
}

/** Seitenleiste rechts (SidePanelDef.Status) */
export function PhonePanelStatus({ small }: { small?: boolean }) {
  const call = useLiveCall();
  if (!call) return null;
  return <CallDot call={call} className={small ? '-bottom-1 -right-2 h-2.5 w-2.5' : 'bottom-1 right-1 h-2.5 w-2.5'} />;
}
