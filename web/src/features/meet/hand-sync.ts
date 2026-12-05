/**
 * „Hand heben“ im Anruf über den Datenkanal (wie Chat und Whiteboard): kein Server-Zustand, Gäste machen mit.
 *
 * Jeder meldet nur seine eigene Hand („hand“). Wer neu dazukommt, fragt nach („request“), und wer gerade
 * die Hand oben hat, antwortet ihm direkt („state“). Wer den Anruf verlässt, verliert seine Hand.
 * Absender ist immer die LiveKit-Identität des Pakets – niemand kann eine fremde Hand heben oder senken.
 * Die Reihenfolge (wer zuerst) ergibt sich aus dem Zeitpunkt. Fremden Zeitangaben wird nur beim Nachladen
 * des Zustands („state“ kurz nach dem eigenen „request“) geglaubt, begrenzt auf die letzten 24 Stunden –
 * live gemeldete Hände zählen ab Empfang, sonst könnte sich jemand mit erfundenem Zeitpunkt vordrängeln.
 */
import { RoomEvent, type Room, type RemoteParticipant } from 'livekit-client';
import { MEET_TOPIC_HAND } from '@tellr/shared';

export interface RaisedHand {
  /** LiveKit-Identität */
  identity: string;
  /** Seit wann (für die Reihenfolge) */
  at: number;
}

type Msg = { t: 'hand'; up: boolean; at: number } | { t: 'state'; at: number } | { t: 'request' };

const enc = new TextEncoder();
const dec = new TextDecoder();
const EMPTY: RaisedHand[] = [];
/** So lange nach dem eigenen „request“ werden „state“-Antworten angenommen */
const STATE_WINDOW_MS = 30_000;
/** Ältester glaubhafter Zeitpunkt einer erhobenen Hand */
const MAX_HAND_AGE_MS = 24 * 3_600_000;

export class HandSync {
  private hands = new Map<string, number>();
  private list: RaisedHand[] = EMPTY;
  private listeners = new Set<() => void>();
  private raisedListeners = new Set<(identity: string) => void>();
  private requestedAt = 0;

  constructor(private room: Room) {
    room.on(RoomEvent.DataReceived, this.onData);
    room.on(RoomEvent.ParticipantConnected, this.onJoined);
    room.on(RoomEvent.ParticipantDisconnected, this.onLeft);
  }

  dispose() {
    this.room.off(RoomEvent.DataReceived, this.onData);
    this.room.off(RoomEvent.ParticipantConnected, this.onJoined);
    this.room.off(RoomEvent.ParticipantDisconnected, this.onLeft);
  }

  /** Erhobene Hände in der Reihenfolge des Meldens (neue Referenz bei jeder Änderung) */
  raised = () => this.list;

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };

  /** Jemand anderes hat gerade die Hand gehoben (nicht beim Nachladen des Zustands) */
  onRaised(fn: (identity: string) => void) {
    this.raisedListeners.add(fn);
    return () => void this.raisedListeners.delete(fn);
  }

  isRaised(identity: string) {
    return this.hands.has(identity);
  }

  /** Eigene Hand heben bzw. senken */
  setOwn(up: boolean) {
    const me = this.room.localParticipant.identity;
    const at = Date.now();
    this.set(me, up ? at : null);
    this.publish({ t: 'hand', up, at });
  }

  /** Beim Betreten des Anrufs: erhobene Hände erfragen */
  requestState() {
    this.requestedAt = Date.now();
    this.publish({ t: 'request' });
  }

  private set(identity: string, at: number | null): boolean {
    if (at === null ? !this.hands.has(identity) : this.hands.has(identity)) return false;
    if (at === null) this.hands.delete(identity);
    else this.hands.set(identity, at);
    this.list = [...this.hands].map(([id, t]) => ({ identity: id, at: t })).sort((a, b) => a.at - b.at || (a.identity < b.identity ? -1 : 1));
    for (const fn of this.listeners) fn();
    return true;
  }

  private publish(msg: Msg, to?: string[]) {
    if (this.room.state !== 'connected' || this.room.remoteParticipants.size === 0) return;
    void this.room.localParticipant
      .publishData(enc.encode(JSON.stringify(msg)), {
        reliable: true,
        topic: MEET_TOPIC_HAND,
        ...(to ? { destinationIdentities: to } : {}),
      })
      .catch(() => undefined);
  }

  private sendOwnState(to: string) {
    const at = this.hands.get(this.room.localParticipant.identity);
    if (at !== undefined) this.publish({ t: 'state', at }, [to]);
  }

  /** Neu im Anruf: eigene Hand mitteilen (etwas verzögert, bis die Verbindung steht) */
  private onJoined = (p: RemoteParticipant) => {
    if (!this.hands.has(this.room.localParticipant.identity)) return;
    window.setTimeout(() => this.sendOwnState(p.identity), 800 + Math.random() * 800);
  };

  private onLeft = (p: RemoteParticipant) => {
    this.set(p.identity, null);
  };

  private onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
    if (topic !== MEET_TOPIC_HAND || !participant) return;
    let msg: Msg;
    try {
      msg = JSON.parse(dec.decode(payload)) as Msg;
    } catch {
      return;
    }
    const now = Date.now();
    switch (msg?.t) {
      case 'hand':
        if (typeof msg.up !== 'boolean') return;
        if (this.set(participant.identity, msg.up ? now : null) && msg.up) {
          for (const fn of this.raisedListeners) fn(participant.identity);
        }
        break;
      case 'state': {
        // Nur als Antwort auf das eigene Nachfragen beim Betreten
        if (now - this.requestedAt > STATE_WINDOW_MS) return;
        const v = msg.at;
        this.set(participant.identity, typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, now - MAX_HAND_AGE_MS), now) : now);
        break;
      }
      case 'request':
        this.sendOwnState(participant.identity);
        break;
    }
  };
}
