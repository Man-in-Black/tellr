/**
 * Oberfläche der Fernsteuerung (Abgleich in remote-control.ts):
 * - Zusehende: „Steuerung anfragen“ in der geteilten Kachel, solange man steuert eine Eingabefläche über dem Video
 *   (Maus, Mausrad, Tastatur) mit Leiste „Du steuerst … – Beenden“.
 * - Teilende: Hinweis „… möchte deinen Bildschirm steuern“ mit Erlauben/Ablehnen, im Kopf des Anrufs „… steuert –
 *   Beenden“. Die Desktop-App zeigt zusätzlich eine eigene Leiste auf dem Bildschirm.
 */
import { createContext, useContext, useEffect, useRef, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { Hand, Loader2, MousePointer2, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCoarsePointer } from '@/lib/useIsMobile';
import { showSystemNotification } from '@/features/notifications/push';
import { denyText, REQUEST_TIMEOUT_MS, type RemoteControlSync, type RemoteState } from './remote-control';

export const RemoteContext = createContext<RemoteControlSync | null>(null);

const EMPTY: RemoteState = { requested: null, controlling: null, controller: null, controlledBy: {} };
const noop = () => () => undefined;

export function useRemoteState(sync: RemoteControlSync | null): RemoteState {
  return useSyncExternalStore(sync?.subscribe ?? noop, sync?.snapshot ?? (() => EMPTY));
}

/**
 * Hinweise rund um die Fernsteuerung (im Anruf, unabhängig von der Ansicht): Anfragen an mich, Ablehnungen meiner
 * Anfragen, Ende der Steuerung
 */
export function useRemoteNotices(sync: RemoteControlSync, nameOf: (identity: string) => string, title: string, focused: () => boolean) {
  useEffect(() => {
    const offRequest = sync.onRequest(({ identity, guest }) => {
      const name = nameOf(identity);
      const id = `meet-remote-${identity}`;
      let answered = false;
      toast(`${name} möchte deinen Bildschirm steuern`, {
        id,
        duration: REQUEST_TIMEOUT_MS,
        description: guest
          ? 'Gast – der Name ist nicht überprüft. Erlauben gibt Maus und Tastatur deines geteilten Bildschirms frei, bis du beendest.'
          : 'Erlauben gibt Maus und Tastatur deines geteilten Bildschirms frei, bis du beendest.',
        action: {
          label: 'Erlauben',
          onClick: () => {
            answered = true;
            // Eigener Hinweis fürs Ergebnis (ein Update unter derselben ID behielte die Knöpfe der Anfrage)
            const result = `${id}-result`;
            toast.loading('Fernsteuerung wird gestartet …', { id: result, description: 'Ggf. fragt dein System noch einmal nach.' });
            void sync.approve(identity).then((r) => {
              if (r.ok) {
                toast.success(`${name} steuert jetzt deinen Bildschirm`, {
                  id: result,
                  description: 'Beenden über die Leiste auf dem Bildschirm oder oben im Anruf.',
                });
              } else toast.error('Fernsteuerung nicht gestartet', { id: result, description: r.message, duration: 12_000 });
            });
          },
        },
        cancel: {
          label: 'Ablehnen',
          onClick: () => {
            answered = true;
            sync.reject(identity);
          },
        },
        onDismiss: () => !answered && sync.reject(identity),
        onAutoClose: () => !answered && sync.reject(identity, 'timeout'),
      });
      if (!focused()) void showSystemNotification(`${name} möchte deinen Bildschirm steuern`, { body: title, tag: 'meet-remote' }, location.pathname);
    });
    const offGone = sync.onRequestGone((identity) => toast.dismiss(`meet-remote-${identity}`));
    const offDenied = sync.onDenied((host, reason) =>
      toast(reason === 'timeout' ? 'Keine Antwort' : 'Steuerung nicht möglich', { id: `meet-remote-req-${host}`, description: denyText(reason) }),
    );
    const offEnded = sync.onEnded(({ role, other, reason }) => {
      const name = nameOf(other);
      if (role === 'viewer') {
        if (reason !== 'released') toast('Fernsteuerung beendet', { id: 'meet-remote-end', description: `Du steuerst den Bildschirm von ${name} nicht mehr.` });
      } else {
        toast.dismiss(`meet-remote-${other}-result`);
        toast('Fernsteuerung beendet', {
          id: 'meet-remote-end',
          description:
            reason === 'released'
              ? `${name} hat die Steuerung abgegeben.`
              : reason === 'left'
                ? `${name} hat den Anruf verlassen.`
                : reason === 'unshared'
                  ? 'Deine Bildschirmfreigabe ist beendet.'
                  : `${name} steuert deinen Bildschirm nicht mehr.`,
        });
      }
    });
    return () => {
      offRequest();
      offGone();
      offDenied();
      offEnded();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sync, title]);
}

/** Kopf des Anrufs (teilende Person): wer steuert, mit „Beenden“ */
export function RemoteHostChip({ sync, nameOf }: { sync: RemoteControlSync; nameOf: (identity: string) => string }) {
  const { controller } = useRemoteState(sync);
  if (!controller) return null;
  return (
    <span className="flex min-w-0 items-center gap-1.5 rounded-full bg-danger py-0.5 pl-2 pr-0.5 text-xs font-semibold text-white">
      <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
      <span className="truncate">{nameOf(controller)} steuert deinen Bildschirm</span>
      <button type="button" onClick={() => sync.stopHosting()} className="shrink-0 rounded-full bg-black/25 px-2 py-0.5 hover:bg-black/40">
        Beenden
      </button>
    </span>
  );
}

/**
 * In der Kachel eines fremden geteilten Bildschirms (Bühne bzw. Galerie): Anfrage-Knopf, Hinweis „… steuert“ bzw.
 * die Eingabefläche samt Leiste, solange man selbst steuert
 */
export function RemoteTileControls({ host, hostName }: { host: string; hostName: string }) {
  const sync = useContext(RemoteContext);
  const state = useRemoteState(sync);
  const coarse = useCoarsePointer();
  if (!sync) return null;
  const busyBy = state.controlledBy[host];

  if (state.controlling === host) {
    return (
      <>
        <ControlLayer sync={sync} />
        <div className="absolute left-1/2 top-1.5 z-10 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-danger py-1 pl-3 pr-1 text-xs font-semibold text-white shadow-lg">
          <MousePointer2 className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Du steuerst den Bildschirm von {hostName}</span>
          <button type="button" onClick={() => sync.release()} className="shrink-0 rounded-full bg-black/25 px-2.5 py-0.5 hover:bg-black/40">
            Beenden
          </button>
        </div>
      </>
    );
  }
  if (busyBy) {
    return (
      <div className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-xs text-white">
        <MousePointer2 className="h-3.5 w-3.5" />
        Wird gerade ferngesteuert
      </div>
    );
  }
  if (coarse || !sync.canRequest()) return null;
  if (state.requested === host) {
    return (
      <div className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1.5 rounded-full bg-black/70 py-1 pl-2.5 pr-1 text-xs text-white shadow">
        <Loader2 className="h-3.5 w-3.5 animate-spin" />
        Warte auf {hostName} …
        <button type="button" onClick={() => sync.cancelRequest()} title="Anfrage zurückziehen" aria-label="Anfrage zurückziehen" className="rounded-full p-0.5 hover:bg-white/15">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }
  return (
    <button
      type="button"
      disabled={!!state.requested || !!state.controlling}
      onClick={() => sync.request(host)}
      title={`${hostName} fragen, ob du Maus und Tastatur übernehmen darfst`}
      className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-xs text-white shadow transition-colors hover:bg-black/85 disabled:opacity-40"
    >
      <Hand className="h-3.5 w-3.5" />
      Steuerung anfragen
    </button>
  );
}

/** Position im Video (0…1) – berücksichtigt Ränder durch object-fit: contain; außerhalb des Bildes null */
function videoPoint(video: HTMLVideoElement, clientX: number, clientY: number): { x: number; y: number } | null {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || !r.width || !r.height) return null;
  let w = r.width;
  let h = r.height;
  const fit = getComputedStyle(video).objectFit;
  if (fit === 'contain' || fit === 'scale-down' || fit === 'cover') {
    const s = fit === 'cover' ? Math.max(r.width / vw, r.height / vh) : Math.min(r.width / vw, r.height / vh, fit === 'scale-down' ? 1 : Infinity);
    w = vw * s;
    h = vh * s;
  }
  const x = (clientX - r.left - (r.width - w) / 2) / w;
  const y = (clientY - r.top - (r.height - h) / 2) / h;
  if (x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x: Math.round(x * 10_000) / 10_000, y: Math.round(y * 10_000) / 10_000 };
}

/** Modifier-Flags der Ereignisse und ihre Tasten (die erste wird geschickt, wenn nur das Flag bekannt ist) */
const MODIFIERS: [flag: 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey', codes: string[]][] = [
  ['ctrlKey', ['ControlLeft', 'ControlRight']],
  ['shiftKey', ['ShiftLeft', 'ShiftRight']],
  ['altKey', ['AltLeft', 'AltRight']],
  ['metaKey', ['MetaLeft', 'MetaRight']],
];

/** Mausrad: so viele Pixel ergeben eine Raste */
const WHEEL_NOTCH_PX = 100;

/**
 * Eingabefläche über dem geteilten Bildschirm: Maus (Bewegung je Bild höchstens einmal), Tasten, Mausrad.
 * Tasten gehen nur, solange die Fläche den Fokus hat – Klick hinein holt ihn. Beim Verlassen (Fokus weg,
 * Fläche entfernt) werden gedrückte Tasten und Maustasten wieder losgelassen.
 */
function ControlLayer({ sync }: { sync: RemoteControlSync }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const win = el.ownerDocument.defaultView ?? window;
    const keys = new Set<string>();
    const buttons = new Set<number>();
    let last: { x: number; y: number } | null = null;
    let move: { x: number; y: number } | null = null;
    let raf = 0;
    let wheel = { x: 0, y: 0 };

    const point = (e: MouseEvent) => {
      const video = el.parentElement?.querySelector('video');
      return video ? videoPoint(video, e.clientX, e.clientY) : null;
    };
    const clicks = (e: MouseEvent) => Math.min(3, Math.max(1, e.detail || 1));
    const flush = () => {
      raf = 0;
      if (move) sync.send({ t: 'm', ...move });
      move = null;
    };
    const releaseAll = () => {
      for (const c of keys) sync.send({ t: 'k', c, d: false });
      keys.clear();
      if (last) for (const b of buttons) sync.send({ t: 'b', ...last, b, d: false, n: 1 });
      buttons.clear();
    };

    /**
     * Modifier an den Zustand des Ereignisses angleichen: Fehlt das eigene Ereignis für Strg & Co. (Fokus kam mit
     * gedrückter Taste, Loslassen ging an ein anderes Fenster, z. B. bei Alt+Tab), bleibt sonst eine Taste hängen
     * bzw. die Kombination kommt ohne Modifier an. `own` = Taste des Ereignisses selbst (nicht doppelt schicken).
     */
    const syncModifiers = (e: KeyboardEvent | MouseEvent, own?: string) => {
      for (const [flag, codes] of MODIFIERS) {
        if (own && codes.includes(own)) continue;
        const held = codes.filter((c) => keys.has(c));
        if (e[flag] && !held.length) {
          keys.add(codes[0]!);
          sync.send({ t: 'k', c: codes[0]!, d: true });
        } else if (!e[flag]) {
          for (const c of held) {
            keys.delete(c);
            sync.send({ t: 'k', c, d: false });
          }
        }
      }
    };

    const onMove = (e: MouseEvent) => {
      // Außerhalb der Fläche nur mit gedrückter Taste (Ziehen über den Rand hinaus)
      if (!buttons.size && !el.contains(e.target as Node)) return;
      const p = point(e);
      if (!p) return;
      last = p;
      move = p;
      if (!raf) raf = win.requestAnimationFrame(flush);
    };
    const onDown = (e: MouseEvent) => {
      if (e.button > 2) return;
      e.preventDefault();
      el.focus({ preventScroll: true });
      const p = point(e);
      if (!p) return;
      last = p;
      buttons.add(e.button);
      syncModifiers(e);
      sync.send({ t: 'b', ...p, b: e.button, d: true, n: clicks(e) });
    };
    const onUp = (e: MouseEvent) => {
      if (!buttons.delete(e.button)) return;
      const p = point(e) ?? last;
      if (p) sync.send({ t: 'b', ...p, b: e.button, d: false, n: clicks(e) });
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? WHEEL_NOTCH_PX / 3 : e.deltaMode === 2 ? WHEEL_NOTCH_PX * 4 : 1;
      wheel = { x: wheel.x + e.deltaX * unit, y: wheel.y + e.deltaY * unit };
      const dx = Math.trunc(wheel.x / WHEEL_NOTCH_PX);
      const dy = Math.trunc(wheel.y / WHEEL_NOTCH_PX);
      if (!dx && !dy) return;
      wheel = { x: wheel.x - dx * WHEEL_NOTCH_PX, y: wheel.y - dy * WHEEL_NOTCH_PX };
      // Position vor dem Scrollen mitschicken (das Rad wirkt dort, wo der Zeiger steht)
      const p = point(e);
      if (p) sync.send({ t: 'm', ...p });
      sync.send({ t: 'w', dx: Math.max(-20, Math.min(20, dx)), dy: Math.max(-20, Math.min(20, dy)) });
    };
    const onKey = (e: KeyboardEvent) => {
      // Nichts davon soll Tellr selbst erreichen (Befehlspalette, Escape schließt …)
      e.preventDefault();
      e.stopPropagation();
      if (!e.code || e.isComposing) return;
      syncModifiers(e, e.code);
      if (e.type === 'keydown') {
        keys.add(e.code);
        sync.send({ t: 'k', c: e.code, d: true });
      } else if (keys.delete(e.code)) sync.send({ t: 'k', c: e.code, d: false });
    };
    const onContext = (e: Event) => e.preventDefault();

    el.addEventListener('mousedown', onDown);
    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('keydown', onKey);
    el.addEventListener('keyup', onKey);
    el.addEventListener('contextmenu', onContext);
    el.addEventListener('blur', releaseAll);
    win.addEventListener('mousemove', onMove);
    win.addEventListener('mouseup', onUp);
    win.addEventListener('blur', releaseAll);
    el.focus({ preventScroll: true });
    return () => {
      releaseAll();
      if (raf) win.cancelAnimationFrame(raf);
      el.removeEventListener('mousedown', onDown);
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('keydown', onKey);
      el.removeEventListener('keyup', onKey);
      el.removeEventListener('contextmenu', onContext);
      el.removeEventListener('blur', releaseAll);
      win.removeEventListener('mousemove', onMove);
      win.removeEventListener('mouseup', onUp);
      win.removeEventListener('blur', releaseAll);
    };
  }, [sync]);

  return (
    <div
      ref={ref}
      tabIndex={0}
      role="application"
      aria-label="Ferngesteuerter Bildschirm – Klick hinein, dann wirken Maus und Tastatur auf dem anderen Rechner"
      className={cn('absolute inset-0 z-[5] cursor-default outline-none ring-2 ring-inset ring-danger focus:ring-4')}
    />
  );
}
