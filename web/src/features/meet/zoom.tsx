/**
 * Zoom in geteilte Bildschirme – jeder für sich, nur in der eigenen Ansicht (nichts wird übertragen).
 *
 * Mausrad bzw. Zwei-Finger-Geste am Touchpad zoomt um den Mauszeiger, Ziehen verschiebt den Ausschnitt,
 * Doppelklick wechselt zwischen 100 % und 200 % an der Stelle; auf Touch-Geräten mit zwei Fingern.
 * Dazu Knöpfe −/+/zurück in der Kachel. Umgesetzt per CSS-Transform am Video (transform-origin oben links):
 * Verschiebung und Faktor werden so begrenzt, dass das Bild die Kachel nie freigibt.
 */
import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Kacheln dieser Bereiche dürfen zoomen (Bühne bzw. Galerie, nicht die kleine Leiste) */
export const ZoomableContext = createContext(false);

const MIN = 1;
const MAX = 8;
const STEP = 1.5;

interface View {
  s: number;
  x: number;
  y: number;
}
const NONE: View = { s: 1, x: 0, y: 0 };

/** Ausschnitt so begrenzen, dass das vergrößerte Bild die Fläche (w × h) immer ganz bedeckt */
function clamp(v: View, w: number, h: number): View {
  const s = Math.min(MAX, Math.max(MIN, v.s));
  if (s === 1) return NONE;
  return { s, x: Math.min(0, Math.max(w - w * s, v.x)), y: Math.min(0, Math.max(h - h * s, v.y)) };
}

/** Auf Faktor `s` zoomen, Punkt (px, py) – relativ zur Fläche – bleibt dabei an seiner Stelle */
function zoomAt(v: View, s: number, px: number, py: number, w: number, h: number): View {
  const next = Math.min(MAX, Math.max(MIN, s));
  const k = next / v.s;
  return clamp({ s: next, x: px - (px - v.x) * k, y: py - (py - v.y) * k }, w, h);
}

/**
 * Zoom-Zustand einer Kachel. `resetKey`: bei neuer Freigabe (anderer Track) wieder auf 100 %.
 * Liefert den Stil fürs Video und die Ereignis-Fläche (ein Element über dem Video).
 */
export function useZoomPan(enabled: boolean, resetKey: string | undefined) {
  const [view, setView] = useState<View>(NONE);
  const viewRef = useRef(view);
  viewRef.current = view;
  const area = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ dist: number; s: number } | null>(null);

  useEffect(() => setView(NONE), [resetKey, enabled]);

  const size = () => {
    const r = area.current?.getBoundingClientRect();
    return r ? { w: r.width, h: r.height, left: r.left, top: r.top } : null;
  };

  const zoomBy = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const b = size();
    if (!b) return;
    const px = clientX === undefined ? b.w / 2 : clientX - b.left;
    const py = clientY === undefined ? b.h / 2 : clientY - b.top;
    setView((v) => zoomAt(v, v.s * factor, px, py, b.w, b.h));
  }, []);

  // Mausrad: nicht passiv, sonst ließe sich das Scrollen der Seite nicht verhindern
  useEffect(() => {
    const el = area.current;
    if (!el || !enabled) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      // Touchpad-Zoom (ctrlKey) liefert kleine Werte, das Mausrad große
      zoomBy(Math.exp(-dy * (e.ctrlKey ? 0.01 : 0.0025)), e.clientX, e.clientY);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [enabled, zoomBy]);

  // Fenstergröße geändert: Ausschnitt neu begrenzen
  useEffect(() => {
    const el = area.current;
    if (!el || !enabled) return;
    const ro = new ResizeObserver(() => {
      const b = size();
      if (b) setView((v) => (v.s === 1 ? v : clamp(v, b.w, b.h)));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [enabled]);

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    e.currentTarget.setPointerCapture(e.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = { dist: Math.hypot(a!.x - b!.x, a!.y - b!.y) || 1, s: viewRef.current.s };
    }
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const prev = pointers.current.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, cur);
    const b = size();
    if (!b) return;
    if (pointers.current.size >= 2 && gesture.current) {
      // Zwei Finger: Abstand bestimmt den Faktor, Mitte bleibt stehen
      const [p1, p2] = [...pointers.current.values()];
      const dist = Math.hypot(p1!.x - p2!.x, p1!.y - p2!.y);
      const mx = (p1!.x + p2!.x) / 2 - b.left;
      const my = (p1!.y + p2!.y) / 2 - b.top;
      const s = gesture.current.s * (dist / gesture.current.dist);
      setView((v) => zoomAt(v, s, mx, my, b.w, b.h));
      return;
    }
    if (viewRef.current.s === 1) return;
    setView((v) => clamp({ ...v, x: v.x + cur.x - prev.x, y: v.y + cur.y - prev.y }, b.w, b.h));
  };

  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) gesture.current = null;
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    const b = size();
    if (!b) return;
    const px = e.clientX - b.left;
    const py = e.clientY - b.top;
    setView((v) => (v.s > 1 ? NONE : zoomAt(v, 2, px, py, b.w, b.h)));
  };

  const style: CSSProperties | undefined =
    enabled && view.s !== 1 ? { transform: `translate(${view.x}px, ${view.y}px) scale(${view.s})`, transformOrigin: '0 0' } : undefined;

  return {
    enabled,
    scale: view.s,
    style,
    area,
    areaProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: onPointerEnd,
      onPointerCancel: onPointerEnd,
      onDoubleClick,
    },
    zoomIn: () => zoomBy(STEP),
    zoomOut: () => zoomBy(1 / STEP),
    reset: () => setView(NONE),
  };
}

export type ZoomPan = ReturnType<typeof useZoomPan>;

/** Ereignis-Fläche über dem Video und Knöpfe −/%/+/zurück (unten in der Mitte, beim Überfahren bzw. gezoomt sichtbar) */
export function ZoomLayer({ zoom }: { zoom: ZoomPan }) {
  if (!zoom.enabled) return null;
  const zoomed = zoom.scale > 1;
  return (
    <div className="group/zoom absolute inset-0">
      <div
        ref={zoom.area}
        {...zoom.areaProps}
        className={cn('absolute inset-0 touch-none', zoomed ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in')}
        title={zoomed ? 'Ziehen zum Verschieben · Doppelklick: 100 %' : 'Mausrad oder Doppelklick zum Vergrößern – nur bei dir'}
      />
      <div
        className={cn(
          'absolute bottom-10 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full bg-black/70 p-1 text-white shadow-lg ring-1 ring-white/10 transition-opacity',
          zoomed ? 'opacity-100' : 'opacity-0 group-hover/zoom:opacity-100 focus-within:opacity-100',
        )}
      >
        <ZoomButton label="Verkleinern" onClick={zoom.zoomOut} disabled={!zoomed}>
          <Minus className="h-4 w-4" />
        </ZoomButton>
        <span className="min-w-12 text-center text-xs tabular-nums">{Math.round(zoom.scale * 100)} %</span>
        <ZoomButton label="Vergrößern" onClick={zoom.zoomIn} disabled={zoom.scale >= MAX}>
          <Plus className="h-4 w-4" />
        </ZoomButton>
        {zoomed && (
          <ZoomButton label="Zurück auf 100 %" onClick={zoom.reset}>
            <RotateCcw className="h-4 w-4" />
          </ZoomButton>
        )}
      </div>
    </div>
  );
}

function ZoomButton({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-white/15 disabled:opacity-40 disabled:hover:bg-transparent"
    >
      {children}
    </button>
  );
}
