/**
 * Zoom für Nachrichteninhalte (Text und Bilder) – Strg + Mausrad bzw. Zwei-Finger-Geste am Touchpad,
 * Strg + Plus/Minus/0 im Inhalt und die Knöpfe am Rand der Nachricht.
 *
 * Eine Stufe für alle Nachrichten (wie der Browser-Zoom je Seite), im Browser gemerkt – reine
 * Oberflächen-Vorliebe, bleibt beim Abmelden erhalten. Umgesetzt per CSS `zoom` am body des
 * Mail-iframes (MailFrame mit `zoomable`): Text bricht neu um, Bilder wachsen mit, auch über die
 * Breite hinaus (dann horizontal scrollbar).
 */
import { useSyncExternalStore } from 'react';
import { Minus, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';

const KEY = 'tellr.mail.zoom';
export const MAIL_ZOOM_STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MIN = MAIL_ZOOM_STEPS[0];
const MAX = MAIL_ZOOM_STEPS[MAIL_ZOOM_STEPS.length - 1];

function load(): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v >= MIN && v <= MAX ? v : 1;
  } catch {
    return 1;
  }
}

let zoom = load();
const listeners = new Set<() => void>();

function set(next: number) {
  next = Math.min(MAX, Math.max(MIN, Math.round(next * 100) / 100));
  if (next === zoom) return;
  zoom = next;
  try {
    if (next === 1) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, String(next));
  } catch {
    /* egal */
  }
  listeners.forEach((l) => l());
}

export const zoomMailIn = () => set(MAIL_ZOOM_STEPS.find((s) => s > zoom + 0.001) ?? MAX);
export const zoomMailOut = () => set([...MAIL_ZOOM_STEPS].reverse().find((s) => s < zoom - 0.001) ?? MIN);
export const resetMailZoom = () => set(1);

const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
};

export function useMailZoom(): number {
  return useSyncExternalStore(subscribe, () => zoom);
}

const STYLE_ID = 'tellr-mail-zoom';

/**
 * Stufe im Mail-Dokument setzen. Bilder dürfen mit dem Zoom über die Rahmenbreite hinaus wachsen
 * (max-width im gezoomten body gemessen) – sonst blieben große Bilder bei 100 % Breite stehen.
 */
export function applyMailZoom(doc: Document, z: number) {
  let style = doc.getElementById(STYLE_ID);
  if (z === 1) {
    style?.remove();
    return;
  }
  if (!style) {
    style = doc.createElement('style');
    style.id = STYLE_ID;
    (doc.head ?? doc.documentElement).appendChild(style);
  }
  style.textContent = `body { zoom: ${z}; } img { max-width: calc(100% * ${z}); }`;
}

/**
 * Strg + Mausrad und Strg + Plus/Minus/0 im Mail-Dokument abfangen (sonst zoomt der Browser die ganze App).
 * Mausrad: höchstens eine Stufe je Ereignis; die kleinen Schritte der Touchpad-Geste werden gesammelt.
 */
export function attachMailZoomHandlers(target: Document | HTMLElement): () => void {
  let acc = 0;
  let last = 0;
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    if (e.timeStamp - last > 300) acc = 0;
    last = e.timeStamp;
    acc += e.deltaMode === 0 ? e.deltaY : e.deltaY * 40;
    if (Math.abs(acc) < 40) return;
    if (acc < 0) zoomMailIn();
    else zoomMailOut();
    acc = 0;
  };
  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
    if (e.key === '+' || e.key === '=') zoomMailIn();
    else if (e.key === '-') zoomMailOut();
    else if (e.key === '0') resetMailZoom();
    else return;
    e.preventDefault();
  };
  const wheel = onWheel as EventListener;
  const key = onKey as EventListener;
  target.addEventListener('wheel', wheel, { passive: false });
  target.addEventListener('keydown', key);
  return () => {
    target.removeEventListener('wheel', wheel);
    target.removeEventListener('keydown', key);
  };
}

/**
 * Knöpfe −/Stufe/+ am Rand des Nachrichteninhalts. Sichtbar beim Überfahren (Elternelement mit
 * `group/mail`) und immer, solange nicht 100 % eingestellt sind. Klick auf die Stufe = Originalgröße.
 */
export function MailZoomControl({ className }: { className?: string }) {
  const z = useMailZoom();
  const zoomed = z !== 1;
  const btn = 'flex h-6 w-6 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:hover:bg-transparent';
  return (
    <div
      className={cn(
        'flex items-center rounded-full border border-border bg-surface/95 p-0.5 text-xs shadow-sm backdrop-blur transition-opacity',
        zoomed ? 'opacity-100' : 'opacity-0 focus-within:opacity-100 group-hover/mail:opacity-100',
        className,
      )}
    >
      <button type="button" className={btn} onClick={zoomMailOut} disabled={z <= MIN} aria-label="Verkleinern" title="Verkleinern (Strg + Mausrad)">
        <Minus className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        className="min-w-[3rem] rounded-full px-1 text-center tabular-nums text-muted hover:bg-surface-2 hover:text-fg"
        onClick={resetMailZoom}
        title="Originalgröße (Strg + 0)"
      >
        {Math.round(z * 100)} %
      </button>
      <button type="button" className={btn} onClick={zoomMailIn} disabled={z >= MAX} aria-label="Vergrößern" title="Vergrößern (Strg + Mausrad)">
        <Plus className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

/** Leiste für die Knöpfe: klebt beim Scrollen oben rechts im Nachrichteninhalt, nimmt selbst keinen Platz ein */
export function MailZoomBar() {
  return (
    <div className="pointer-events-none sticky top-2 z-10 flex h-0 items-start justify-end pr-2">
      <MailZoomControl className="pointer-events-auto mt-2" />
    </div>
  );
}
