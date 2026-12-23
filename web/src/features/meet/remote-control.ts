/**
 * Fernsteuerung geteilter Bildschirme über den Datenkanal (wie Hand heben, Chat und Whiteboard).
 *
 * Wer zusieht, fragt bei der teilenden Person an („req“). Deren Tellr prüft die Admin-Vorgaben (Fernsteuerung an,
 * Gäste nur, wenn erlaubt), ob ein ganzer Bildschirm aus der Desktop-App geteilt wird und ob schon jemand steuert –
 * und fragt dann die teilende Person. Erst nach „Erlauben“ startet die Desktop-App die Steuerung und meldet allen
 * („ctl“), wer gerade steuert. Maus und Tastatur gehen danach nur an die teilende Person; ihr Tellr reicht nur
 * Eingaben der freigegebenen LiveKit-Identität an die App weiter. Absender ist immer die Identität des Pakets
 * (vom Server im Token festgelegt) – niemand kann im Namen anderer anfragen oder steuern.
 *
 * Mausbewegungen laufen über den verlustbehafteten Kanal (schnell, Aussetzer egal), Klicks, Mausrad und Tasten
 * zuverlässig – Klicks tragen ihre Position selbst, die Reihenfolge der Kanäle spielt also keine Rolle.
 * Tasten gehen als physische Taste (KeyboardEvent.code); Strg und Cmd werden zwischen Mac und anderen Systemen
 * getauscht, damit Strg+C am PC auf dem Mac kopiert (und umgekehrt).
 */
import { RoomEvent, Track, type RemoteParticipant, type Room, type TrackPublication, type Participant } from 'livekit-client';
import { MEET_TOPIC_REMOTE } from '@tellr/shared';
import { desktop, type RemoteControlSurface } from '@/lib/desktop';
import { isGuestParticipant, plainName } from './names';

/** Warum die teilende Person bzw. ihr Tellr die Anfrage abgelehnt hat */
export type RemoteDenyReason = 'rejected' | 'busy' | 'browser' | 'window' | 'not-sharing' | 'disabled' | 'guest' | 'failed' | 'timeout';

type Msg =
  | { t: 'req'; mac: boolean }
  | { t: 'cancel' }
  | { t: 'deny'; r: RemoteDenyReason }
  | { t: 'ctl'; who: string | null }
  | { t: 'm'; x: number; y: number }
  | { t: 'b'; x: number; y: number; b: number; d: boolean; n: number }
  | { t: 'w'; dx: number; dy: number }
  | { t: 'k'; c: string; d: boolean };

/** Eingaben für die Desktop-App (ohne Steuerungsnachrichten) */
export type RemoteInput = Extract<Msg, { t: 'm' | 'b' | 'w' | 'k' }>;

export interface RemoteState {
  /** Bei wem man gerade angefragt hat (Identität der teilenden Person) */
  requested: string | null;
  /** Wessen Bildschirm man gerade steuert */
  controlling: string | null;
  /** Wer den eigenen Bildschirm gerade steuert */
  controller: string | null;
  /** Wer welchen Bildschirm steuert (teilende Person → steuernde Person), aus den „ctl“-Meldungen */
  controlledBy: Record<string, string>;
}

export interface RemoteRequest {
  identity: string;
  guest: boolean;
}

/** Vorgaben aus dem Beitritt (Admin-Einstellungen) */
export interface RemotePolicy {
  allowed: boolean;
  guests: boolean;
}

const enc = new TextEncoder();
const dec = new TextDecoder();
/** So lange wartet eine Anfrage auf Antwort */
export const REQUEST_TIMEOUT_MS = 60_000;
const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
const SWAP: Record<string, string> = { ControlLeft: 'MetaLeft', MetaLeft: 'ControlLeft', ControlRight: 'MetaRight', MetaRight: 'ControlRight' };
const CODE_RE = /^[A-Za-z0-9]{1,24}$/;

const num01 = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
const int = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;

/** Eingabe aus einem Paket prüfen und auf das Nötigste reduzieren (nichts Fremdes an die App weiterreichen) */
function cleanInput(msg: Msg): RemoteInput | null {
  switch (msg.t) {
    case 'm':
      return num01(msg.x) && num01(msg.y) ? { t: 'm', x: msg.x, y: msg.y } : null;
    case 'b':
      return num01(msg.x) && num01(msg.y) && int(msg.b, 0, 2) && typeof msg.d === 'boolean' && int(msg.n, 1, 3)
        ? { t: 'b', x: msg.x, y: msg.y, b: msg.b, d: msg.d, n: msg.n }
        : null;
    case 'w':
      return int(msg.dx, -20, 20) && int(msg.dy, -20, 20) && (msg.dx || msg.dy) ? { t: 'w', dx: msg.dx, dy: msg.dy } : null;
    case 'k':
      return typeof msg.c === 'string' && CODE_RE.test(msg.c) && typeof msg.d === 'boolean' ? { t: 'k', c: msg.c, d: msg.d } : null;
    default:
      return null;
  }
}

export class RemoteControlSync {
  private state: RemoteState = { requested: null, controlling: null, controller: null, controlledBy: {} };
  private listeners = new Set<() => void>();
  private requestListeners = new Set<(r: RemoteRequest) => void>();
  private requestGoneListeners = new Set<(identity: string) => void>();
  private deniedListeners = new Set<(host: string, reason: RemoteDenyReason) => void>();
  private endedListeners = new Set<(info: { role: 'host' | 'viewer'; other: string; reason: string }) => void>();
  /** Offene Anfragen an mich: Identität → Mac? */
  private pending = new Map<string, boolean>();
  /** Steuert die freigegebene Person von einem Mac aus? */
  private controllerMac = false;
  private requestTimer = 0;
  private stopDesktopListener: (() => void) | null = null;

  constructor(
    private room: Room,
    private policy: RemotePolicy,
  ) {
    room.on(RoomEvent.DataReceived, this.onData);
    room.on(RoomEvent.ParticipantConnected, this.onJoined);
    room.on(RoomEvent.ParticipantDisconnected, this.onLeft);
    room.on(RoomEvent.LocalTrackUnpublished, this.onLocalUnpublished);
    room.on(RoomEvent.TrackUnpublished, this.onRemoteUnpublished);
    this.stopDesktopListener = desktop?.remoteControl?.onStopped?.((reason) => this.hostEnded(reason, false)) ?? null;
  }

  dispose() {
    this.room.off(RoomEvent.DataReceived, this.onData);
    this.room.off(RoomEvent.ParticipantConnected, this.onJoined);
    this.room.off(RoomEvent.ParticipantDisconnected, this.onLeft);
    this.room.off(RoomEvent.LocalTrackUnpublished, this.onLocalUnpublished);
    this.room.off(RoomEvent.TrackUnpublished, this.onRemoteUnpublished);
    this.stopDesktopListener?.();
    window.clearTimeout(this.requestTimer);
    if (this.state.controller) desktop?.remoteControl?.stop();
    if (this.state.controlling) this.publish({ t: 'cancel' }, [this.state.controlling]);
    if (this.state.requested) this.publish({ t: 'cancel' }, [this.state.requested]);
  }

  /* ───────────── Zustand für React ───────────── */

  snapshot = () => this.state;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  private patch(p: Partial<RemoteState>) {
    this.state = { ...this.state, ...p };
    for (const fn of this.listeners) fn();
  }

  private on<T>(set: Set<T>, fn: T) {
    set.add(fn);
    return () => void set.delete(fn);
  }

  /** Jemand fragt an, meinen Bildschirm zu steuern (Vorgaben schon geprüft) */
  onRequest = (fn: (r: RemoteRequest) => void) => this.on(this.requestListeners, fn);
  /** Anfrage erledigt (zurückgezogen, Person gegangen, Freigabe beendet) – Hinweis schließen */
  onRequestGone = (fn: (identity: string) => void) => this.on(this.requestGoneListeners, fn);
  /** Meine Anfrage wurde abgelehnt */
  onDenied = (fn: (host: string, reason: RemoteDenyReason) => void) => this.on(this.deniedListeners, fn);
  /** Steuerung beendet (als steuernde oder gesteuerte Person) */
  onEnded = (fn: (info: { role: 'host' | 'viewer'; other: string; reason: string }) => void) => this.on(this.endedListeners, fn);

  /** Darf ich überhaupt anfragen? (Admin-Vorgaben; ob die andere Seite kann, entscheidet sie selbst) */
  canRequest(): boolean {
    return this.policy.allowed && (this.policy.guests || !isGuestParticipant(this.room.localParticipant));
  }

  /* ───────────── Als zusehende Person ───────────── */

  request(host: string) {
    if (!this.canRequest() || this.state.controlling || this.state.requested) return;
    this.patch({ requested: host });
    this.publish({ t: 'req', mac: IS_MAC }, [host]);
    window.clearTimeout(this.requestTimer);
    this.requestTimer = window.setTimeout(() => {
      if (this.state.requested !== host) return;
      this.publish({ t: 'cancel' }, [host]);
      this.patch({ requested: null });
      for (const fn of this.deniedListeners) fn(host, 'timeout');
      // Länger als bei der teilenden Person: Nach „Erlauben“ kann dort noch der Systemdialog (Wayland, macOS) offen sein.
      // Reagiert sie gar nicht, meldet ihr Tellr den Ablauf nach REQUEST_TIMEOUT_MS selbst.
    }, REQUEST_TIMEOUT_MS + 60_000);
  }

  cancelRequest() {
    const host = this.state.requested;
    if (!host) return;
    window.clearTimeout(this.requestTimer);
    this.publish({ t: 'cancel' }, [host]);
    this.patch({ requested: null });
  }

  /** Steuerung abgeben */
  release() {
    const host = this.state.controlling;
    if (!host) return;
    this.publish({ t: 'cancel' }, [host]);
    this.patch({ controlling: null });
    this.emitEnded('viewer', host, 'released');
  }

  /** Eingabe an die gesteuerte Person (nur solange man steuert) */
  send(input: RemoteInput) {
    const host = this.state.controlling;
    if (!host) return;
    this.publish(input, [host], input.t !== 'm');
  }

  /* ───────────── Als teilende Person ───────────── */

  /** Anfrage annehmen: Desktop-App startet die Steuerung (fragt unter Wayland bzw. macOS ggf. selbst noch nach) */
  async approve(identity: string): Promise<{ ok: true } | { ok: false; message: string }> {
    const mac = this.pending.get(identity);
    if (mac === undefined) return { ok: false, message: 'Die Anfrage ist nicht mehr aktuell.' };
    this.pending.delete(identity);
    this.goneRequest(identity);
    const deny = (r: RemoteDenyReason, message: string) => {
      this.publish({ t: 'deny', r }, [identity]);
      return { ok: false as const, message };
    };
    if (!this.room.getParticipantByIdentity(identity)) return { ok: false, message: 'Die Person ist nicht mehr im Anruf.' };
    if (this.state.controller) return deny('busy', 'Es steuert schon jemand deinen Bildschirm.');
    const rc = desktop?.remoteControl;
    if (!rc) return deny('browser', 'Fernsteuerung geht nur mit der Tellr-Desktop-App.');
    const surface = this.sharedSurface();
    if (!surface) return deny('not-sharing', 'Du teilst gerade keinen Bildschirm.');
    if (surface.displaySurface && surface.displaySurface !== 'monitor') {
      return deny('window', 'Steuern lässt sich nur ein ganzer Bildschirm, kein einzelnes Fenster.');
    }
    const p = this.room.getParticipantByIdentity(identity);
    const name = plainName(p?.name, 'Jemand');
    let result: Awaited<ReturnType<NonNullable<typeof rc>['start']>>;
    try {
      result = await rc.start({ controller: identity, name: isGuestParticipant(p ?? { identity }) ? `Gast: ${name}` : name, surface });
    } catch (err) {
      result = { ok: false, error: 'failed', message: err instanceof Error ? err.message : String(err) };
    }
    if (!result.ok) return deny('failed', result.message || 'Die Fernsteuerung ließ sich nicht starten.');
    // Inzwischen gegangen bzw. Freigabe beendet?
    if (!this.room.getParticipantByIdentity(identity) || !this.sharedSurface()) {
      rc.stop();
      return { ok: false, message: 'Die Freigabe bzw. die Person ist inzwischen weg.' };
    }
    this.controllerMac = mac;
    this.patch({ controller: identity });
    this.announce();
    return { ok: true };
  }

  reject(identity: string, reason: RemoteDenyReason = 'rejected') {
    if (!this.pending.delete(identity)) return;
    this.goneRequest(identity);
    this.publish({ t: 'deny', r: reason }, [identity]);
  }

  /** Steuerung des eigenen Bildschirms beenden */
  stopHosting(reason = 'stopped') {
    if (!this.state.controller) return;
    desktop?.remoteControl?.stop();
    this.hostEnded(reason, true);
  }

  private hostEnded(reason: string, local: boolean) {
    const who = this.state.controller;
    if (!who) return;
    this.patch({ controller: null });
    this.announce();
    if (!local || reason !== 'stopped') this.emitEnded('host', who, reason);
  }

  /** Geteilter Bildschirm (eigene Freigabe) – null, wenn man nichts teilt */
  private sharedSurface(): RemoteControlSurface | null {
    const pub = this.room.localParticipant.getTrackPublication(Track.Source.ScreenShare);
    const track = pub?.track?.mediaStreamTrack;
    if (!track || track.readyState !== 'live') return null;
    const s = track.getSettings() as MediaTrackSettings & { displaySurface?: string };
    return { displaySurface: s.displaySurface ?? '', width: s.width ?? 0, height: s.height ?? 0 };
  }

  /** Allen mitteilen, wer meinen Bildschirm steuert */
  private announce(to?: string[]) {
    this.publish({ t: 'ctl', who: this.state.controller }, to);
  }

  private goneRequest(identity: string) {
    for (const fn of this.requestGoneListeners) fn(identity);
  }

  private emitEnded(role: 'host' | 'viewer', other: string, reason: string) {
    for (const fn of this.endedListeners) fn({ role, other, reason });
  }

  /* ───────────── Datenkanal ───────────── */

  private publish(msg: Msg, to?: string[], reliable = true) {
    if (this.room.state !== 'connected' || this.room.remoteParticipants.size === 0) return;
    void this.room.localParticipant
      .publishData(enc.encode(JSON.stringify(msg)), { reliable, topic: MEET_TOPIC_REMOTE, ...(to ? { destinationIdentities: to } : {}) })
      .catch(() => undefined);
  }

  private onJoined = (p: RemoteParticipant) => {
    if (this.state.controller) window.setTimeout(() => this.announce([p.identity]), 800 + Math.random() * 800);
  };

  private onLeft = (p: RemoteParticipant) => {
    const id = p.identity;
    if (this.pending.delete(id)) this.goneRequest(id);
    if (this.state.controller === id) this.stopHosting('left');
    if (this.state.requested === id) {
      window.clearTimeout(this.requestTimer);
      this.patch({ requested: null });
    }
    if (this.state.controlling === id) {
      this.patch({ controlling: null });
      this.emitEnded('viewer', id, 'left');
    }
    if (id in this.state.controlledBy) {
      const { [id]: _, ...rest } = this.state.controlledBy;
      this.patch({ controlledBy: rest });
    }
  };

  /** Eigene Freigabe beendet: Steuerung und offene Anfragen erledigt */
  private onLocalUnpublished = (pub: TrackPublication) => {
    if (pub.source !== Track.Source.ScreenShare) return;
    for (const id of [...this.pending.keys()]) this.reject(id, 'not-sharing');
    this.stopHosting('unshared');
  };

  /** Freigabe der anderen Seite beendet */
  private onRemoteUnpublished = (pub: TrackPublication, p: RemoteParticipant) => {
    if (pub.source !== Track.Source.ScreenShare) return;
    const id = p.identity;
    if (this.state.requested === id) {
      window.clearTimeout(this.requestTimer);
      this.patch({ requested: null });
    }
    if (this.state.controlling === id) {
      this.patch({ controlling: null });
      this.emitEnded('viewer', id, 'unshared');
    }
  };

  private onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    if (topic !== MEET_TOPIC_REMOTE || !participant) return;
    let msg: Msg;
    try {
      msg = JSON.parse(dec.decode(payload)) as Msg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const from = participant.identity;
    switch (msg.t) {
      case 'req':
        this.onRequestMsg(participant, msg.mac === true);
        break;
      case 'cancel':
        if (this.pending.delete(from)) this.goneRequest(from);
        if (this.state.controller === from) {
          desktop?.remoteControl?.stop();
          this.hostEnded('released', false);
        }
        break;
      case 'deny':
        if (this.state.requested === from) {
          window.clearTimeout(this.requestTimer);
          this.patch({ requested: null });
          for (const fn of this.deniedListeners) fn(from, msg.r);
        }
        break;
      case 'ctl': {
        // Nur Aussagen über den eigenen Bildschirm des Absenders
        const who = typeof msg.who === 'string' ? msg.who : null;
        const { [from]: _, ...rest } = this.state.controlledBy;
        const controlledBy = who ? { ...rest, [from]: who } : rest;
        const me = this.room.localParticipant.identity;
        if (who === me && this.state.controlling !== from) {
          // Steuern beginnt nur als Antwort auf die eigene, noch offene Anfrage – sonst könnte jede Person im Anruf
          // ungefragt Tastatur und Maus auf sich umlenken. Andernfalls (z. B. inzwischen zurückgezogen) gleich abgeben.
          if (this.state.requested === from && this.canRequest()) {
            window.clearTimeout(this.requestTimer);
            this.patch({ controlledBy, controlling: from, requested: null });
          } else {
            this.patch({ controlledBy });
            this.publish({ t: 'cancel' }, [from]);
          }
        } else if (who === me) {
          this.patch({ controlledBy });
        } else if (this.state.controlling === from) {
          this.patch({ controlledBy, controlling: null });
          this.emitEnded('viewer', from, 'stopped');
        } else this.patch({ controlledBy });
        break;
      }
      default: {
        if (this.state.controller !== from) return;
        const input = cleanInput(msg);
        if (!input) return;
        if (input.t === 'k' && this.controllerMac !== (desktop?.platform === 'darwin')) input.c = SWAP[input.c] ?? input.c;
        desktop?.remoteControl?.input(input);
      }
    }
  };

  private onRequestMsg(p: Participant, mac: boolean) {
    const id = p.identity;
    const deny = (r: RemoteDenyReason) => this.publish({ t: 'deny', r }, [id]);
    if (!this.policy.allowed) return deny('disabled');
    const guest = isGuestParticipant(p);
    if (guest && !this.policy.guests) return deny('guest');
    if (!desktop?.remoteControl) return deny('browser');
    if (!this.sharedSurface()) return deny('not-sharing');
    if (this.state.controller && this.state.controller !== id) return deny('busy');
    if (this.state.controller === id) return this.announce([id]);
    // Höchstens ein paar offene Anfragen gleichzeitig (kein Fluten mit Hinweisen)
    if (!this.pending.has(id) && this.pending.size >= 5) return deny('busy');
    const fresh = !this.pending.has(id);
    this.pending.set(id, mac);
    if (fresh) for (const fn of this.requestListeners) fn({ identity: id, guest });
  }
}

/** Text zur Ablehnung für die anfragende Person */
export function denyText(reason: RemoteDenyReason): string {
  switch (reason) {
    case 'rejected':
      return 'Die Anfrage wurde abgelehnt.';
    case 'busy':
      return 'Es steuert gerade schon jemand diesen Bildschirm.';
    case 'browser':
      return 'Steuern geht nur, wenn die teilende Person die Tellr-Desktop-App nutzt.';
    case 'window':
      return 'Geteilt wird nur ein Fenster – steuern lässt sich nur ein ganzer Bildschirm.';
    case 'not-sharing':
      return 'Die Bildschirmfreigabe ist beendet.';
    case 'disabled':
      return 'Fernsteuerung ist für diese Tellr-Instanz abgeschaltet.';
    case 'guest':
      return 'Gäste dürfen hier keine Bildschirme steuern.';
    case 'timeout':
      return 'Keine Antwort auf die Anfrage.';
    default:
      return 'Die Fernsteuerung ließ sich nicht starten.';
  }
}
