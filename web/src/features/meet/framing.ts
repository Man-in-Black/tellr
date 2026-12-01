/**
 * Automatischer Bildausschnitt: Gesichter in den Videokacheln mittig halten.
 *
 * Die Kacheln zeigen Kamerabilder mit object-fit: cover. Ist eine Kachel schmaler als 16:9 (zwei
 * Personen nebeneinander, Kacheln fast hochkant), schneidet der Browser links und rechts ab – immer
 * mittig. Wer seitlich im Bild sitzt, ist dann halb oder gar nicht zu sehen.
 *
 * Deshalb sucht jeder Teilnehmer zweimal pro Sekunde, wo er selbst im eigenen Kamerabild ist
 * (MediaPipe-Selfie-Segmentierung wie bei den Hintergrund-Effekten, auf einem kleinen Bild und auf
 * der CPU) und schickt die Position des Kopfes über den Datenkanal an die anderen. Jede Kachel
 * verschiebt den Ausschnitt dann per object-position so, dass der Kopf möglichst mittig liegt.
 * Das Video selbst bleibt unverändert, jede Kachel schneidet passend zu ihrer eigenen Größe zu.
 *
 * Die Analyse läuft bei dem, der die Kamera hat – niemand muss fremde Videos auswerten, und das
 * Bild verlässt den Rechner dafür nicht.
 */
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { RoomEvent, Track, type RemoteParticipant, type Room } from 'livekit-client';
// Kommt mit @livekit/track-processors (dieselbe Version wie für die Hintergrund-Effekte)
import type { ImageSegmenter } from '@mediapipe/tasks-vision';
import { MEET_TOPIC_FRAMING } from '@tellr/shared';

/** Kopfposition im Kamerabild, jeweils 0–1 (x von links, y von oben; ungespiegelt) */
export interface FramingPoint {
  x: number;
  y: number;
}

const WASM = '/mediapipe/wasm';
const MODEL = '/mediapipe/selfie_segmenter.tflite';
/** Analyse-Takt und Längste Kante des Analysebilds */
const INTERVAL_MS = 500;
const SAMPLE_EDGE = 160;
/** Ab dieser Modell-Sicherheit gilt ein Pixel als Person */
const PERSON = 0.5;
/** Weniger Personen-Pixel (Anteil am Bild): niemand im Bild – letzten Ausschnitt behalten */
const MIN_AREA = 0.01;
/** Kopf: Band unter der Kopfoberkante (Anteil der Bildhöhe); das Gesicht sitzt etwa bei 40 % davon */
const HEAD_BAND = 0.3;
const FACE_IN_BAND = 0.4;
/** Glättung je Messung und kleinste Änderung, die verschickt wird (gegen Zittern und Datenflut) */
const SMOOTH = 0.5;
const MIN_MOVE = 0.03;
/** Gesicht in der Kachel: waagerecht mittig, senkrecht etwas über der Mitte (Platz für den Oberkörper) */
const ANCHOR_X = 0.5;
const ANCHOR_Y = 0.4;

const enc = new TextEncoder();
const dec = new TextDecoder();

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Kopfposition aus der Personen-Maske: Kopfoberkante = erste Zeile mit nennenswert Person,
 * waagerecht der Schwerpunkt der Personen-Pixel im Band darunter (Schultern und Arme zählen so
 * kaum mit). Null, wenn niemand im Bild ist.
 */
function locate(mask: Float32Array, w: number, h: number): FramingPoint | null {
  const rows = new Uint16Array(h);
  let total = 0;
  for (let y = 0; y < h; y++) {
    let n = 0;
    for (let x = 0; x < w; x++) if (mask[y * w + x]! >= PERSON) n++;
    rows[y] = n;
    total += n;
  }
  if (total < MIN_AREA * w * h) return null;
  const minRow = Math.max(2, Math.round(w * 0.02));
  let top = 0;
  while (top < h && rows[top]! < minRow) top++;
  if (top >= h) return null;
  const band = Math.max(1, Math.round(h * HEAD_BAND));
  const end = Math.min(h, top + band);
  let sum = 0;
  let n = 0;
  for (let y = top; y < end; y++) {
    for (let x = 0; x < w; x++) {
      if (mask[y * w + x]! >= PERSON) {
        sum += x + 0.5;
        n++;
      }
    }
  }
  if (!n) return null;
  return { x: sum / n / w, y: Math.min(1, (top + band * FACE_IN_BAND) / h) };
}

export class FramingSync {
  private points = new Map<string, FramingPoint>();
  private listeners = new Set<() => void>();
  private timer = 0;
  private segmenter: Promise<ImageSegmenter | null> | null = null;
  private video: HTMLVideoElement | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private smoothed: FramingPoint | null = null;
  private sent: FramingPoint | null = null;
  private busy = false;
  private running = false;

  constructor(private room: Room) {}

  /** Starten; gibt die Funktion zum Beenden zurück (für useEffect – wieder startbar, StrictMode) */
  start(): () => void {
    this.running = true;
    this.room.on(RoomEvent.DataReceived, this.onData);
    this.room.on(RoomEvent.ParticipantConnected, this.onJoined);
    this.room.on(RoomEvent.ParticipantDisconnected, this.onLeft);
    this.timer = window.setInterval(() => void this.tick(), INTERVAL_MS);
    return () => {
      this.running = false;
      window.clearInterval(this.timer);
      this.room.off(RoomEvent.DataReceived, this.onData);
      this.room.off(RoomEvent.ParticipantConnected, this.onJoined);
      this.room.off(RoomEvent.ParticipantDisconnected, this.onLeft);
      this.stopVideo();
      const segmenter = this.segmenter;
      this.segmenter = null;
      void segmenter?.then((s) => s?.close());
    };
  }

  /** Letzte bekannte Kopfposition einer Person (gleiche Referenz, solange unverändert) */
  point = (identity: string): FramingPoint | null => this.points.get(identity) ?? null;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private setPoint(identity: string, p: FramingPoint | null) {
    if (p) this.points.set(identity, p);
    else if (!this.points.delete(identity)) return;
    for (const fn of this.listeners) fn();
  }

  /* ───────────── Eigene Kamera auswerten ───────────── */

  private async tick() {
    if (this.busy || !this.running) return;
    const pub = this.room.localParticipant.getTrackPublication(Track.Source.Camera);
    const media = pub && !pub.isMuted ? pub.track?.mediaStreamTrack : undefined;
    if (!media || media.readyState !== 'live') {
      this.smoothed = null;
      this.stopVideo();
      return;
    }
    this.busy = true;
    try {
      const loading = (this.segmenter ??= this.loadSegmenter());
      const segmenter = await loading;
      // Inzwischen beendet: das Modell schließt stop(), sobald es geladen ist
      const frame = segmenter && this.running && this.segmenter === loading ? this.grab(media) : null;
      if (!segmenter || !frame) return;
      const result = segmenter.segment(frame);
      try {
        const mask = result.confidenceMasks?.[0];
        if (mask) this.update(locate(mask.getAsFloat32Array(), mask.width, mask.height));
      } finally {
        result.close();
      }
    } catch {
      // Auswertung ist nur Komfort – Fehler ändern nichts am Anruf
    } finally {
      this.busy = false;
    }
  }

  private async loadSegmenter(): Promise<ImageSegmenter | null> {
    try {
      const { FilesetResolver, ImageSegmenter } = await import('@mediapipe/tasks-vision');
      const files = await FilesetResolver.forVisionTasks(WASM);
      return await ImageSegmenter.createFromOptions(files, {
        // CPU: das Bild ist winzig, und so bleibt die GPU den Hintergrund-Effekten
        baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      });
    } catch {
      return null;
    }
  }

  /** Aktuelles Kamerabild verkleinert auf eine Leinwand (beim ersten Aufruf je Spur noch nichts) */
  private grab(media: MediaStreamTrack): HTMLCanvasElement | null {
    if (!this.video) {
      this.video = document.createElement('video');
      this.video.muted = true;
      this.video.playsInline = true;
    }
    const video = this.video;
    if ((video.srcObject as MediaStream | null)?.getVideoTracks()[0] !== media) {
      video.srcObject = new MediaStream([media]);
      void video.play().catch(() => undefined);
      return null;
    }
    if (video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) return null;
    const scale = SAMPLE_EDGE / Math.max(video.videoWidth, video.videoHeight);
    const w = Math.max(1, Math.round(video.videoWidth * scale));
    const h = Math.max(1, Math.round(video.videoHeight * scale));
    this.canvas ??= document.createElement('canvas');
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    return this.canvas;
  }

  private stopVideo() {
    if (!this.video?.srcObject) return;
    this.video.pause();
    this.video.srcObject = null;
  }

  private update(p: FramingPoint | null) {
    if (!p) return;
    const prev = this.smoothed;
    const s = prev ? { x: prev.x + (p.x - prev.x) * SMOOTH, y: prev.y + (p.y - prev.y) * SMOOTH } : p;
    this.smoothed = s;
    const sent = this.sent;
    if (sent && Math.abs(s.x - sent.x) < MIN_MOVE && Math.abs(s.y - sent.y) < MIN_MOVE) return;
    const next = { x: round(s.x), y: round(s.y) };
    this.sent = next;
    this.setPoint(this.room.localParticipant.identity, next);
    this.publish(next);
  }

  /* ───────────── Datenkanal ───────────── */

  private publish(p: FramingPoint, to?: string[]) {
    if (this.room.state !== 'connected' || this.room.remoteParticipants.size === 0) return;
    void this.room.localParticipant
      .publishData(enc.encode(JSON.stringify(p)), {
        reliable: true,
        topic: MEET_TOPIC_FRAMING,
        ...(to ? { destinationIdentities: to } : {}),
      })
      .catch(() => undefined);
  }

  /** Neu im Anruf: aktuellen Ausschnitt zuschicken (etwas verzögert, bis die Verbindung steht) */
  private onJoined = (p: RemoteParticipant) => {
    window.setTimeout(() => {
      if (this.sent && this.running) this.publish(this.sent, [p.identity]);
    }, 800);
  };

  private onLeft = (p: RemoteParticipant) => this.setPoint(p.identity, null);

  private onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    if (topic !== MEET_TOPIC_FRAMING || !participant || payload.byteLength > 200) return;
    try {
      const p = JSON.parse(dec.decode(payload)) as { x?: unknown; y?: unknown } | null;
      if (p && unit(p.x) && unit(p.y)) this.setPoint(participant.identity, { x: p.x, y: p.y });
    } catch {
      // kaputtes Paket: ignorieren
    }
  };
}

/* ───────────── Kacheln ───────────── */

export const FramingContext = createContext<FramingSync | null>(null);

const noSubscribe = () => () => undefined;

interface Geometry {
  /** Kachel (Video-Element) und Videobild in Pixeln */
  bw: number;
  bh: number;
  vw: number;
  vh: number;
}

/** object-position (in %) für eine Achse: Punkt c (0–1 im Bild) möglichst an anchor (0–1 der Kachel) */
function axis(c: number, box: number, drawn: number, anchor: number): number {
  const overflow = drawn - box;
  if (overflow < 1) return 50;
  return Math.min(1, Math.max(0, (c * drawn - anchor * box) / overflow)) * 100;
}

/**
 * Ausschnitt für das Video einer Kamera-Kachel: Ref für das <video> und Stil mit object-position.
 * Ohne bekannte Kopfposition bleibt alles wie bei LiveKit (mittig).
 */
export function useFraming(identity: string, enabled: boolean, videoKey: string | undefined) {
  const sync = useContext(FramingContext);
  const point = useSyncExternalStore(sync?.subscribe ?? noSubscribe, () => (enabled && sync ? sync.point(identity) : null));
  const ref = useRef<HTMLVideoElement>(null);
  const [geo, setGeo] = useState<Geometry | null>(null);
  const active = !!point;

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const measure = () =>
      setGeo((g) => {
        const n = { bw: el.clientWidth, bh: el.clientHeight, vw: el.videoWidth, vh: el.videoHeight };
        return g && g.bw === n.bw && g.bh === n.bh && g.vw === n.vw && g.vh === n.vh ? g : n;
      });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // „resize“: andere Auflösung des Videos (Simulcast-Ebene, Kamerawechsel)
    el.addEventListener('resize', measure);
    el.addEventListener('loadedmetadata', measure);
    return () => {
      ro.disconnect();
      el.removeEventListener('resize', measure);
      el.removeEventListener('loadedmetadata', measure);
    };
  }, [active, videoKey]);

  let style: CSSProperties | undefined;
  // Nur bei Querformat: LiveKit zeigt Hochkant-Videos mit object-fit: contain (nichts abgeschnitten)
  if (point && geo && geo.bw && geo.bh && geo.vw > geo.vh) {
    const scale = Math.max(geo.bw / geo.vw, geo.bh / geo.vh);
    style = {
      objectPosition: `${axis(point.x, geo.bw, geo.vw * scale, ANCHOR_X)}% ${axis(point.y, geo.bh, geo.vh * scale, ANCHOR_Y)}%`,
      transition: 'object-position 0.8s ease-out',
    };
  }
  return { ref, style };
}
