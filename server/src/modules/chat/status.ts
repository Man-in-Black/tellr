/**
 * Statusnachrichten im Tellr-Chat: manuell gesetzter Status (Emoji, Text, Ablauf) und automatischer
 * Status, der ihn vorübergehend überdeckt, ohne ihn zu ersetzen:
 *  - „Im Termin bis HH:MM“ aus dem eigenen Kalender (Einstellung autoStatusCalendar)
 *  - „Im Gespräch“ aus der Telefonanlage (Einstellung autoStatusPhone; Ereignisse threecx.call des
 *    Moduls threecx werden über den internen Bus mitgelesen – ohne Abhängigkeit vom Modul)
 * Termininhalte (Betreff, Ort …) verlassen den Server nie, nur das Ende des laufenden Termins.
 */
import type { CalendarEvent, CalendarInfo, ChatSettings, ChatStatusInput, ChatUserStatus, ServerEvent } from '@tellr/shared';
import { CHAT_STATUS_MAX_TEXT } from '@tellr/shared';
import { getDb } from '../../core/db.js';
import { BadRequestError } from '../../core/errors.js';
import { fetchOwner } from '../../core/safe-fetch.js';
import type { AccountRecord, ModuleContext } from '../../core/module.js';
import { users } from '../../core/users.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const statusMigrations = [
  {
    id: 'chat-009-status',
    sql: `
      CREATE TABLE chat_status (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        emoji TEXT,
        text TEXT NOT NULL DEFAULT '',
        expires_at TEXT,
        updated_at TEXT NOT NULL DEFAULT (${ISO_NOW})
      );
    `,
  },
];

interface StatusRow {
  user_id: string;
  emoji: string | null;
  text: string;
  expires_at: string | null;
}

const db = () => getDb();

/** Automatischer Status je Benutzer (nur im Speicher) */
interface AutoState {
  calendar?: { until: string };
  /** Laufende Gespräche (Schlüssel aus 3CX) mit Zeitpunkt der Meldung */
  phone?: Map<string, number>;
}
const autoStates = new Map<string, AutoState>();

/** Gespräche ohne Ende-Meldung (Verbindungsabbruch zur Anlage) gelten nach dieser Zeit als beendet */
const PHONE_MAX_MS = 4 * 3600_000;

function rowToStatus(r: StatusRow): ChatUserStatus {
  return { emoji: r.emoji, text: r.text, expiresAt: r.expires_at };
}

const active = (r: StatusRow) => !r.expires_at || new Date(r.expires_at).getTime() > Date.now();

function autoStatus(userId: string): ChatUserStatus | null {
  const a = autoStates.get(userId);
  if (!a) return null;
  if (a.phone?.size) {
    for (const [key, at] of a.phone) if (Date.now() - at > PHONE_MAX_MS) a.phone.delete(key);
    if (a.phone.size) return { emoji: '📞', text: 'Im Gespräch', expiresAt: null, auto: 'phone' };
  }
  if (a.calendar && new Date(a.calendar.until).getTime() > Date.now()) {
    return { emoji: '📅', text: 'Im Termin', expiresAt: a.calendar.until, auto: 'calendar', until: a.calendar.until };
  }
  return null;
}

export const chatStatus = {
  /** Manuell gesetzter Status (abgelaufene gelten als keiner) */
  manual(userId: string): ChatUserStatus | null {
    const r = db().prepare('SELECT * FROM chat_status WHERE user_id = ?').get(userId) as StatusRow | undefined;
    return r && active(r) ? rowToStatus(r) : null;
  },

  /** Angezeigter Status: automatischer vor manuellem */
  effective(userId: string): ChatUserStatus | null {
    return autoStatus(userId) ?? this.manual(userId);
  },

  /** Angezeigte Status aller Benutzer mit Status */
  effectiveMap(): Map<string, ChatUserStatus> {
    const out = new Map<string, ChatUserStatus>();
    for (const r of db().prepare('SELECT * FROM chat_status').all() as StatusRow[]) if (active(r)) out.set(r.user_id, rowToStatus(r));
    for (const id of autoStates.keys()) {
      const a = autoStatus(id);
      if (a) out.set(id, a);
    }
    return out;
  },

  set(userId: string, input: ChatStatusInput): ChatUserStatus {
    const text = input.text.replace(/\s+/g, ' ').trim();
    const emoji = input.emoji?.trim() || null;
    if (!text && !emoji) throw new BadRequestError('Bitte einen Text oder ein Emoji angeben');
    if (text.length > CHAT_STATUS_MAX_TEXT) throw new BadRequestError(`Status zu lang (max. ${CHAT_STATUS_MAX_TEXT} Zeichen)`);
    let expiresAt: string | null = null;
    if (input.expiresAt) {
      const t = Date.parse(input.expiresAt);
      if (!Number.isFinite(t) || t <= Date.now()) throw new BadRequestError('Der Ablauf muss in der Zukunft liegen');
      if (t > Date.now() + 366 * 86_400_000) throw new BadRequestError('Der Ablauf liegt zu weit in der Zukunft');
      expiresAt = new Date(t).toISOString();
    }
    db()
      .prepare(
        `INSERT INTO chat_status (user_id, emoji, text, expires_at, updated_at) VALUES (?, ?, ?, ?, ${ISO_NOW})
         ON CONFLICT(user_id) DO UPDATE SET emoji = excluded.emoji, text = excluded.text, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
      )
      .run(userId, emoji, text, expiresAt);
    return { emoji, text, expiresAt };
  },

  clear(userId: string) {
    db().prepare('DELETE FROM chat_status WHERE user_id = ?').run(userId);
  },

  /** Abgelaufene Einträge entfernen */
  cleanup(): number {
    return db().prepare('DELETE FROM chat_status WHERE expires_at IS NOT NULL AND expires_at < ?').run(new Date().toISOString()).changes;
  },
};

/* ───────────────────────────── Automatischer Status ───────────────────────────── */

const TICK_MS = 60_000;
/** Termine je Benutzer zwischenspeichern (Abruf höchstens so oft) */
const EVENT_CACHE_MS = 10 * 60_000;
const FAIL_BACKOFF_MS = 5 * 60_000;
const ACCOUNT_TIMEOUT_MS = 20_000;
/** So viele Benutzer werden gleichzeitig abgefragt */
const CONCURRENCY = 3;

const eventCache = new Map<string, { retryAt: number; events: CalendarEvent[] }>();
const loading = new Set<string>();
let timer: NodeJS.Timeout | null = null;
let running = false;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      t = setTimeout(() => reject(new Error(`Zeitüberschreitung nach ${ms / 1000} s`)), ms);
      t.unref?.();
    }),
  ]).finally(() => clearTimeout(t));
}

const normAddr = (a: string | undefined | null) => (a ?? '').trim().toLowerCase();

/**
 * Eigener Kalender? Standardkalender bzw. Kalender, deren Besitzer eine eigene Adresse ist. Andere beschreibbare
 * Kalender (freigegebene Kalender von Kollegen, freigegebene Postfächer …) zählen nur mit eigenen Terminen.
 */
function ownCalendar(c: CalendarInfo, own: Set<string>): boolean {
  if (c.isDefault) return true;
  return !!c.owner && own.has(normAddr(c.owner));
}

/** Termin, den der Benutzer organisiert oder an dem er teilnimmt (nicht abgesagt) */
function involvesMe(ev: CalendarEvent, own: Set<string>): boolean {
  if (ev.owner && !own.has(normAddr(ev.owner))) return false;
  if (ev.isOrganizer || own.has(normAddr(ev.organizer?.address))) return true;
  return (ev.attendees ?? []).some((a) => own.has(normAddr(a.address)) && a.status !== 'declined');
}

async function loadEvents(ctx: ModuleContext, userId: string): Promise<CalendarEvent[]> {
  const cached = eventCache.get(userId);
  if (cached && Date.now() < cached.retryAt) return cached.events;
  if (loading.has(userId)) return cached?.events ?? [];
  loading.add(userId);
  const start = new Date(Date.now() - 12 * 3600_000).toISOString();
  const end = new Date(Date.now() + 12 * 3600_000).toISOString();
  let failed = false;
  const events: CalendarEvent[] = [];
  const accounts = ctx.accounts.withCapability(userId, 'calendar') as AccountRecord[];
  // Eigene Adressen: Tellr-Anmeldung und Adressen der Konten
  const own = new Set([normAddr(users.get(userId)?.email), ...accounts.map((a) => normAddr(a.email))].filter((a) => a.includes('@')));
  try {
    for (const acc of accounts) {
      try {
        // Abrufe zählen auf den Besitzer des Kontos (Grenze je Benutzer im SSRF-Schutz)
        const list = await withTimeout(
          fetchOwner.run(acc.userId, async () => {
            const cal = ctx.accounts.providersFor(acc).calendar;
            if (!cal) return [];
            const out: CalendarEvent[] = [];
            for (const c of await cal.listCalendars()) {
              // Nur beschreibbare Kalender (abonnierte Feiertage zählen nicht); aus fremden beschreibbaren Kalendern
              // nur Termine, die der Benutzer organisiert oder an denen er teilnimmt
              if (c.readOnly) continue;
              const list = await cal.listEvents(c.id, { start, end });
              out.push(...(ownCalendar(c, own) ? list.filter((e) => !e.owner || own.has(normAddr(e.owner))) : list.filter((e) => involvesMe(e, own))));
            }
            return out;
          }),
          ACCOUNT_TIMEOUT_MS,
        );
        events.push(...list);
      } catch (err) {
        failed = true;
        ctx.log.debug({ err, accountId: acc.id }, 'Chat-Status: Kalender nicht lesbar');
      }
    }
  } finally {
    loading.delete(userId);
  }
  // Bei Fehlern bisherige Termine behalten (sonst verschwände der Status bei jeder Störung)
  const keep = failed && cached && !events.length ? cached.events : events;
  eventCache.set(userId, { retryAt: Date.now() + (failed ? FAIL_BACKOFF_MS : EVENT_CACHE_MS), events: keep });
  return keep;
}

/** Laufender Termin, der als „beschäftigt“ zählt → Ende (ISO), sonst null */
function currentEventEnd(events: CalendarEvent[], now = Date.now()): string | null {
  let until: number | null = null;
  for (const ev of events) {
    if (ev.allDay || ev.status === 'cancelled' || ev.myResponse === 'declined' || ev.showAs === 'free' || ev.showAs === 'workingElsewhere') continue;
    const s = new Date(ev.start).getTime();
    const e = new Date(ev.end).getTime();
    if (!Number.isFinite(s) || !Number.isFinite(e) || s > now || e <= now) continue;
    // Überlappende/anschließende Termine: das späteste Ende der gerade laufenden
    until = Math.max(until ?? 0, e);
  }
  return until ? new Date(until).toISOString() : null;
}

function sameStatus(a: ChatUserStatus | null, b: ChatUserStatus | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Automatischen Status starten. `settings` liefert die Chat-Einstellungen eines Benutzers,
 * `onChange` meldet einen geänderten angezeigten Status (an Beobachter verteilen).
 */
export function startAutoStatus(ctx: ModuleContext, settings: (userId: string) => ChatSettings, onChange: (userId: string, status: ChatUserStatus | null) => void) {
  const update = (userId: string, fn: (a: AutoState) => void) => {
    const before = chatStatus.effective(userId);
    const a = autoStates.get(userId) ?? {};
    fn(a);
    if (!a.calendar && !a.phone?.size) autoStates.delete(userId);
    else autoStates.set(userId, a);
    const after = chatStatus.effective(userId);
    if (!sameStatus(before, after)) onChange(userId, after);
  };

  // Telefonanlage (3CX): angenommene Gespräche bis zur Ende-Meldung
  ctx.bus.internal.on('user.event', (userId: string, event: ServerEvent) => {
    if (event.type !== 'threecx.call') return;
    const { key, state } = event.call;
    if (state === 'answered') {
      if (!settings(userId).autoStatusPhone) return;
      update(userId, (a) => (a.phone ??= new Map()).set(key, Date.now()));
    } else if (state === 'ended' || state === 'missed') {
      if (!autoStates.get(userId)?.phone?.has(key)) return;
      update(userId, (a) => a.phone?.delete(key));
    }
  });

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const ids = (db().prepare('SELECT id FROM users WHERE disabled = 0 AND is_guest = 0').all() as { id: string }[]).map((r) => r.id);
      const queue: string[] = [];
      for (const id of ids) {
        const s = settings(id);
        // Einstellung abgeschaltet: automatischen Status sofort aufheben
        if (!s.autoStatusPhone && autoStates.get(id)?.phone?.size) update(id, (a) => delete a.phone);
        if (!s.autoStatusCalendar) {
          eventCache.delete(id);
          if (autoStates.get(id)?.calendar) update(id, (a) => delete a.calendar);
          continue;
        }
        if (!ctx.accounts.withCapability(id, 'calendar').length) continue;
        queue.push(id);
      }
      // Benutzer ohne Einstellung mehr (gelöscht/gesperrt): Status entfernen
      for (const id of [...autoStates.keys()]) if (!ids.includes(id)) autoStates.delete(id);
      const worker = async () => {
        for (let id = queue.shift(); id; id = queue.shift()) {
          const userId = id;
          try {
            const until = currentEventEnd(await loadEvents(ctx, userId));
            const prev = autoStates.get(userId)?.calendar?.until ?? null;
            if (until !== prev) update(userId, (a) => (until ? (a.calendar = { until }) : delete a.calendar));
          } catch (err) {
            ctx.log.debug({ err }, 'Chat-Status: automatischer Status fehlgeschlagen');
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      // Abgelaufene Gespräche/Termine ohne neue Meldung
      for (const [id, a] of [...autoStates]) {
        if (a.calendar && new Date(a.calendar.until).getTime() <= Date.now()) update(id, (x) => delete x.calendar);
        else if (a.phone?.size) {
          const stale = [...a.phone].filter(([, at]) => Date.now() - at > PHONE_MAX_MS);
          if (stale.length) update(id, (x) => stale.forEach(([k]) => x.phone?.delete(k)));
        }
      }
    } finally {
      running = false;
    }
  };

  setTimeout(() => void tick().catch((err) => ctx.log.warn({ err }, 'Chat-Status fehlgeschlagen')), 15_000).unref();
  timer = setInterval(() => void tick().catch((err) => ctx.log.warn({ err }, 'Chat-Status fehlgeschlagen')), TICK_MS);
  timer.unref();
}

export function stopAutoStatus() {
  if (timer) clearInterval(timer);
  timer = null;
}
