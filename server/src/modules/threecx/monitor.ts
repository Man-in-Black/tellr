/**
 * Eingehende Anrufe an den Nebenstellen der Benutzer erkennen und melden (SSE + Web Push) – je Anlage ein Monitor.
 *
 * Quelle ist der WebSocket der Call Control API (wss://…/callcontrol/ws): Er meldet nur, dass sich
 * an einer Nebenstelle etwas geändert hat; den Zustand (Ringing, Connected …) liest Tellr dann
 * per REST. Klappt der WebSocket nicht, fragt Tellr alle überwachten Nebenstellen alle paar
 * Sekunden ab (eine Anfrage für alle) und versucht es mit wachsendem Abstand erneut.
 *
 * Ablauf je Teilnehmer (Gesprächsbein an meiner Nebenstelle):
 *  Ringing → „klingelt“ · Connected → „angenommen“ · verschwindet ohne Annahme → „verpasst“
 *  (über Warteschlange/Ringgruppe nur „vorbei“ – da kann eine Kollegin angenommen haben).
 *
 * Beim Annehmen (v. a. über Warteschlange/Ringgruppe) ersetzt die 3CX das klingelnde Bein teils durch
 * ein neues: Das alte verschwindet, ein neues steht gleich auf „Connected“. Verschwundene Beine werden
 * deshalb kurz zurückgehalten; taucht an derselben Nebenstelle ein Bein desselben Anrufs (gleiche CallId
 * oder Gegenstelle) auf, übernimmt es die Meldung samt Schlüssel – die Anrufkarte bleibt offen.
 */
import type { ThreeCxCallerMatch, ThreeCxIncomingCall } from '@tellr/shared';
import { within } from '../../core/contact-search.js';
import { AppError } from '../../core/errors.js';
import type { ModuleContext } from '../../core/module.js';
import { users } from '../../core/users.js';
import { pushStore } from '../notifications/push.js';
import { lookupCaller, warmCallerIndex } from './caller.js';
import type { CcParticipant, CcWsMessage, ThreeCxClient } from './client.js';
import { lines, pbx, type InstanceRow } from './store.js';

/** Treffer der Kontaktsuche übernehmen; der erste liefert Name und Firma der Meldung */
function applyMatches(call: ThreeCxIncomingCall, matches: ThreeCxCallerMatch[]) {
  call.matches = matches;
  const first = matches[0];
  if (first) {
    call.name = first.name;
    call.company = first.company;
  }
}

/** Gastkonto? Gäste bekommen keine Anruf-Meldungen und keinen Push */
const isGuestAccount = (userId: string) => !!users.row(userId)?.is_guest;

const POLL_MS = 3_000;
const DEBOUNCE_MS = 250;
/** Neu verbinden, bevor das Token (60 min) abläuft */
const RECONNECT_EVERY_MS = 50 * 60_000;
const MAX_BACKOFF_MS = 5 * 60_000;
/** Nach Click-to-Call aus Tellr klingelt ggf. zuerst das eigene Telefon – das ist kein Anruf an mich */
const OUTGOING_GRACE_MS = 45_000;
/** Höchstens so lange auf die Kontaktsuche warten, bevor gemeldet wird (Treffer danach werden nachgemeldet) */
const LOOKUP_WAIT_MS = 1_500;
/** Spätestens dann gilt die Suche als ergebnislos */
const LOOKUP_MAX_MS = 20_000;
const WARM_EVERY_MS = 25 * 60_000;
/** So lange auf ein Nachfolge-Bein warten, bevor „vorbei“/„verpasst“ gemeldet wird (länger als ein Abfragetakt) */
const HANDOVER_MS = 4_000;

interface Tracked {
  id: string;
  dn: string;
  /** Wird gemeldet (sonst nur mitverfolgt, z. B. eigener Anruf) */
  notify: boolean;
  answered: boolean;
  /** Über Warteschlange/Ringgruppe – ohne Annahme nicht sicher verpasst */
  group: boolean;
  userIds: string[];
  /** Je Benutzer zuletzt gemeldeter Stand (Name kann je nach Kontakten verschieden sein) */
  calls: Map<string, ThreeCxIncomingCall>;
  /** Rufnummer für die Kontaktsuche (nicht bei internen Anrufen) */
  lookupNumber: string | null;
  /** CallId der 3CX (leer/0 = unbekannt) und Ziffern der Gegenstelle – zum Wiedererkennen nach einer Übergabe */
  callId: string;
  party: string;
}

const clean = (v: string | null | undefined) => (v ?? '').trim() || null;
const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');
/** CallId als Text; 0 bzw. fehlend = unbekannt (manche Anlagen liefern 0 für alle Anrufe) */
const idOf = (v: number | string | null | undefined) => (v === null || v === undefined || String(v) === '0' ? '' : String(v));

export class CallMonitor {
  private ws: WebSocket | null = null;
  private stopped = true;
  private failures = 0;
  private warned = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private renewTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private warmTimer: NodeJS.Timeout | null = null;
  private debounce = new Map<string, NodeJS.Timeout>();
  private tracked = new Map<string, Tracked>();
  private outgoing = new Map<string, { until: number; dest: string }>();
  /** Eben verschwundene, gemeldete Beine – warten kurz auf ein Nachfolge-Bein */
  private vanished = new Map<string, { t: Tracked; timer: NodeJS.Timeout }>();
  private polling = false;

  constructor(
    private ctx: ModuleContext,
    readonly instanceId: string,
  ) {}

  /** Anlage (aktuell aus der Datenbank – Name, Zugang) */
  private inst(): InstanceRow {
    return pbx.get(this.instanceId);
  }

  /** Nebenstellen dieser Anlage, deren Benutzer die Anlage nutzen dürfen und benachrichtigt werden wollen */
  private notifyLines() {
    const inst = pbx.row(this.instanceId);
    if (!inst) return [];
    return lines.forInstance(this.instanceId).filter((r) => r.notify_calls && pbx.canUse(inst, r.user_id));
  }

  start() {
    this.stop();
    const inst = pbx.row(this.instanceId);
    if (!inst || !pbx.ready(inst)) return;
    this.stopped = false;
    void this.connect();
    this.warm();
    this.warmTimer = setInterval(() => this.warm(), WARM_EVERY_MS);
    this.warmTimer.unref();
  }

  stop() {
    this.stopped = true;
    for (const t of [this.reconnectTimer, this.renewTimer, this.pollTimer]) if (t) clearTimeout(t);
    if (this.warmTimer) clearInterval(this.warmTimer);
    this.reconnectTimer = this.renewTimer = this.pollTimer = this.warmTimer = null;
    for (const t of this.debounce.values()) clearTimeout(t);
    this.debounce.clear();
    for (const v of this.vanished.values()) clearTimeout(v.timer);
    this.vanished.clear();
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {
      /* egal */
    }
    this.failures = 0;
  }

  /** Click-to-Call aus Tellr: Klingeln des eigenen Telefons nicht als eingehenden Anruf melden */
  noteOutgoing(dn: string, destination: string) {
    this.outgoing.set(dn, { until: Date.now() + OUTGOING_GRACE_MS, dest: digits(destination) });
  }

  private client(): ThreeCxClient {
    return pbx.client(this.inst());
  }

  private cacheKey(): string {
    return pbx.cacheKey(this.inst());
  }

  /** Kontakte der Benutzer mit Nebenstelle vorladen (erste Meldung soll nicht auf sie warten) */
  private warm() {
    for (const r of this.notifyLines()) warmCallerIndex(this.ctx, r.user_id);
  }

  /* ─────────── Verbindung ─────────── */

  private async connect() {
    if (this.stopped) return;
    let ws: WebSocket;
    try {
      ws = await this.client().openEvents();
    } catch (err) {
      this.onDown((err as Error).message);
      return;
    }
    if (this.stopped) {
      ws.close();
      return;
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.failures || this.warned) this.ctx.log.info({ instance: this.instanceId }, '3CX: Echtzeit-Verbindung für Anrufe steht');
      this.failures = 0;
      this.warned = false;
      this.stopPolling();
      // Stand abgleichen (was während der Unterbrechung passiert ist)
      void this.refreshAll();
      this.renewTimer = setTimeout(() => {
        this.renewTimer = null;
        ws.close();
      }, RECONNECT_EVERY_MS);
      this.renewTimer.unref();
    });
    ws.addEventListener('message', (e) => {
      // Fehler in diesem Listener würden als uncaughtException den Prozess beenden → vollständig abgesichert
      try {
        const msg = JSON.parse(String(e.data)) as CcWsMessage | null;
        if (!msg || typeof msg !== 'object') return;
        const entity = typeof msg.event?.entity === 'string' ? msg.event.entity : '';
        const m = /^\/callcontrol\/([^/]+)\/participants(?:\/|$)/.exec(entity);
        if (m) this.refreshSoon(decodeURIComponent(m[1]!));
      } catch {
        /* ungültige Nachricht ignorieren */
      }
    });
    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.renewTimer) clearTimeout(this.renewTimer);
      this.renewTimer = null;
      this.onDown('Verbindung geschlossen');
    });
    ws.addEventListener('error', () => {
      /* "close" folgt */
    });
  }

  private onDown(reason: string) {
    if (this.stopped) return;
    this.failures++;
    if (this.failures >= 3 && !this.warned) {
      this.warned = true;
      this.ctx.log.warn({ reason, instance: this.instanceId }, '3CX: WebSocket für Anrufe nicht verfügbar – frage stattdessen regelmäßig ab');
    }
    this.startPolling();
    const delay = Math.min(MAX_BACKOFF_MS, 2_000 * 2 ** Math.min(this.failures - 1, 8));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
    this.reconnectTimer.unref();
  }

  private startPolling() {
    if (this.pollTimer || this.stopped) return;
    const tick = async () => {
      await this.refreshAll();
      if (!this.stopped && this.pollTimer) {
        this.pollTimer = setTimeout(() => void tick(), POLL_MS);
        this.pollTimer.unref();
      }
    };
    this.pollTimer = setTimeout(() => void tick(), 0);
    this.pollTimer.unref();
  }

  private stopPolling() {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = null;
  }

  /* ─────────── Zustand ─────────── */

  private refreshSoon(dn: string) {
    const prev = this.debounce.get(dn);
    if (prev) clearTimeout(prev);
    const t = setTimeout(() => {
      this.debounce.delete(dn);
      void this.refresh(dn);
    }, DEBOUNCE_MS);
    t.unref();
    this.debounce.set(dn, t);
  }

  private async refresh(dn: string) {
    if (!this.relevant(dn)) return;
    try {
      this.apply(dn, await this.client().participants(dn));
    } catch (err) {
      if (err instanceof AppError && (err.status === 403 || err.status === 404)) this.apply(dn, []);
      else this.ctx.log.debug({ err, dn }, '3CX: Gespräche der Nebenstelle nicht abrufbar');
    }
  }

  private async refreshAll() {
    if (this.polling || this.stopped) return;
    // Niemand mit Nebenstelle und Benachrichtigung – die Anlage nicht umsonst abfragen
    if (!this.tracked.size && !this.notifyLines().length) return;
    this.polling = true;
    try {
      const entities = await this.client().entities();
      const seen = new Set<string>();
      for (const e of entities) {
        seen.add(e.dn);
        if (this.relevant(e.dn)) this.apply(e.dn, e.participants ?? []);
      }
      for (const dn of new Set([...this.tracked.values()].map((t) => t.dn))) if (!seen.has(dn)) this.apply(dn, []);
    } catch (err) {
      this.ctx.log.debug({ err }, '3CX: Abgleich der Gespräche fehlgeschlagen');
    } finally {
      this.polling = false;
    }
  }

  /** Nebenstelle gehört einem Benutzer mit Benachrichtigung – oder wird gerade verfolgt */
  private relevant(dn: string): boolean {
    return [...this.tracked.values(), ...[...this.vanished.values()].map((v) => v.t)].some((t) => t.dn === dn) || this.notifyLines().some((r) => r.extension === dn);
  }

  private apply(dn: string, list: CcParticipant[]) {
    const legId = (p: CcParticipant) => `${dn}|${p.callid ?? ''}|${p.id}`;
    const ids = new Set(list.map(legId));
    // Verschwundene zuerst: Ihr Nachfolge-Bein kann schon in dieser Liste stehen
    for (const [id, t] of this.tracked) {
      if (t.dn !== dn || ids.has(id)) continue;
      this.tracked.delete(id);
      if (t.notify) this.holdVanished(t);
    }
    for (const p of list) {
      const id = legId(p);
      const status = String(p.status ?? '');
      const ringing = /^ringing$/i.test(status);
      let t = this.tracked.get(id);
      if (!t) {
        const prev = ringing ? null : this.takeVanished(dn, p);
        if (prev) {
          // Übergabe: gleiches Gespräch, neues Bein – Meldung (Schlüssel, Name …) weiterführen
          prev.id = id;
          t = prev;
          this.tracked.set(id, t);
        } else {
          const fresh = this.track(id, dn, p, ringing);
          this.tracked.set(id, fresh);
          if (fresh.notify) void this.announce(fresh);
          continue;
        }
      }
      if (/^connected$/i.test(status) && !t.answered) {
        t.answered = true;
        if (t.notify) this.emit(t, 'answered');
      }
    }
  }

  /** Gemeldetes Bein ist weg – erst nach kurzer Wartezeit ohne Nachfolger als vorbei/verpasst melden */
  private holdVanished(t: Tracked) {
    const timer = setTimeout(() => {
      this.vanished.delete(t.id);
      this.emit(t, t.answered || t.group ? 'ended' : 'missed');
    }, HANDOVER_MS);
    timer.unref();
    this.vanished.set(t.id, { t, timer });
  }

  /** Zurückgehaltenes Bein desselben Anrufs an dieser Nebenstelle (gleiche CallId, sonst gleiche Gegenstelle) */
  private takeVanished(dn: string, p: CcParticipant): Tracked | null {
    const callId = idOf(p.callid);
    const party = digits(clean(p.party_caller_id) ?? clean(p.party_dn));
    const same = (t: Tracked) => (callId && t.callId ? callId === t.callId : !!party && !!t.party && party.slice(-8) === t.party.slice(-8));
    for (const [id, v] of this.vanished) {
      if (v.t.dn !== dn || !same(v.t)) continue;
      clearTimeout(v.timer);
      this.vanished.delete(id);
      return v.t;
    }
    return null;
  }

  /** Neuen Teilnehmer aufnehmen; klingelt er bei mir, wird er gemeldet (notify) */
  private track(id: string, dn: string, p: CcParticipant, ringing: boolean): Tracked {
    const via = /queue|ring|hunt/i.test(p.originated_by_type ?? '') ? clean(p.originated_by_dn) : null;
    const number = clean(p.party_caller_id) ?? clean(p.party_dn);
    const t: Tracked = { id, dn, notify: false, answered: !ringing, group: !!via, userIds: [], calls: new Map(), lookupNumber: null, callId: idOf(p.callid), party: digits(number) };
    if (!ringing) return t;
    const out = this.outgoing.get(dn);
    if (out && out.until > Date.now()) {
      const d = digits(number);
      // Gegenstelle = gerade aus Tellr gewählte Nummer (oder unbekannt) → eigener Anruf
      if (!d || !out.dest || d.endsWith(out.dest.slice(-8)) || out.dest.endsWith(d.slice(-8))) return t;
    }
    t.userIds = this.notifyLines()
      .filter((r) => r.extension === dn)
      .map((r) => r.user_id)
      // Gastkonten erfahren nie etwas über Telefonate (auch bei versehentlicher Zuordnung)
      .filter((userId) => !isGuestAccount(userId));
    const inst = pbx.row(this.instanceId);
    if (!t.userIds.length || !inst) return t;
    t.notify = true;
    const internal = /extension/i.test(p.party_dn_type ?? '') || (!!number && digits(number).length > 0 && digits(number).length <= 5);
    const base: ThreeCxIncomingCall = {
      key: `${this.instanceId}-${dn}-${p.callid ?? ''}-${p.id}`,
      instanceId: this.instanceId,
      instanceName: inst.name,
      state: 'ringing',
      number,
      name: clean(p.party_caller_name),
      company: null,
      internal,
      via,
      at: new Date().toISOString(),
    };
    for (const userId of t.userIds) t.calls.set(userId, { ...base });
    t.lookupNumber = internal ? null : number;
    return t;
  }

  /**
   * Erste Meldung: Anrufer in den Kontakten suchen (kurz), dann melden. Dauert die Suche länger,
   * geht die Meldung ohne Treffer raus und die Treffer kommen nach, solange der Anruf noch läuft.
   */
  private async announce(t: Tracked) {
    let client: ThreeCxClient;
    let key: string;
    try {
      client = this.client();
      key = this.cacheKey();
    } catch {
      return; // Anlage inzwischen gelöscht
    }
    const number = t.lookupNumber;
    await Promise.all(
      t.userIds.map(async (userId) => {
        const call = t.calls.get(userId)!;
        if (!number) {
          if (call.state === 'ringing' && this.tracked.get(t.id) === t) this.send(userId, call);
          return;
        }
        const lookup = within<ThreeCxCallerMatch[]>(lookupCaller(this.ctx, userId, number, client, key), LOOKUP_MAX_MS, []);
        const quick = await within<ThreeCxCallerMatch[] | null>(lookup, LOOKUP_WAIT_MS, null);
        if (quick) applyMatches(call, quick);
        // Bein noch da (nach einer Übergabe unter neuer ID) und Anruf noch nicht vorbei
        const live = () => this.tracked.get(t.id) === t && (call.state === 'ringing' || call.state === 'answered');
        if (live()) {
          // Klingelt noch: erste Meldung (mit Push); inzwischen angenommen: emit() hat schon gemeldet, Treffer nachreichen
          if (call.state === 'ringing') this.send(userId, call);
          else if (quick) this.send(userId, call, false);
        }
        if (quick) return;
        applyMatches(call, await lookup);
        // Nachmelden ohne erneuten Push
        if (live()) this.send(userId, call, false);
      }),
    );
  }

  private emit(t: Tracked, state: ThreeCxIncomingCall['state']) {
    for (const userId of t.userIds) {
      const call = t.calls.get(userId);
      if (!call) continue;
      call.state = state;
      this.send(userId, call);
    }
  }

  private send(userId: string, call: ThreeCxIncomingCall, push = true) {
    if (isGuestAccount(userId)) return;
    this.ctx.bus.publish(userId, { type: 'threecx.call', call: { ...call } });
    if (!push || (call.state !== 'ringing' && call.state !== 'missed')) return;
    if (!this.ctx.registry.modules.some((m) => m.id === 'notifications') || !pushStore.hasSubscriptions(userId)) return;
    const who = call.name ?? call.number ?? 'Unbekannt';
    const details = [call.name ? call.number : null, call.company, call.via ? `über ${call.via}` : null].filter(Boolean).join(' · ');
    void pushStore
      .send(userId, {
        title: call.state === 'missed' ? `Verpasster Anruf von ${who}` : `📞 ${who} ruft an`,
        body: details || (call.state === 'missed' ? 'Zum Zurückrufen öffnen' : 'Eingehender Anruf'),
        url: '/phone',
        // Gleicher Tag: "Verpasst" ersetzt auf dem Gerät die Klingel-Benachrichtigung
        tag: `threecx-${call.key}`,
      })
      .catch((err) => this.ctx.log.debug({ err }, '3CX: Web Push für Anruf fehlgeschlagen'));
  }
}
