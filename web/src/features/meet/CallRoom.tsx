/**
 * Anruf-Fenster (LiveKit): Videokacheln bzw. Bildschirmfreigabe im Fokus, Whiteboard,
 * Steuerleiste (Mikrofon, Kamera, Geräte, Bildschirm, Whiteboard, Hand heben, Chat, Auflegen).
 * Ansichten: automatisch, Galerie, Sprecher, Fokus (ohne Leiste); einzelne Kacheln lassen sich anheften.
 * Chat: in Unterhaltungen der Chat der Unterhaltung, sonst (Meetings, mit Gästen) der Chat im Anruf –
 * neue Nachrichten melden sich mit Hinweis und Zähler am Chat-Knopf, solange der Chat nicht offen ist.
 * Lässt sich verkleinern – der Anruf läuft dann in einer kleinen Karte weiter (anfangs unten rechts,
 * per Ziehen verschiebbar), während man Tellr normal benutzt.
 * Oder in ein eigenes Fenster auslagern (z. B. auf einen zweiten Bildschirm, popout.ts): Der Inhalt
 * hängt dafür in einem festen DOM-Knoten, der zwischen Tellr und dem Fenster umzieht – Verbindung,
 * Chat und Whiteboard bleiben erhalten. In Tellr steht solange eine kleine Karte zum Zurückholen.
 */
import {
  createContext,
  lazy,
  Suspense,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import {
  AudioTrack,
  CarouselLayout,
  ConnectionQualityIndicator,
  ConnectionStateToast,
  FocusToggle,
  GridLayout,
  LayoutContextProvider,
  LiveKitRoom,
  LockLockedIcon,
  MediaDeviceMenu,
  ParticipantPlaceholder,
  ParticipantTile,
  RoomAudioRenderer,
  ScreenShareIcon,
  StartAudio,
  TrackMutedIndicator,
  TrackToggle,
  VideoTrack,
  isTrackReference,
  useConnectionState,
  useEnsureTrackRef,
  useIsEncrypted,
  useLayoutContext,
  useLocalParticipant,
  useParticipants,
  usePinnedTracks,
  useRoomContext,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from '@livekit/components-react';
import { createPortal } from 'react-dom';
import { ConnectionState, DisconnectReason, MediaDeviceFailure, Room, RoomEvent, Track, VideoPresets } from 'livekit-client';
import '@livekit/components-styles';
import { useQueryClient } from '@tanstack/react-query';
import { toast, Toaster } from 'sonner';
import type { ChatConversation } from '@tellr/shared';
import {
  Check,
  FileText,
  Focus,
  Hand,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  MonitorUp,
  MonitorX,
  PenLine,
  PhoneOff,
  Sparkles,
  SquareArrowOutUpRight,
  Undo2,
  UserPlus,
  UserRound,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useServerEvent } from '@/lib/events';
import { PortalRootContext, usePortalRoot } from '@/lib/portal-root';
import { useIsMobile } from '@/lib/useIsMobile';
import { playBeep, showSystemNotification } from '@/features/notifications/push';
import { activeChat, chatKeys, isExternal, isMessage, useChatSettings, useMe, useUserMap } from '@/features/chat/api';
import { bodyOf, previewOf } from '@/features/chat/format';
import { ConversationView } from '@/features/chat/ConversationView';
import { callState, endCallForAll, leaveCall, type ActiveCall } from './store';
import { BackgroundMenu } from './BackgroundMenu';
import { effectsActive, ensureEffect } from './effects';
import { WhiteboardSync } from './whiteboard-sync';
import { ChatSync } from './chat-sync';
import { HandSync, type RaisedHand } from './hand-sync';
import { useZoomPan, ZoomableContext, ZoomLayer } from './zoom';
import { FramingContext, FramingSync, useFraming } from './framing';
import { CallChatPanel } from './CallChat';
import { lobbyWaiting, PeoplePanel, useMeetCallState } from './People';
import { GUEST_PREFIX, isGuestParticipant, ParticipantLabel, plainName } from './names';
import { RecordButton, RecordingIndicator } from './Recording';
import { CallOfficeStage, useCallOffice } from '@/features/office/CallOffice';
import { openCallPopout, type CallPopout } from './popout';
import { RemoteControlSync } from './remote-control';
import { RemoteContext, RemoteHostChip, RemoteTileControls, useRemoteNotices, useRemoteState } from './RemoteControl';

const Whiteboard = lazy(() => import('./Whiteboard'));

/** Zugriff auf Mikrofon/Kamera möglich? (nur in sicheren Kontexten: HTTPS bzw. localhost) */
/** Auf einer HTTPS-Seite immer wss (ws:// blockiert der Browser als Mixed Content) */
const signalUrl = (url: string) => (typeof location !== 'undefined' && location.protocol === 'https:' ? url.replace(/^ws:\/\//i, 'wss://') : url);

const canCapture = () => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;

/** Fehler beim Starten von Mikrofon/Kamera (getUserMedia) – kein Grund, den Anruf zu verlassen */
const DEVICE_ERRORS = new Set([
  'NotAllowedError',
  'PermissionDeniedError',
  'NotFoundError',
  'DevicesNotFoundError',
  'NotReadableError',
  'TrackStartError',
  'OverconstrainedError',
  'DeviceUnsupportedError',
]);

/**
 * Verbindungsfehler von LiveKit verständlich machen. Die Signalisierung läuft über Tellr (/api/meet/lk),
 * Ton und Bild dagegen direkt zum LiveKit-Server (WebRTC, UDP 7882 / TCP 7881) – scheitert nur Letzteres,
 * liegt es an den Ports, nicht am Proxy.
 */
function connectionErrorText(err: Error): { title: string; description: string } | null {
  const reason = err.name === 'ConnectionError' ? (err as Error & { reasonName?: string }).reasonName : undefined;
  if (reason === 'Cancelled' || reason === 'LeaveRequest') return null;
  if (/pc connection/i.test(err.message) || reason === 'Timeout') {
    return {
      title: 'Keine Verbindung für Ton und Bild',
      description:
        'Die Anmeldung beim Anruf hat geklappt, aber der LiveKit-Server ist für Ton und Bild nicht direkt erreichbar. ' +
        'Administration: UDP 7882 und TCP 7881 zum LiveKit-Server freigeben bzw. weiterleiten – ein Cloudflare-Tunnel ' +
        'oder Reverse Proxy leitet diesen Verkehr nicht weiter.',
    };
  }
  if (reason === 'NotAllowed') {
    return {
      title: 'Zugang zum Anruf abgelehnt',
      description: 'LiveKit hat die Anmeldung abgelehnt. Administration: API-Schlüssel und Geheimnis unter Admin → Anrufe prüfen.',
    };
  }
  if (reason === 'ServerUnreachable' || reason === 'WebSocket' || reason === 'ServiceNotFound') {
    return {
      title: 'Anruf-Server nicht erreichbar',
      description:
        'Die Verbindung zu LiveKit kam nicht zustande. Administration: Läuft LiveKit (Admin → Anrufe → Verbindung testen), ' +
        'und leitet ein vorgeschalteter Proxy WebSockets für /api/meet/lk weiter?',
    };
  }
  return { title: 'Anruf fehlgeschlagen', description: err.message || 'Unbekannter Fehler beim Verbinden' };
}

/* ───────────── Position der kleinen Karte ───────────── */

/** Abstand der kleinen Karte zum rechten/unteren Fensterrand in px */
type MiniPos = { right: number; bottom: number };
const MINI_POS_KEY = 'tellr.meet.miniPos';
const MINI_DEFAULT: MiniPos = { right: 16, bottom: 16 };
const MINI_EDGE = 8;
/** Maße der kleinen Karte (wie in den Klassen unten: h-[210px], w-[min(360px,calc(100vw-2rem))]) */
const miniSize = () => ({ width: Math.min(360, window.innerWidth - 32), height: 210 });

function loadMiniPos(): MiniPos {
  try {
    const v = JSON.parse(localStorage.getItem(MINI_POS_KEY) ?? 'null') as Partial<MiniPos> | null;
    if (v && typeof v.right === 'number' && typeof v.bottom === 'number') return { right: v.right, bottom: v.bottom };
  } catch {
    /* ungültig oder nicht verfügbar */
  }
  return MINI_DEFAULT;
}

function saveMiniPos(pos: MiniPos) {
  try {
    localStorage.setItem(MINI_POS_KEY, JSON.stringify(pos));
  } catch {
    /* egal */
  }
}

/** Karte vollständig im Fenster halten */
function clampMiniPos(pos: MiniPos, size = miniSize()): MiniPos {
  const clamp = (v: number, max: number) => Math.round(Math.min(Math.max(v, MINI_EDGE), Math.max(MINI_EDGE, max)));
  return {
    right: clamp(pos.right, window.innerWidth - size.width - MINI_EDGE),
    bottom: clamp(pos.bottom, window.innerHeight - size.height - MINI_EDGE),
  };
}

/**
 * Ziehen der kleinen Karte: erst ab ein paar Pixeln Bewegung (sonst bleibt es ein Klick zum Vergrößern bzw.
 * auf die Knöpfe). Während des Ziehens wird nur das Element verschoben, die Position am Ende übernommen.
 */
function startMiniDrag(e: ReactPointerEvent<HTMLElement>, onDone: (pos: MiniPos) => void) {
  if (e.button !== 0) return;
  const win = e.currentTarget.closest<HTMLElement>('.tellr-call');
  if (!win) return;
  const rect = win.getBoundingClientRect();
  const size = { width: rect.width, height: rect.height };
  const start = { x: e.clientX, y: e.clientY, right: window.innerWidth - rect.right, bottom: window.innerHeight - rect.bottom };
  let pos: MiniPos = { right: start.right, bottom: start.bottom };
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
    pos = clampMiniPos({ right: start.right - dx, bottom: start.bottom - dy }, size);
    win.style.right = `${pos.right}px`;
    win.style.bottom = `${pos.bottom}px`;
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    if (!moved) return;
    document.body.style.userSelect = '';
    win.style.cursor = '';
    // Den Klick, der auf das Loslassen folgt, schlucken – sonst würde die Karte vergrößert
    const swallow = (ev: MouseEvent) => {
      ev.stopPropagation();
      ev.preventDefault();
    };
    window.addEventListener('click', swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener('click', swallow, { capture: true }), 0);
    onDone(pos);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

/* ───────────── Ansicht (bleibt über Anrufe hinweg erhalten) ───────────── */

/**
 * auto: Bildschirmfreigabe groß, sonst Galerie · gallery: alle gleich groß (auch Freigaben) ·
 * speaker: wer spricht, groß, die anderen in der Leiste · focus: wie speaker bzw. Freigabe, aber ohne Leiste
 */
type ViewMode = 'auto' | 'gallery' | 'speaker' | 'focus';
interface ViewPrefs {
  mode: ViewMode;
  /** Eigenes Kamerabild ausblenden (nur solange andere dabei sind) */
  hideSelf: boolean;
}
const VIEW_KEY = 'tellr.meet.view';
const VIEW_MODES: { id: ViewMode; label: string; hint: string; icon: ReactNode }[] = [
  { id: 'auto', label: 'Automatisch', hint: 'Bildschirmfreigabe groß, sonst alle gleich groß', icon: <Sparkles className="h-4 w-4" /> },
  { id: 'gallery', label: 'Galerie', hint: 'Alle Kacheln gleich groß, auch Freigaben', icon: <LayoutGrid className="h-4 w-4" /> },
  { id: 'speaker', label: 'Sprecher', hint: 'Wer spricht, groß – die anderen in der Leiste', icon: <UserRound className="h-4 w-4" /> },
  { id: 'focus', label: 'Fokus', hint: 'Nur Freigabe bzw. wer spricht, ohne Leiste', icon: <Focus className="h-4 w-4" /> },
];

function loadView(): ViewPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null') as Partial<ViewPrefs> | null;
    if (v && VIEW_MODES.some((m) => m.id === v.mode)) return { mode: v.mode!, hideSelf: v.hideSelf === true };
  } catch {
    /* ungültig oder nicht verfügbar */
  }
  return { mode: 'auto', hideSelf: false };
}

function saveView(v: ViewPrefs) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify(v));
  } catch {
    /* egal */
  }
}

/** Dieselbe Kachel (Person und Quelle)? */
const sameTile = (a: TrackReferenceOrPlaceholder, b: TrackReferenceOrPlaceholder) =>
  a.participant.identity === b.participant.identity && a.source === b.source;

/** Erhobene Hände für die Kacheln (Reihenfolge = Platz in der Meldeliste) */
const HandsContext = createContext<RaisedHand[]>([]);

/** Dokument des eigenen Anruf-Fensters, solange es offen ist */
let popoutDoc: Document | null = null;
/** Hat man den Anruf im Blick? (Tellr oder das eigene Fenster des Anrufs hat den Fokus) */
const callFocused = () => document.hasFocus() || !!popoutDoc?.hasFocus();
/** Weder Tellr noch das eigene Fenster sind zu sehen */
const callHidden = () => document.hidden && (!popoutDoc || popoutDoc.hidden);

/** Steuerung des eigenen Fensters für CallContent */
interface PopoutControl {
  /** Auslagern möglich (nicht auf Telefonen) */
  available: boolean;
  active: boolean;
  open(): void;
  close(): void;
}

export default function CallRoom({ call, title }: { call: ActiveCall; title: string }) {
  // LiveKit hält Videos an, solange Tellr im Hintergrund ist. Im eigenen Fenster läuft der Anruf aber
  // gerade dann weiter – LiveKit liest die Einstellung bei jeder Sichtbarkeitsänderung aus diesem Objekt.
  const adaptive = useMemo(() => ({ pauseVideoInBackground: true }), [call.token]);
  // Eigener Room je Beitritt: Optionen für Videoqualität und sparsame Übertragung
  const room = useMemo(
    () =>
      new Room({
        adaptiveStream: adaptive,
        dynacast: true,
        videoCaptureDefaults: { resolution: VideoPresets.h720.resolution },
        publishDefaults: { simulcast: true },
      }),
    [adaptive],
  );

  /* ───────────── Eigenes Fenster ───────────── */
  const mobile = useIsMobile();
  const [popout, setPopout] = useState<CallPopout | null>(null);
  const popoutRef = useRef<CallPopout | null>(null);
  popoutRef.current = popout;
  // Fester Knoten für den Inhalt: zieht zwischen Tellr (slot) und dem eigenen Fenster um
  const [host] = useState(() => {
    const el = document.createElement('div');
    el.className = 'flex h-full min-h-0 flex-col';
    return el;
  });
  // Als State statt useRef: LiveKitRoom rendert seine Kinder (und damit den Platz) erst, sobald der Raum in seinem
  // State steht – ohne eigenen Re-Render liefe der Effekt unten nie mit vorhandenem Platz (schwarzes Bild)
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  // Zwischenlager in Tellr: beim Schließen des Fensters sofort raus aus dessen Dokument, bevor es abgebaut wird
  const park = () => {
    let el = document.getElementById('tellr-call-parking');
    if (!el) {
      el = document.createElement('div');
      el.id = 'tellr-call-parking';
      el.style.display = 'none';
      document.body.appendChild(el);
    }
    el.appendChild(host);
  };
  useLayoutEffect(() => {
    const target = popout ? popout.root : slot;
    if (!target || host.parentNode === target) return;
    target.appendChild(host);
    // Videos laufen nach dem Umzug in ein anderes Dokument nicht in jedem Browser von selbst weiter
    const resume = () => host.querySelectorAll('video').forEach((v) => void v.play().catch(() => undefined));
    resume();
    const t = window.setTimeout(resume, 300);
    return () => window.clearTimeout(t);
  });
  useEffect(() => {
    adaptive.pauseVideoInBackground = !popout;
    popoutDoc = popout?.win.document ?? null;
    return () => {
      popoutDoc = null;
    };
  }, [adaptive, popout]);
  // Auflegen bzw. Anruf vorbei: Fenster mit schließen, Zwischenlager aufräumen
  useEffect(
    () => () => {
      popoutRef.current?.close();
      document.getElementById('tellr-call-parking')?.remove();
    },
    [],
  );
  useEffect(() => {
    if (popout) popout.win.document.title = title;
  }, [popout, title]);

  const openPopout = () => {
    if (popoutRef.current) {
      popoutRef.current.win.focus();
      return;
    }
    const p = openCallPopout(title, () => {
      park();
      setPopout(null);
    });
    if (!p) {
      toast.error('Fenster wurde blockiert', { description: 'Bitte Popups für Tellr im Browser erlauben.' });
      return;
    }
    // Aussehen des Anruf-Rahmens (LiveKit-Variablen, dunkler Hintergrund) auch im neuen Fenster
    p.root.setAttribute('data-lk-theme', 'default');
    p.root.className = 'lk-room-container tellr-call flex flex-col overflow-hidden text-white';
    p.root.style.background = '#0f1115';
    callState.patch({ minimized: false });
    setPopout(p);
  };
  const closePopout = () => {
    const p = popoutRef.current;
    park();
    setPopout(null);
    p?.close();
    window.focus();
  };
  const popoutControl: PopoutControl = { available: !mobile && !call.guest, active: !!popout, open: openPopout, close: closePopout };

  // Position der kleinen Karte (bleibt über Anrufe hinweg erhalten); bei Größenänderung des Fensters nachziehen
  const [miniPos, setMiniPos] = useState(loadMiniPos);
  const [, setViewport] = useState(0);
  useEffect(() => {
    if (!call.minimized && !popout) return;
    const onResize = () => setViewport((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [call.minimized, popout]);
  const moveMini = (pos: MiniPos) => {
    setMiniPos(pos);
    saveMiniPos(pos);
  };
  const small = call.minimized || !!popout;
  const mini = small ? clampMiniPos(miniPos) : null;

  // Ohne sicheren Kontext (HTTPS) gibt es keinen Zugriff auf Mikrofon und Kamera: nur zuhören und zusehen
  useEffect(() => {
    if (!canCapture()) {
      toast.warning('Mikrofon und Kamera sind nicht verfügbar', {
        id: 'meet-no-capture',
        description: 'Der Browser erlaubt den Zugriff nur über HTTPS. Du kannst zuhören und zusehen.',
        duration: 15_000,
      });
    }
  }, []);

  return (
    <LiveKitRoom
      room={room}
      serverUrl={signalUrl(call.url)}
      token={call.token}
      connect
      audio={canCapture()}
      video={canCapture() && call.video}
      data-lk-theme="default"
      onDisconnected={(reason) => {
        if (reason === DisconnectReason.PARTICIPANT_REMOVED) toast('Du wurdest aus dem Anruf entfernt', { id: 'meet-removed' });
        // Unterhaltungen meldet der Chat („Anruf beendet“); Gäste, Meetings und Dazugeholte nicht
        else if (reason === DisconnectReason.ROOM_DELETED && (call.guest || !call.conversationId || call.title)) {
          toast('Der Anruf wurde beendet', { id: `meet-ended-${call.callId}` });
        }
        else if (reason !== undefined && reason !== DisconnectReason.CLIENT_INITIATED && reason !== DisconnectReason.ROOM_DELETED) {
          toast.error('Verbindung zum Anruf verloren');
        }
        leaveCall();
      }}
      onError={(err) => {
        // Mikrofon/Kamera verweigert oder nicht vorhanden: im Anruf bleiben (zuhören, Whiteboard …);
        // die Meldung dazu kommt über onMediaDeviceFailure
        if (DEVICE_ERRORS.has(err.name) || (err instanceof TypeError && /getUserMedia|mediaDevices/.test(err.message))) return;
        const text = connectionErrorText(err);
        if (text) toast.error(text.title, { description: text.description, duration: 15_000 });
        leaveCall();
      }}
      onMediaDeviceFailure={(failure, kind) => {
        const what = kind === 'videoinput' ? 'Kamera' : kind === 'audioinput' ? 'Mikrofon' : 'Gerät';
        toast.error(
          failure === MediaDeviceFailure.PermissionDenied
            ? `Kein Zugriff auf ${what} – bitte im Browser erlauben`
            : failure === MediaDeviceFailure.NotFound
              ? `${what} nicht gefunden`
              : failure === MediaDeviceFailure.DeviceInUse
                ? `${what} wird von einem anderen Programm verwendet`
                : `${what} lässt sich nicht verwenden`,
        );
      }}
      className={cn(
        // „!“: das LiveKit-Stylesheet setzt .lk-room-container auf position: relative, 100 % Breite/Höhe
        'tellr-call fixed! flex flex-col overflow-hidden text-white shadow-2xl',
        // Klein schwebt die Karte über allem; im Vollbild unter Dialogen (z-50), die aus dem Anruf heraus aufgehen
        // (Chat: Details, Aufgabe, Vorschau …), aber über Mail-Fenster und Seitenleiste (z-40)
        popout
          ? 'z-[70] h-auto! w-[min(320px,calc(100vw-2rem))]! touch-none rounded-2xl ring-1 ring-white/10'
          : call.minimized
            ? 'z-[70] h-[210px]! w-[min(360px,calc(100vw-2rem))]! touch-none rounded-2xl ring-1 ring-white/10'
            : 'inset-0 z-[45]',
      )}
      style={{ background: '#0f1115', ...(mini && { right: mini.right, bottom: mini.bottom }) }}
    >
      {popout ? (
        <PopoutCard title={title} onReturn={closePopout} onFocus={() => popout.win.focus()} onMiniMove={moveMini} />
      ) : (
        <div ref={setSlot} className="flex min-h-0 flex-1 flex-col" />
      )}
      {/* Inhalt immer über denselben Knoten (host) – so bleibt beim Umzug alles erhalten */}
      {createPortal(
        <PortalRootContext.Provider value={popout?.root ?? null}>
          <LayoutContextProvider>
            <Framing>
              <CallContent call={call} title={title} onMiniMove={moveMini} popout={popoutControl} />
            </Framing>
          </LayoutContextProvider>
        </PortalRootContext.Provider>,
        host,
      )}
      {popout &&
        createPortal(
          <Toaster richColors closeButton position="bottom-right" theme="dark" toastOptions={{ className: 'rounded-xl! shadow-pop! font-sans!' }} />,
          popout.root,
        )}
      <RoomAudioRenderer />
      <ConnectionStateToast />
    </LiveKitRoom>
  );
}

/** Karte in Tellr, solange der Anruf im eigenen Fenster läuft (verschiebbar wie die kleine Karte) */
function PopoutCard({ title, onReturn, onFocus, onMiniMove }: { title: string; onReturn: () => void; onFocus: () => void; onMiniMove: (pos: MiniPos) => void }) {
  return (
    <div className="flex items-center gap-1.5 px-2 py-2" onPointerDown={(e) => startMiniDrag(e, onMiniMove)}>
      <button type="button" onClick={onFocus} className="min-w-0 flex-1 cursor-pointer truncate text-left text-xs" title="Fenster des Anrufs nach vorne holen – zum Verschieben ziehen">
        <span className="block truncate font-medium">{title}</span>
        <span className="block truncate text-white/60">Läuft in eigenem Fenster</span>
      </button>
      <RecordingIndicator small />
      {canCapture() && <MicToggle small />}
      <RoundButton small label="Zurück ins Tellr-Fenster" onClick={onReturn}>
        <Undo2 className="h-4 w-4" />
      </RoundButton>
      <RoundButton small danger label="Auflegen" onClick={leaveCall}>
        <PhoneOff className="h-4 w-4" />
      </RoundButton>
    </div>
  );
}

/** Gesichter in den Kacheln mittig halten: eigene Kopfposition ermitteln und verschicken (framing.ts) */
function Framing({ children }: { children: ReactNode }) {
  const room = useRoomContext();
  const framing = useMemo(() => new FramingSync(room), [room]);
  useEffect(() => framing.start(), [framing]);
  return <FramingContext.Provider value={framing}>{children}</FramingContext.Provider>;
}

function CallContent({ call, title, onMiniMove, popout }: { call: ActiveCall; title: string; onMiniMove: (pos: MiniPos) => void; popout: PopoutControl }) {
  const room = useRoomContext();
  const state = useConnectionState();
  const participants = useParticipants();
  const { localParticipant } = useLocalParticipant();
  const qc = useQueryClient();
  const layout = useLayoutContext();
  const pinnedTracks = usePinnedTracks(layout);
  const allowScreen = call.allowScreenShare;
  const allowWhiteboard = call.allowWhiteboard;
  const meetState = useMeetCallState(call);
  const [wbActivity, setWbActivity] = useState(false);
  const [view, setViewState] = useState(loadView);
  const elapsed = useElapsed(call.joinedAt);

  const setView = (patch: Partial<ViewPrefs>) => {
    const next = { ...view, ...patch };
    setViewState(next);
    saveView(next);
  };

  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { updateOnlyOn: [RoomEvent.ActiveSpeakersChanged], onlySubscribed: false },
  );
  const screens = tracks.filter((t) => isTrackReference(t) && t.source === Track.Source.ScreenShare);
  const cameras = tracks.filter((t) => t.source === Track.Source.Camera);

  // Wer zuletzt gesprochen hat (für die Sprecher-Ansicht; bleibt stehen, bis jemand anderes spricht)
  const [speaker, setSpeaker] = useState<string | null>(null);
  useEffect(() => {
    const onSpeakers = (speakers: { identity: string; isLocal: boolean }[]) => {
      const s = speakers.find((p) => !p.isLocal);
      if (s) setSpeaker(s.identity);
    };
    room.on(RoomEvent.ActiveSpeakersChanged, onSpeakers);
    return () => {
      room.off(RoomEvent.ActiveSpeakersChanged, onSpeakers);
    };
  }, [room]);

  // Whiteboard-Abgleich läuft, solange man im Anruf ist (auch bei geschlossenem Whiteboard)
  const sync = useMemo(() => new WhiteboardSync(room), [room]);
  useEffect(() => () => sync.dispose(), [sync]);
  // Office-Dokumente im Anruf (Modul office): Auswahl, Hinweise, Meldung an später Beitretende
  const office = useCallOffice(room, call);
  useEffect(() => {
    if (state === ConnectionState.Connected) sync.requestState();
  }, [state, sync]);

  // Hand heben (Datenkanal, siehe hand-sync.ts)
  const hands = useMemo(() => new HandSync(room), [room]);
  useEffect(() => () => hands.dispose(), [hands]);
  useEffect(() => {
    if (state === ConnectionState.Connected) hands.requestState();
  }, [state, hands]);
  const raised = useSyncExternalStore(hands.subscribe, hands.raised);
  const myHand = raised.some((h) => h.identity === localParticipant.identity);
  // Gäste in Hinweisen kennzeichnen (plainName entfernt den Zusatz „(Gast)“, das Abzeichen fehlt in Toasts)
  const nameOf = (identity: string) => {
    const p = room.getParticipantByIdentity(identity);
    const name = plainName(p?.name, 'Jemand');
    return p && (isGuestParticipant(p) || /\(Gast\)\s*$/.test(p.name ?? '')) ? `Gast: ${name}` : name;
  };
  // Systembenachrichtigung je Person höchstens alle 30 s (schnelles Heben/Senken soll nicht fluten)
  const handNotified = useRef(new Map<string, number>());
  useEffect(
    () =>
      hands.onRaised((identity) => {
        const name = nameOf(identity);
        toast(`✋ ${name} hebt die Hand`, { id: `meet-hand-${identity}` });
        if (callFocused()) return;
        const now = Date.now();
        if (now - (handNotified.current.get(identity) ?? 0) < 30_000) return;
        handNotified.current.set(identity, now);
        void showSystemNotification(`✋ ${name} hebt die Hand`, { body: title, tag: 'meet-hand' }, location.pathname);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hands, title],
  );
  // Fernsteuerung geteilter Bildschirme (Datenkanal, siehe remote-control.ts)
  const remote = useMemo(
    () => new RemoteControlSync(room, { allowed: !!call.allowRemoteControl, guests: !!call.allowRemoteControlGuests }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [room],
  );
  useEffect(() => () => remote.dispose(), [remote]);
  useRemoteNotices(remote, nameOf, title, callFocused);

  // Hand gesenkt bzw. Person gegangen: Hinweis schließen
  useEffect(() => {
    const up = new Set(raised.map((h) => h.identity));
    for (const p of participants) if (!up.has(p.identity)) toast.dismiss(`meet-hand-${p.identity}`);
  }, [raised, participants]);

  // Chat im Anruf: in Meetings ohne Team-Unterhaltung, für Gäste und sobald Gäste dabei sind
  // (sonst schreibt man im Chat der Unterhaltung, der dann im Anruf daneben aufgeht)
  const chat = useMemo(() => new ChatSync(room), [room]);
  useEffect(() => () => chat.dispose(), [chat]);
  useEffect(() => {
    if (state === ConnectionState.Connected) chat.requestHistory();
  }, [state, chat]);
  const inCallChat = !call.conversationId || call.guest || participants.some((p) => p.identity.startsWith(GUEST_PREFIX));
  // Chat der Unterhaltung: nur für Mitglieder (Dazugeholte kennen die Unterhaltung nicht)
  const teamConversation =
    !inCallChat && call.conversationId && !isExternal(call.conversationId)
      ? qc.getQueryData<ChatConversation[]>(chatKeys.conversations)?.find((c) => c.id === call.conversationId)
      : undefined;
  const chatAvailable = inCallChat || !!teamConversation;
  const chatOpen = call.chat && chatAvailable && !(call.people && call.canInvite);

  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (call.chat && !call.minimized) setUnread(0);
  }, [call.chat, call.minimized]);
  const openChat = () => callState.patch({ chat: true, people: false, minimized: false });
  useEffect(
    () =>
      chat.onIncoming((m) => {
        const c = callState.get();
        if (c?.chat && !c.minimized && callFocused()) return;
        if (!c?.chat || c.minimized) setUnread((n) => n + 1);
        const text = m.text.length > 140 ? `${m.text.slice(0, 140)} …` : m.text;
        const guest = m.from.startsWith(GUEST_PREFIX) || /\(Gast\)\s*$/.test(m.name);
        const name = `${guest ? 'Gast: ' : ''}${plainName(m.name, 'Unbekannt')}`;
        toast(name, { id: 'meet-chat', description: text, action: { label: 'Antworten', onClick: openChat } });
        if (!callFocused()) void showSystemNotification(name, { body: text, tag: 'meet-chat' }, location.pathname, openChat);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [chat],
  );
  useEffect(
    () =>
      sync.onOpen((name) => {
        setWbActivity(true);
        if (callState.get()?.whiteboard) return;
        toast(`${name} hat das Whiteboard geöffnet`, {
          id: 'meet-wb-open',
          action: { label: 'Öffnen', onClick: () => callState.patch({ whiteboard: true, minimized: false }) },
        });
      }),
    [sync],
  );
  useEffect(() => sync.onScene(() => setWbActivity(true)), [sync]);

  // Gespeicherten Kamera-Effekt anwenden, sobald die Kamera läuft (auch nach Aus-/Einschalten)
  useEffect(() => {
    const apply = (source?: Track.Source) => {
      if (source !== Track.Source.Camera || !effectsActive()) return;
      const track = room.localParticipant.getTrackPublication(Track.Source.Camera)?.track;
      if (!track || track.getProcessor()) return;
      ensureEffect(room).catch((err: unknown) =>
        toast.error('Hintergrund lässt sich nicht anwenden', { id: 'meet-effect', description: err instanceof Error ? err.message : String(err) }),
      );
    };
    const onPublished = (pub: { source: Track.Source }) => apply(pub.source);
    const onUnmuted = (pub: { source: Track.Source }, participant: { isLocal: boolean }) => participant.isLocal && apply(pub.source);
    room.on(RoomEvent.LocalTrackPublished, onPublished).on(RoomEvent.TrackUnmuted, onUnmuted);
    apply(Track.Source.Camera);
    return () => {
      room.off(RoomEvent.LocalTrackPublished, onPublished).off(RoomEvent.TrackUnmuted, onUnmuted);
    };
  }, [room]);

  const others = participants.filter((p) => p.identity !== localParticipant.identity).length;
  useEffect(() => {
    if (others > 0 && !callState.get()?.othersJoined) callState.patch({ othersJoined: true });
  }, [others]);

  const connecting = state === ConnectionState.Connecting || state === ConnectionState.Reconnecting;
  const waiting = state === ConnectionState.Connected && others === 0;

  const teamChatWatch = teamConversation && (
    <TeamChatWatch conversationId={teamConversation.id} onUnread={() => setUnread((n) => n + 1)} onOpen={openChat} />
  );

  /* ───────────── Klein (verschiebbar, anfangs unten rechts) ───────────── */
  if (call.minimized) {
    const remote = screens[0] ?? cameras.find((t) => t.participant.identity !== localParticipant.identity) ?? cameras[0];
    return (
      <div className="relative flex h-full flex-col" onPointerDown={(e) => startMiniDrag(e, onMiniMove)}>
        {teamChatWatch}
        <div className="relative min-h-0 flex-1">
          <HandsContext.Provider value={raised}>
            {remote ? <Tile trackRef={remote} className="h-full w-full" /> : <div className="h-full w-full" />}
          </HandsContext.Provider>
          <button
            type="button"
            onClick={() => callState.patch({ minimized: false })}
            className="absolute inset-0 z-10 cursor-pointer"
            title="Anruf vergrößern – zum Verschieben ziehen"
            aria-label="Anruf vergrößern"
          />
          {raised.length > 0 && <HandsChip raised={raised} nameOf={nameOf} className="absolute right-2 top-2 z-20" />}
        </div>
        <div className="flex items-center gap-1.5 bg-black/60 px-2 py-1.5">
          <span className="min-w-0 flex-1 cursor-grab truncate text-xs" title="Zum Verschieben ziehen">
            <span className="font-medium">{title}</span>
            <span className="text-white/60"> · {waiting ? 'Klingelt …' : elapsed}</span>
          </span>
          <RecordingIndicator small />
          {canCapture() && <MicToggle small />}
          {chatAvailable && unread > 0 && (
            <RoundButton small label={`Chat – ${unread} neu`} badge={unread} onClick={openChat}>
              <MessageSquare className="h-4 w-4" />
            </RoundButton>
          )}
          <RoundButton small label="Vergrößern" onClick={() => callState.patch({ minimized: false })}>
            <Maximize2 className="h-4 w-4" />
          </RoundButton>
          <RoundButton small danger label="Auflegen" onClick={leaveCall}>
            <PhoneOff className="h-4 w-4" />
          </RoundButton>
        </div>
      </div>
    );
  }

  /* ───────────── Vollbild ───────────── */
  // Eigenes Bild ausblenden geht nur, solange noch jemand anderes zu sehen ist
  const visibleCameras = view.hideSelf && others > 0 ? cameras.filter((t) => !t.participant.isLocal) : cameras;
  const all = [...screens, ...visibleCameras];
  const pinned = pinnedTracks[0] ? [...screens, ...cameras].find((t) => sameTile(t, pinnedTracks[0]!)) : undefined;
  const speakerTile =
    cameras.find((t) => !t.participant.isLocal && t.participant.identity === speaker) ?? cameras.find((t) => !t.participant.isLocal) ?? cameras[0];

  let stage: ReactNode;
  if (office.enabled && call.document) {
    const strip = [...screens, ...visibleCameras];
    stage = (
      <div className="flex h-full min-h-0 flex-col gap-2 xl:flex-row">
        <div className="min-h-0 min-w-0 flex-1">
          <CallOfficeStage fileId={call.document} />
        </div>
        {view.mode !== 'focus' && strip.length > 0 && (
          <div className="h-28 shrink-0 xl:h-auto xl:w-56">
            <CarouselLayout tracks={strip} className="lk-carousel h-full">
              <Tile />
            </CarouselLayout>
          </div>
        )}
      </div>
    );
  } else if (call.whiteboard) {
    const strip = [...screens, ...visibleCameras];
    stage = (
      // Kacheln erst ab xl daneben: Excalidraws Werkzeugleiste braucht in der Desktop-Ansicht rund 1000 px
      <div className="flex h-full min-h-0 flex-col gap-2 xl:flex-row">
        <div className="min-h-0 min-w-0 flex-1">
          <Suspense fallback={<div className="flex h-full items-center justify-center text-sm text-white/60">Whiteboard wird geladen …</div>}>
            <Whiteboard sync={sync} conversationId={call.guest ? null : call.conversationId} myName={localParticipant.name || 'Jemand'} />
          </Suspense>
        </div>
        {view.mode !== 'focus' && strip.length > 0 && (
          <div className="h-28 shrink-0 xl:h-auto xl:w-56">
            <CarouselLayout tracks={strip} className="lk-carousel h-full">
              <Tile />
            </CarouselLayout>
          </div>
        )}
      </div>
    );
  } else {
    // Groß: angeheftete Kachel, sonst je nach Ansicht Freigabe bzw. wer spricht; Galerie ohne großes Bild
    const main =
      pinned ??
      (view.mode === 'auto'
        ? screens[0]
        : view.mode === 'speaker'
          ? speakerTile
          : view.mode === 'focus'
            ? (screens[0] ?? speakerTile)
            : undefined);
    stage = main ? (
      <div className="flex h-full min-h-0 flex-col gap-2 md:flex-row">
        <div className="min-h-0 min-w-0 flex-1">
          <ZoomableContext.Provider value>
            <Tile trackRef={main} className="h-full w-full" />
          </ZoomableContext.Provider>
        </div>
        {view.mode !== 'focus' && all.some((t) => !sameTile(t, main)) && (
          <div className="h-28 shrink-0 md:h-auto md:w-56">
            <CarouselLayout tracks={all.filter((t) => !sameTile(t, main))} className="lk-carousel h-full">
              <Tile />
            </CarouselLayout>
          </div>
        )}
      </div>
    ) : (
      <ZoomableContext.Provider value>
        <GridLayout tracks={all} className="h-full">
          <Tile />
        </GridLayout>
      </ZoomableContext.Provider>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {teamChatWatch}
      {office.picker}
      {/* Kopf */}
      <header className="flex h-12 shrink-0 items-center gap-3 px-3 sm:px-4">
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs text-white/60">
            {connecting ? 'Verbinde …' : waiting ? (call.conversationId ? 'Klingelt … warte auf die anderen' : 'Warte auf die anderen …') : elapsed}
          </span>
        </span>
        <RecordingIndicator />
        <RemoteHostChip sync={remote} nameOf={nameOf} />
        {raised.length > 0 && <HandsChip raised={raised} nameOf={nameOf} />}
        <span className="flex items-center gap-1 text-xs text-white/70" title="Im Anruf">
          <Users className="h-4 w-4" />
          {participants.length}
        </span>
        <ViewMenu
          view={view}
          pinned={!!pinned}
          onChange={(patch) => {
            if (patch.mode) layout.pin.dispatch?.({ msg: 'clear_pin' });
            setView(patch);
          }}
        />
        {popout.available &&
          (popout.active ? (
            <RoundButton label="Zurück ins Tellr-Fenster" onClick={popout.close}>
              <Undo2 className="h-4 w-4" />
            </RoundButton>
          ) : (
            <RoundButton label="In eigenem Fenster öffnen – z. B. auf einem anderen Bildschirm" onClick={popout.open}>
              <SquareArrowOutUpRight className="h-4 w-4" />
            </RoundButton>
          ))}
        {!call.guest && !popout.active && (
          <RoundButton label="Verkleinern – Tellr weiter benutzen" onClick={() => callState.patch({ minimized: true })}>
            <Minimize2 className="h-4 w-4" />
          </RoundButton>
        )}
      </header>

      {/* Bühne, daneben (bzw. auf kleinen Bildschirmen darüber) Einladen-Bereich bzw. Chat */}
      <div className="relative flex min-h-0 flex-1 gap-2 px-2 sm:px-3">
        <div className="min-h-0 min-w-0 flex-1">
          <HandsContext.Provider value={raised}>
            <RemoteContext.Provider value={remote}>{stage}</RemoteContext.Provider>
          </HandsContext.Provider>
        </div>
        {call.people && call.canInvite && (
          <div className="absolute inset-0 z-20 px-2 sm:px-3 md:static md:w-80 md:shrink-0 md:px-0">
            <PeoplePanel call={call} state={meetState} />
          </div>
        )}
        {chatOpen && (
          <div className={cn('absolute inset-0 z-20 px-2 sm:px-3 md:static md:shrink-0 md:px-0', teamConversation ? 'md:w-96' : 'md:w-80')}>
            {teamConversation ? (
              // Chat der Unterhaltung in Tellrs eigenen Farben (hell/dunkel), nicht im dunklen Anruf-Stil
              <div className="h-full overflow-hidden rounded-xl font-sans text-[14px] text-fg ring-1 ring-white/10">
                <ConversationView conversation={teamConversation} onClose={() => callState.patch({ chat: false })} />
              </div>
            ) : (
              <CallChatPanel chat={chat} />
            )}
          </div>
        )}
      </div>

      {/* Steuerleiste */}
      <footer className="flex shrink-0 flex-wrap items-center justify-center gap-2 px-3 py-3">
        {canCapture() && (
          <>
            <MicToggle />
            <MediaDeviceMenu kind="audioinput" className="tellr-call-device" title="Mikrofon wählen" />
            <TrackToggle
              source={Track.Source.Camera}
              showIcon={false}
              className={toggleClass}
              title="Kamera an/aus"
              onDeviceError={() => toast.error('Kamera lässt sich nicht starten')}
            >
              <CameraIcon />
            </TrackToggle>
            <MediaDeviceMenu kind="videoinput" className="tellr-call-device" title="Kamera wählen" />
            <BackgroundMenu />
          </>
        )}
        {allowScreen && !!navigator.mediaDevices?.getDisplayMedia && (
          <TrackToggle
            source={Track.Source.ScreenShare}
            showIcon={false}
            className={cn(toggleClass, 'data-[lk-enabled=true]:!bg-primary data-[lk-enabled=false]:!bg-white/10')}
            title="Bildschirm freigeben"
            captureOptions={{ audio: true, selfBrowserSurface: 'exclude', surfaceSwitching: 'include' }}
            onDeviceError={(err) => {
              if (err?.name !== 'NotAllowedError') toast.error('Bildschirmfreigabe nicht möglich');
            }}
          >
            <ScreenIcon />
          </TrackToggle>
        )}
        {allowWhiteboard && (
          <RoundButton
            label={call.whiteboard ? 'Whiteboard schließen' : 'Whiteboard öffnen'}
            active={call.whiteboard}
            dot={!call.whiteboard && wbActivity}
            onClick={() => {
              setWbActivity(false);
              callState.patch({ whiteboard: !call.whiteboard, document: null });
            }}
          >
            <PenLine className="h-5 w-5" />
          </RoundButton>
        )}
        {office.enabled && (
          <RoundButton
            label={call.document ? 'Dokument ausblenden' : 'Dokument gemeinsam bearbeiten'}
            active={!!call.document}
            onClick={() => (call.document ? callState.patch({ document: null }) : office.openPicker())}
          >
            <FileText className="h-5 w-5" />
          </RoundButton>
        )}
        <RoundButton
          label={myHand ? 'Hand senken' : 'Hand heben'}
          active={myHand}
          className={cn(myHand && '!bg-warning !text-black')}
          onClick={() => hands.setOwn(!myHand)}
        >
          <Hand className="h-5 w-5" />
        </RoundButton>
        {chatAvailable && (
          <RoundButton
            label={chatOpen ? 'Chat schließen' : unread > 0 ? `Chat – ${unread} neu` : 'Chat'}
            active={chatOpen}
            badge={chatOpen ? 0 : unread}
            onClick={() => callState.patch({ chat: !chatOpen, people: false })}
          >
            <MessageSquare className="h-5 w-5" />
          </RoundButton>
        )}
        {call.canInvite && (
          <RoundButton
            label={call.people ? 'Personen ausblenden' : 'Personen und Gäste einladen'}
            active={call.people}
            dot={!call.people && lobbyWaiting(meetState)}
            onClick={() => callState.patch({ people: !call.people, chat: false })}
          >
            <UserPlus className="h-5 w-5" />
          </RoundButton>
        )}
        {call.canRecord && <RecordButton callId={call.callId} />}
        <HangUp canEndForAll={call.canEndForAll} />
        <StartAudio label="Ton aktivieren" className="ml-2 rounded-full bg-warning px-4 py-2 text-sm font-medium text-black" />
      </footer>
    </div>
  );
}

/**
 * Neue Nachrichten im Chat der Unterhaltung, solange man im Anruf ist: Hinweis und Zähler am Chat-Knopf.
 * Das Anruf-Fenster verdeckt die Unterhaltung (auch wenn sie dahinter offen ist) – deshalb meldet sich der
 * allgemeine Chat-Dienst dafür nicht (activeChat.call), solange Tellr sichtbar ist; im Hintergrund schickt er
 * wie gewohnt die Systembenachrichtigung. Nur für angemeldete Mitglieder (nicht auf der Gastseite).
 */
function TeamChatWatch({ conversationId, onUnread, onOpen }: { conversationId: string; onUnread: () => void; onOpen: () => void }) {
  const me = useMe();
  const users = useUserMap();
  const { settings } = useChatSettings();

  useEffect(() => {
    activeChat.call = conversationId;
    return () => {
      if (activeChat.call === conversationId) activeChat.call = null;
    };
  }, [conversationId]);

  useServerEvent('chat.message', (e) => {
    const m = e.message;
    if (e.conversationId !== conversationId || !isMessage(m) || m.kind !== 'text' || m.call || !m.senderId || m.senderId === me) return;
    const c = callState.get();
    // Liest man gerade mit: Chat im Anruf offen bzw. (verkleinert) die Unterhaltung selbst
    const looking = c && (c.minimized ? activeChat.id === conversationId : c.chat) && !callHidden() && callFocused();
    if (looking) return;
    if (!c?.chat || c.minimized) onUnread();
    if (callHidden() || !settings.notify) return;
    const from = users.get(m.senderId);
    const sender = from ? (from.guest ? `Gast: ${from.name}` : from.name) : (m.senderName ?? 'Neue Nachricht');
    const body = previewOf(bodyOf(m), m.attachments.length) || 'Neue Nachricht';
    toast(sender, { id: 'meet-chat', description: body, action: { label: 'Antworten', onClick: onOpen } });
    if (!callFocused()) void showSystemNotification(sender, { body, tag: `chat-${conversationId}` }, location.pathname, onOpen);
    if (settings.sound) playBeep();
  });

  return null;
}

/** Erhobene Hände im Kopf: Anzahl, Namen in Meldereihenfolge im Tooltip */
function HandsChip({ raised, nameOf, className }: { raised: RaisedHand[]; nameOf: (identity: string) => string; className?: string }) {
  const names = raised.map((h, i) => `${i + 1}. ${nameOf(h.identity)}`).join('\n');
  return (
    <span
      className={cn('flex items-center gap-1 rounded-full bg-warning px-2 py-0.5 text-xs font-semibold text-black', className)}
      title={`Hand gehoben:\n${names}`}
      aria-label={`${raised.length} Hand gehoben`}
    >
      <Hand className="h-3.5 w-3.5" />
      {raised.length}
    </span>
  );
}

/** Auswahl der Ansicht (oben rechts) */
function ViewMenu({ view, pinned, onChange }: { view: ViewPrefs; pinned: boolean; onChange: (patch: Partial<ViewPrefs>) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, box, () => setOpen(false));
  const current = VIEW_MODES.find((m) => m.id === view.mode) ?? VIEW_MODES[0]!;
  return (
    <div ref={box} className="relative">
      <RoundButton label={`Ansicht: ${pinned ? 'angeheftet' : current.label}`} active={open} onClick={() => setOpen((v) => !v)}>
        {current.icon}
      </RoundButton>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-2 w-72 overflow-hidden rounded-xl bg-[#181b21] p-1 text-sm shadow-2xl ring-1 ring-white/10">
          <div className="px-3 pb-1 pt-2 text-xs font-semibold uppercase tracking-wide text-white/50">Ansicht</div>
          {VIEW_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                onChange({ mode: m.id });
                setOpen(false);
              }}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/10"
            >
              <span className="text-white/80">{m.icon}</span>
              <span className="min-w-0 flex-1">
                {m.label}
                <span className="block text-xs text-white/50">{m.hint}</span>
              </span>
              {view.mode === m.id && !pinned && <Check className="h-4 w-4 shrink-0 text-primary" />}
            </button>
          ))}
          <div className="my-1 border-t border-white/10" />
          <button
            type="button"
            onClick={() => onChange({ hideSelf: !view.hideSelf })}
            className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-white/10"
          >
            <span className="text-white/80">
              <VideoOff className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              Eigenes Bild ausblenden
              <span className="block text-xs text-white/50">Nur solange andere dabei sind</span>
            </span>
            {view.hideSelf && <Check className="h-4 w-4 shrink-0 text-primary" />}
          </button>
          <p className="px-3 pb-2 pt-1 text-xs text-white/50">
            {pinned
              ? 'Eine Kachel ist angeheftet – Auswahl oben hebt das auf.'
              : 'Tipp: Über das Symbol oben rechts in einer Kachel lässt sie sich groß anheften.'}
          </p>
        </div>
      )}
    </div>
  );
}

/** Aufklappmenü schließen bei Klick daneben bzw. Escape */
function useDismiss(open: boolean, box: { current: HTMLElement | null }, close: () => void) {
  // Im eigenen Fenster des Anrufs auf dessen Klicks und Tasten hören
  const { win } = usePortalRoot();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    win.addEventListener('pointerdown', onDown);
    win.addEventListener('keydown', onKey);
    return () => {
      win.removeEventListener('pointerdown', onDown);
      win.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, win]);
}

/* ───────────────────────────── Bausteine ───────────────────────────── */

/**
 * Kachel wie LiveKits ParticipantTile (gleicher Aufbau und dieselben CSS-Klassen), aber mit eigenem
 * Namensfeld: Gäste und Gastkonten tragen das Abzeichen „Gast“ vor dem Namen (siehe names.tsx).
 */
function Tile(props: Omit<ComponentProps<typeof ParticipantTile>, 'children'>) {
  return (
    <ParticipantTile {...props}>
      <TileBody />
    </ParticipantTile>
  );
}

function TileBody() {
  const trackRef = useEnsureTrackRef();
  const encrypted = useIsEncrypted(trackRef.participant);
  const camera = trackRef.source === Track.Source.Camera;
  const framing = useFraming(trackRef.participant.identity, camera, trackRef.publication?.trackSid);
  const hands = useContext(HandsContext);
  const hand = camera ? hands.findIndex((h) => h.identity === trackRef.participant.identity) : -1;
  const stageScreen = useContext(ZoomableContext) && trackRef.source === Track.Source.ScreenShare && isTrackReference(trackRef);
  // Fremden Bildschirm fernsteuern (RemoteControl.tsx) – nur auf der Bühne bzw. in der Galerie; solange ohne Zoom
  const remoteHost = stageScreen && !trackRef.participant.isLocal ? trackRef.participant.identity : null;
  const controlling = useRemoteState(useContext(RemoteContext)).controlling;
  const steering = !!remoteHost && controlling === remoteHost;
  // Geteilten Bildschirm vergrößern – jeder für sich (zoom.tsx)
  const zoom = useZoomPan(stageScreen && !steering, trackRef.publication?.trackSid);
  return (
    <>
      {hand >= 0 && (
        <div
          className="absolute left-1.5 top-1.5 z-10 flex items-center gap-1 rounded-md bg-warning px-1.5 py-0.5 text-xs font-semibold text-black shadow"
          title={`Hand gehoben (${hand + 1}. Meldung)`}
        >
          <Hand className="h-3.5 w-3.5" />
          {hands.length > 1 && hand + 1}
        </div>
      )}
      {isTrackReference(trackRef) &&
        (trackRef.publication.kind === 'video' || camera || trackRef.source === Track.Source.ScreenShare ? (
          <VideoTrack trackRef={trackRef} ref={framing.ref} style={zoom.style ?? framing.style} />
        ) : (
          <AudioTrack trackRef={trackRef} />
        ))}
      <ZoomLayer zoom={zoom} />
      {remoteHost && <RemoteTileControls host={remoteHost} hostName={plainName(trackRef.participant.name, 'Unbekannt')} />}
      <div className="lk-participant-placeholder">
        <ParticipantPlaceholder />
      </div>
      <div className="lk-participant-metadata">
        <div className="lk-participant-metadata-item min-w-0">
          {camera ? (
            <>
              {encrypted && <LockLockedIcon style={{ marginRight: '0.25rem' }} />}
              <TrackMutedIndicator trackRef={{ participant: trackRef.participant, source: Track.Source.Microphone }} show="muted" />
              <ParticipantLabel participant={trackRef.participant} />
            </>
          ) : (
            <>
              <ScreenShareIcon style={{ marginRight: '0.25rem' }} />
              <ParticipantLabel participant={trackRef.participant} suffix=" – Bildschirm" />
            </>
          )}
        </div>
        <ConnectionQualityIndicator className="lk-participant-metadata-item" />
      </div>
      <FocusToggle trackRef={trackRef} />
    </>
  );
}

const toggleClass =
  'flex h-11 w-11 items-center justify-center rounded-full transition-colors data-[lk-enabled=true]:bg-white/10 data-[lk-enabled=true]:hover:bg-white/20 data-[lk-enabled=false]:bg-danger data-[lk-enabled=false]:hover:brightness-110';

function MicToggle({ small }: { small?: boolean }) {
  const { isMicrophoneEnabled } = useLocalParticipant();
  return (
    <TrackToggle
      source={Track.Source.Microphone}
      showIcon={false}
      className={cn(toggleClass, small && '!h-8 !w-8')}
      title={isMicrophoneEnabled ? 'Stummschalten' : 'Stummschaltung aufheben'}
      onDeviceError={() => toast.error('Mikrofon lässt sich nicht starten')}
    >
      {isMicrophoneEnabled ? <Mic className={small ? 'h-4 w-4' : 'h-5 w-5'} /> : <MicOff className={small ? 'h-4 w-4' : 'h-5 w-5'} />}
    </TrackToggle>
  );
}

function CameraIcon() {
  const { isCameraEnabled } = useLocalParticipant();
  return isCameraEnabled ? <Video className="h-5 w-5" /> : <VideoOff className="h-5 w-5" />;
}

function ScreenIcon() {
  const { isScreenShareEnabled } = useLocalParticipant();
  return isScreenShareEnabled ? <MonitorX className="h-5 w-5" /> : <MonitorUp className="h-5 w-5" />;
}

/** Auflegen; wer den Anruf gestartet hat, kann ihn auch für alle beenden */
function HangUp({ canEndForAll }: { canEndForAll: boolean }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useDismiss(open, box, () => setOpen(false));

  if (!canEndForAll) {
    return (
      <RoundButton danger label="Auflegen" onClick={leaveCall} className="ml-2 w-16">
        <PhoneOff className="h-5 w-5" />
      </RoundButton>
    );
  }
  return (
    <div ref={box} className="relative ml-2">
      <RoundButton danger label="Auflegen …" onClick={() => setOpen((v) => !v)} className="w-16">
        <PhoneOff className="h-5 w-5" />
      </RoundButton>
      {open && (
        <div className="absolute bottom-full right-0 z-30 mb-3 w-56 overflow-hidden rounded-xl bg-[#181b21] text-sm shadow-2xl ring-1 ring-white/10">
          <button type="button" onClick={leaveCall} className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-white/10">
            <PhoneOff className="h-4 w-4 shrink-0" />
            <span>
              Anruf verlassen
              <span className="block text-xs text-white/50">Die anderen können weitersprechen</span>
            </span>
          </button>
          <button
            type="button"
            onClick={() => void endCallForAll()}
            className="flex w-full items-center gap-2 border-t border-white/10 px-3 py-2.5 text-left text-danger hover:bg-danger/15"
          >
            <Users className="h-4 w-4 shrink-0" />
            <span>
              Für alle beenden
              <span className="block text-xs text-white/50">Alle, auch Gäste, werden getrennt</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}

function RoundButton({
  label,
  onClick,
  children,
  danger,
  active,
  dot,
  badge,
  small,
  className,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  danger?: boolean;
  active?: boolean;
  dot?: boolean;
  /** Zähler oben rechts (z. B. ungelesene Nachrichten); 0 = keiner */
  badge?: number;
  small?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      aria-label={label}
      className={cn(
        'relative flex shrink-0 items-center justify-center rounded-full transition-colors',
        small ? 'h-8 w-8' : 'h-11 w-11',
        danger ? 'bg-danger hover:brightness-110' : active ? 'bg-primary hover:brightness-110' : 'bg-white/10 hover:bg-white/20',
        className,
      )}
    >
      {children}
      {badge ? (
        <span
          className={cn(
            'absolute flex min-w-[18px] items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-[18px] text-white ring-2 ring-[#0f1115]',
            small ? '-right-1.5 -top-1.5' : '-right-1 -top-1',
          )}
          aria-hidden
        >
          {badge > 99 ? '99+' : badge}
        </span>
      ) : (
        dot && <span className="absolute right-1.5 top-1.5 h-2.5 w-2.5 rounded-full bg-primary ring-2 ring-[#0f1115]" />
      )}
    </button>
  );
}

/** Laufzeit des Anrufs (mm:ss bzw. h:mm:ss) */
function useElapsed(since: number): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
