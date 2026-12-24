/**
 * Öffentliche Terminbuchung (ähnlich Calendly): Benutzer legen Buchungsseiten an (Dauer, Ort, wöchentliche
 * Verfügbarkeit, Puffer, Vorlauf, Kalender für Belegung und Eintrag, Fragen). Besucher buchen ohne Anmeldung
 * unter /book/<name>-<zufall>; der Server rechnet freie Zeiten in der Zone der Seite aus (Verfügbarkeit minus
 * Belegung), prüft den gewählten Termin beim Buchen erneut, trägt ihn im Kalender des Inhabers ein (Microsoft/Google
 * laden den Besucher selbst ein, sonst Bestätigungsmail mit .ics über das Mailkonto des Inhabers), fügt den
 * Meeting-Link ein und benachrichtigt den Inhaber (Echtzeit + Push). Der Besucher kann über einen geheimen Link stornieren.
 *
 * Öffentliche Routen: /api/booking/public/… – streng je Client-Netz begrenzt, unbekannte/inaktive Seiten = 404,
 * keine Details fremder Termine (nur freie Startzeiten). Admin-Richtlinie „Buchungsseiten erlauben“ (Admin → Richtlinien).
 * Abschalten: Admin-Bereich → Module oder TELLR_DISABLED_MODULES=booking
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import {
  BOOKING_SLUG_RE,
  BOOKING_TOKEN_RE,
  type Booking,
  type BookingPage,
  type BookingPageInput,
  type BookingPagesResult,
  type EventInput,
  type MailIdentity,
  type PublicBookingCancelInfo,
  type PublicBookingPage,
  type PublicBookingResult,
  type PublicBookingSlots,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type AccountRecord, type ModuleContext } from '../../core/module.js';
import { policies } from '../../core/policies.js';
import { users } from '../../core/users.js';
import { parse } from '../../routes/util.js';
import { normalizeTzid } from '../dav/time.js';
import { meetConfig } from '../meet/config.js';
import { joinUrl, meetings } from '../meet/meetings.js';
import { pushStore } from '../notifications/push.js';
import { buildIcs, buildMail, formatRange } from './ics.js';
import { busyFromEvents, computeSlots, type Interval } from './slots.js';
import { bookingStore, cancelUrl, hashToken, migrations, newCancelToken, pageStore, pageUrl, publicBooking, type BookingRecord, type PageRecord } from './store.js';

const MIN = 60_000;
const DAY = 86_400_000;
/** Höchstzahl Buchungsseiten je Benutzer */
const MAX_PAGES = 50;
/** Höchstens so viele Tage je Abfrage freier Zeiten */
const MAX_SLOT_RANGE_DAYS = 42;
/** Höchstzahl neuer Buchungen je Seite und Stunde (über alle Adressen – Schutz vor Massenbuchungen) */
const MAX_BOOKINGS_PER_PAGE_HOUR = 20;
/** Höchstzahl Buchungen je Besucher-Adresse und Tag (über alle Seiten – Schutz vor Missbrauch als Mail-Relay) */
const MAX_BOOKINGS_PER_EMAIL_DAY = 3;
/**
 * Höchstzahl Kalenderabrufe beim Anbieter (Zwischenspeicher-Fehltreffer, je 7-Tage-Abschnitt) je Seite und Minute für
 * öffentliche Abfragen, über alle Adressen – gecachte Abfragen zählen nicht
 */
const MAX_PROVIDER_LOADS_PER_PAGE_MINUTE = 60;
/** Tellr-Meetings aus Buchungen verfallen so lange nach Terminende */
const MEETING_GRACE_MS = 24 * 3_600_000;
/** Buchungen so viele Tage nach dem Termin löschen (Daten der Besucher) */
const RETENTION_DAYS = 365;
/** Kontotypen, deren Kalender Teilnehmende selbst einladen (Graph bzw. Google mit sendUpdates) */
const INVITING_TYPES = new Set(['microsoft', 'google']);

let ctxRef: ModuleContext | null = null;
const ctx = () => {
  if (!ctxRef) throw new AppError(503, 'booking_unavailable', 'Terminbuchung nicht verfügbar');
  return ctxRef;
};

const moduleActive = (id: string) => !!ctxRef?.registry.modules.some((m) => m.id === id);
/** Tellr-Anrufe (Meet-Modul samt Chat) eingerichtet? */
const meetAvailable = () => moduleActive('meet') && moduleActive('chat') && meetConfig.ready();

/* ═════════════════════════════ Eingaben ═════════════════════════════ */

/** Steuerzeichen entfernen, spitze Klammern ersetzen (Kalenderanbieter deuten Beschreibungen teils als HTML) */
const cleanText = (s: string, multiline: boolean) => {
  let v = s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁦-⁩]/g, '').replace(/</g, '‹').replace(/>/g, '›');
  v = multiline ? v.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n') : v.replace(/[\r\n\t]+/g, ' ');
  return v.trim();
};

/**
 * Name des Besuchers in Texten, die an die Besucher-Adresse gehen (Einladung, Bestätigung, .ics): kurz und ohne
 * Links/Adressen – sonst ließe sich die Buchung als Relay für Spam/Phishing mit Absender des Inhabers nutzen.
 * Nur Buchstaben, Leerzeichen, Apostroph, Bindestrich und Punkt am Wortende (Abkürzungen wie „Dr.“).
 */
function outgoingName(name: string): string {
  const v = name
    .normalize('NFKC')
    .replace(/[^\p{L}\p{M}\s'’.-]/gu, ' ')
    .replace(/\.(?=\S)/g, ' ')
    .replace(/-{2,}/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .trim();
  return v || 'Gast';
}

/** Einfacher Zähler je Schlüssel in einem gleitenden Zeitfenster (im Speicher, über alle Adressen) */
class WindowCounter {
  private hits = new Map<string, number[]>();
  constructor(
    private readonly windowMs: number,
    private readonly maxKeys = 5_000,
  ) {}
  count(key: string): number {
    const now = Date.now();
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length) this.hits.set(key, list);
    else this.hits.delete(key);
    return list.length;
  }
  add(key: string) {
    if (!this.hits.has(key) && this.hits.size >= this.maxKeys) {
      const oldest = this.hits.keys().next().value;
      if (oldest !== undefined) this.hits.delete(oldest);
    }
    const list = this.hits.get(key) ?? [];
    list.push(Date.now());
    this.hits.set(key, list.slice(-1000));
  }
}
const providerLoads = new WindowCounter(60_000);

const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/, 'Uhrzeit HH:MM');
const calRef = z.object({ accountId: z.string().min(1).max(200), calendarId: z.string().min(1).max(2000) });
const phoneRe = /^\+?[0-9 ()/.-]{3,40}$/;

const pageInput = z
  .object({
    title: z.string().trim().min(1).max(120),
    description: z.string().max(2000).default(''),
    slugName: z.string().max(80).default(''),
    active: z.boolean().default(true),
    durations: z.array(z.number().int().min(5).max(480)).min(1).max(6),
    location: z.object({
      kind: z.enum(['tellr', 'online', 'phone', 'inperson']),
      address: z.string().trim().max(300).optional(),
      phone: z.string().trim().max(40).optional(),
    }),
    timeZone: z.string().max(100),
    windows: z.array(z.object({ day: z.number().int().min(0).max(6), start: hhmm, end: hhmm })).max(50),
    bufferBefore: z.number().int().min(0).max(240).default(0),
    bufferAfter: z.number().int().min(0).max(240).default(0),
    minNotice: z.number().int().min(0).max(43_200).default(240),
    maxDaysAhead: z.number().int().min(1).max(365).default(60),
    maxPerDay: z.number().int().min(0).max(100).default(0),
    slotInterval: z.number().int().min(0).max(480).default(0),
    checkCalendars: z.array(calRef).max(20).default([]),
    targetCalendar: calRef.nullable().default(null),
    notesField: z.boolean().default(true),
    questions: z
      .array(z.object({ id: z.string().regex(/^[\w-]{1,40}$/), label: z.string().trim().min(1).max(200), required: z.boolean(), multiline: z.boolean() }))
      .max(10)
      .default([]),
  })
  .superRefine((p, c) => {
    for (const w of p.windows) if (w.end <= w.start) c.addIssue({ code: 'custom', path: ['windows'], message: 'Ende muss nach dem Beginn liegen' });
    if (p.slotInterval > 0 && p.slotInterval < 5) c.addIssue({ code: 'custom', path: ['slotInterval'], message: 'mindestens 5 Minuten' });
    if (new Set(p.questions.map((q) => q.id)).size !== p.questions.length) c.addIssue({ code: 'custom', path: ['questions'], message: 'doppelte ID' });
    if (p.location.kind === 'inperson' && !p.location.address) c.addIssue({ code: 'custom', path: ['location', 'address'], message: 'Adresse fehlt' });
    if (p.location.kind === 'phone' && p.location.phone && !phoneRe.test(p.location.phone)) {
      c.addIssue({ code: 'custom', path: ['location', 'phone'], message: 'ungültige Telefonnummer' });
    }
  });

/** Prüft Kalender und Zone gegen das Konto des Benutzers und bereinigt die Texte */
function checkedPageInput(userId: string, body: unknown): BookingPageInput {
  const p = parse(pageInput, body);
  const tz = normalizeTzid(p.timeZone);
  if (!tz) throw new BadRequestError('Unbekannte Zeitzone');
  const calAccount = (ref: { accountId: string }) => {
    const acc = ctx().accounts.findById(ref.accountId);
    if (!acc || acc.userId !== userId) throw new NotFoundError('Konto');
    if (!ctx().accounts.capabilities(acc).includes('calendar')) throw new BadRequestError(`Das Konto ${acc.name} hat keinen Kalender`);
    return acc;
  };
  p.checkCalendars.forEach(calAccount);
  const target = p.targetCalendar ? calAccount(p.targetCalendar) : null;
  if (p.active) {
    if (!target) throw new BadRequestError('Bitte einen Kalender für die gebuchten Termine wählen');
    if (!p.windows.length) throw new BadRequestError('Bitte mindestens ein Verfügbarkeitsfenster angeben');
  }
  if (p.location.kind === 'online' && target && !INVITING_TYPES.has(target.type) && !ctx().accounts.withCapability(userId, 'meetings').length) {
    throw new BadRequestError('Online-Besprechungen (Teams/Google Meet) brauchen einen Microsoft- bzw. Google-Kalender als Zielkalender');
  }
  if (p.location.kind === 'tellr' && !meetAvailable()) throw new BadRequestError('Tellr-Anrufe sind auf diesem Server nicht eingerichtet');
  return {
    ...p,
    title: cleanText(p.title, false),
    description: cleanText(p.description, true),
    timeZone: tz,
    durations: [...new Set(p.durations)].sort((a, b) => a - b),
    windows: [...p.windows].sort((a, b) => a.day - b.day || a.start.localeCompare(b.start)),
    location: {
      kind: p.location.kind,
      ...(p.location.kind === 'inperson' ? { address: cleanText(p.location.address ?? '', false) } : {}),
      ...(p.location.kind === 'phone' && p.location.phone ? { phone: p.location.phone } : {}),
    },
    questions: p.questions.map((q) => ({ ...q, label: cleanText(q.label, false) })),
  };
}

const toPageDto = (p: PageRecord): BookingPage => {
  const { userId: _u, ...rest } = p;
  return { ...rest, url: pageUrl(p.slug), upcoming: bookingStore.upcomingCount(p.id) };
};

/* ═════════════════════════════ Öffentliche Seite ═════════════════════════════ */

/** Inhaber: vorhanden, nicht gesperrt, kein Gast */
function ownerOf(userId: string): { name: string } | null {
  const r = users.row(userId) as { name: string; disabled: number; is_guest: number } | undefined;
  if (!r || r.disabled || r.is_guest) return null;
  return { name: r.name };
}

const notFound = () => new AppError(404, 'not_found', 'Buchungsseite nicht gefunden');

/** Aktive Seite zur Adresse – unbekannt, inaktiv, abgeschaltet oder gesperrter Inhaber sehen gleich aus (404) */
function publicPage(slug: string): { page: PageRecord; owner: { name: string } } {
  if (!BOOKING_SLUG_RE.test(slug) || !policies.get().bookingPagesAllowed) throw notFound();
  const page = pageStore.bySlug(slug);
  if (!page || !page.active || !page.targetCalendar || !page.windows.length) throw notFound();
  const owner = ownerOf(page.userId);
  if (!owner) throw notFound();
  return { page, owner };
}

/** Zwischenspeicher der Kalenderbelegung je Seite und 7-Tage-Abschnitt (öffentliche Abfragen kosten sonst je Aufruf API-Anfragen beim Anbieter) */
const BUCKET = 7 * DAY;
const CACHE_TTL = 60_000;
const busyCache = new Map<string, { at: number; busy: Interval[] }>();

function cachePut(key: string, busy: Interval[]) {
  if (busyCache.size >= 500) {
    const oldest = busyCache.keys().next().value;
    if (oldest !== undefined) busyCache.delete(oldest);
  }
  busyCache.set(key, { at: Date.now(), busy });
}

/** Kalender eines Abschnitts laden (alle Prüf-Kalender und der Zielkalender) */
async function loadCalendarBusy(page: PageRecord, range: { start: string; end: string }): Promise<Interval[]> {
  const refs = [...page.checkCalendars, ...(page.targetCalendar ? [page.targetCalendar] : [])];
  const seen = new Set<string>();
  const tasks: Promise<Interval[]>[] = [];
  for (const ref of refs) {
    const key = `${ref.accountId}|${ref.calendarId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const acc = ctx().accounts.findById(ref.accountId);
    // Konto inzwischen gelöscht/deaktiviert: Kalender fällt weg (der Zielkalender wird beim Buchen geprüft)
    if (!acc || acc.userId !== page.userId || !acc.enabled) continue;
    const cal = ctx().accounts.providersFor(acc).calendar;
    if (!cal) continue;
    tasks.push(cal.listEvents(ref.calendarId, range).then((evs) => busyFromEvents(evs, page.timeZone)));
  }
  try {
    return (await Promise.all(tasks)).flat();
  } catch (err) {
    ctx().log.warn({ err, page: page.id }, 'Terminbuchung: Kalender nicht abrufbar');
    // Fail closed: ohne bekannte Belegung keine Termine anbieten (sonst Doppelbuchungen)
    throw new AppError(503, 'busy_unavailable', 'Die freien Termine können gerade nicht ermittelt werden – bitte später erneut versuchen');
  }
}

/**
 * Belegte Zeiten im Bereich: Kalender + alle bestätigten Buchungen des Inhabers.
 * mode: 'cache' = Zwischenspeicher, bei Fehltreffer Abruf (öffentliche Abfragen; je Seite begrenzt),
 * 'fresh' = immer neu abrufen (Prüfung unter dem Lock), 'cacheOnly' = nur Zwischenspeicher, bei Fehltreffer null.
 */
async function busyFor(page: PageRecord, range: Interval, mode: 'cache' | 'fresh' | 'cacheOnly'): Promise<Interval[] | null> {
  const pad = (page.bufferBefore + page.bufferAfter) * MIN + DAY;
  const from = Math.floor((range.start - pad) / BUCKET) * BUCKET;
  const to = range.end + pad;
  const out: Interval[] = [];
  const buckets: number[] = [];
  for (let b = from; b < to; b += BUCKET) buckets.push(b);
  const keyOf = (b: number) => `${page.id}|${page.updatedAt}|${b}`;
  const cachedHit = (b: number) => {
    const hit = busyCache.get(keyOf(b));
    return hit && Date.now() - hit.at < CACHE_TTL ? hit : undefined;
  };
  if (mode === 'cacheOnly' && buckets.some((b) => !cachedHit(b))) return null;
  if (mode === 'cache') {
    const misses = buckets.filter((b) => !cachedHit(b)).length;
    if (misses && providerLoads.count(page.id) + misses > MAX_PROVIDER_LOADS_PER_PAGE_MINUTE) {
      throw new AppError(429, 'too_many_requests', 'Gerade fragen sehr viele die freien Termine ab – bitte gleich erneut versuchen');
    }
  }
  await Promise.all(
    buckets.map(async (b) => {
      const key = keyOf(b);
      const hit = cachedHit(b);
      if (mode !== 'fresh' && hit) {
        out.push(...hit.busy);
        return;
      }
      providerLoads.add(page.id);
      const busy = await loadCalendarBusy(page, { start: new Date(b).toISOString(), end: new Date(b + BUCKET).toISOString() });
      cachePut(key, busy);
      out.push(...busy);
    }),
  );
  for (const r of bookingStore.confirmedInRange(page.userId, new Date(from).toISOString(), new Date(to).toISOString())) {
    out.push({ start: Date.parse(r.start), end: Date.parse(r.end) });
  }
  return out;
}

async function slotsFor(page: PageRecord, duration: number, range: Interval, mode: 'cache' | 'fresh'): Promise<number[]>;
async function slotsFor(page: PageRecord, duration: number, range: Interval, mode: 'cacheOnly'): Promise<number[] | null>;
async function slotsFor(page: PageRecord, duration: number, range: Interval, mode: 'cache' | 'fresh' | 'cacheOnly'): Promise<number[] | null> {
  const busy = await busyFor(page, range, mode);
  if (!busy) return null;
  const pageBookings =
    page.maxPerDay > 0
      ? bookingStore
          .confirmedInRange(page.userId, new Date(range.start - 2 * DAY).toISOString(), new Date(range.end + 2 * DAY).toISOString())
          .filter((b) => b.pageId === page.id)
          .map((b) => Date.parse(b.start))
      : [];
  return computeSlots({ page, duration, range, busy, pageBookings, now: Date.now() });
}

/** Buchungen je Inhaber nacheinander prüfen und eintragen (zwei gleichzeitige Anfragen für denselben Termin) */
const locks = new Map<string, Promise<unknown>>();
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  const run = prev.catch(() => undefined).then(fn);
  const tail = run.catch(() => undefined);
  locks.set(key, tail);
  try {
    return await run;
  } finally {
    if (locks.get(key) === tail) locks.delete(key);
  }
}

const bookInput = z.object({
  duration: z.number().int().min(5).max(480),
  start: z.string().max(40),
  name: z.string().max(200),
  email: z.string().trim().max(254).email(),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().max(4000).optional(),
  answers: z.record(z.string().max(40), z.string().max(2000)).optional(),
  timeZone: z.string().max(100).optional(),
  website: z.string().max(500).optional(),
});

/* ═════════════════════════════ Benachrichtigung & Mails ═════════════════════════════ */

function notifyOwner(b: BookingRecord, kind: 'new' | 'cancelled', tz: string) {
  const c = ctx();
  const when = formatRange(b.start, b.end, tz);
  const summary = `${b.name} · ${when}`;
  c.bus.publish(b.userId, { type: 'booking.changed', bookingId: b.id, kind, summary });
  if (b.accountId) c.bus.publish(b.userId, { type: 'calendar.changed', accountId: b.accountId });
  if (!moduleActive('notifications') || !pushStore.hasSubscriptions(b.userId)) return;
  void pushStore
    .send(b.userId, {
      title: kind === 'new' ? `Neue Buchung: ${b.pageTitle}` : `Buchung storniert: ${b.pageTitle}`,
      body: summary,
      url: '/settings/booking',
      tag: `booking-${b.id}`,
    })
    .catch((err) => c.log.debug({ err }, 'Push für Buchung fehlgeschlagen'));
}

/** Mailkonto des Inhabers: das des Zielkalenders, sonst das erste mit Mail */
function mailAccountFor(userId: string, preferred: string | null): AccountRecord | null {
  const list = ctx().accounts.withCapability(userId, 'mail');
  return list.find((a) => a.id === preferred) ?? list[0] ?? null;
}

async function sendVisitorMail(b: BookingRecord, acc: AccountRecord, kind: 'confirmed' | 'cancelled', opts: { ownerName: string; cancelToken?: string; by?: 'visitor' | 'owner' }) {
  const c = ctx();
  const provider = c.accounts.providersFor(acc).mail;
  if (!provider) throw new Error('Konto ohne Mail');
  const ids = await provider.listIdentities().catch(() => [] as MailIdentity[]);
  const identity = ids.find((i) => i.address.toLowerCase() === acc.email.toLowerCase()) ?? ids[0];
  const from = { name: opts.ownerName, address: identity?.address ?? acc.email };
  const tz = normalizeTzid(b.visitorTz) ?? 'UTC';
  // Nur Name in sicherem Kurzformat, keine Freitexte der Besucher (Notiz, Antworten) in Mails an die Besucher-Adresse
  const visitorName = outgoingName(b.name);
  const mail = buildMail({
    kind,
    title: b.pageTitle,
    ownerName: opts.ownerName,
    visitorName,
    start: b.start,
    end: b.end,
    timeZone: tz,
    locationKind: b.locationKind,
    location: b.location,
    meetingUrl: b.meetingUrl,
    cancelUrl: opts.cancelToken ? cancelUrl(opts.cancelToken) : null,
    cancelledBy: opts.by,
  });
  const ics = buildIcs({
    uid: b.icalUid,
    method: kind === 'confirmed' ? 'REQUEST' : 'CANCEL',
    sequence: kind === 'confirmed' ? 0 : 1,
    start: b.start,
    end: b.end,
    summary: `${b.pageTitle} – ${opts.ownerName}`,
    description: b.meetingUrl ? `Teilnehmen: ${b.meetingUrl}` : '',
    location: b.location,
    url: b.meetingUrl,
    organizer: { name: opts.ownerName, email: from.address },
    attendee: { name: visitorName, email: b.email },
  });
  const method = kind === 'confirmed' ? 'REQUEST' : 'CANCEL';
  await c.mail.deliver(b.userId, acc.id, {
    ...(identity ? { identityId: identity.id } : {}),
    from,
    to: [{ name: visitorName, address: b.email }],
    subject: mail.subject,
    html: mail.html,
    text: mail.text,
    attachments: [
      { filename: kind === 'confirmed' ? 'termin.ics' : 'absage.ics', contentType: `text/calendar; charset=utf-8; method=${method}`, contentBase64: Buffer.from(ics).toString('base64') },
    ],
    // Name und Adresse kommen von Fremden – nicht in die Adressvorschläge des Inhabers übernehmen
  }, { recordRecipients: false });
}

/* ═════════════════════════════ Buchen & Stornieren ═════════════════════════════ */

/** Grenzen je Seite (Stunde) und je Besucher-Adresse (Tag, über alle Seiten und Inhaber) */
function assertBookingRoom(pageId: string, email: string) {
  if (bookingStore.recentCount(pageId, 3_600_000) >= MAX_BOOKINGS_PER_PAGE_HOUR) {
    throw new AppError(429, 'too_many_bookings', 'Gerade sind zu viele Buchungen eingegangen – bitte später erneut versuchen');
  }
  if (bookingStore.recentCountByEmail(email, DAY) >= MAX_BOOKINGS_PER_EMAIL_DAY) {
    throw new AppError(429, 'too_many_bookings_email', 'Mit dieser E-Mail-Adresse wurden heute schon mehrere Termine gebucht – bitte später erneut versuchen');
  }
}

/**
 * Buchen. Gescheiterte Versuche sperren die Seite bewusst nicht – das könnte jeder Fremde auslösen; ungültige
 * Startzeiten scheitern ohnehin billig an den zwischengespeicherten freien Zeiten (vor Sperre und Anbieterabruf).
 */
async function createBooking(page: PageRecord, owner: { name: string }, body: z.infer<typeof bookInput>, req: FastifyRequest): Promise<PublicBookingResult> {
  return createBookingInner(page, owner, body, req);
}

async function createBookingInner(page: PageRecord, owner: { name: string }, body: z.infer<typeof bookInput>, req: FastifyRequest): Promise<PublicBookingResult> {
  const c = ctx();
  if (!page.durations.includes(body.duration)) throw new BadRequestError('Ungültige Dauer');
  const start = Date.parse(body.start);
  if (!Number.isFinite(start)) throw new BadRequestError('Ungültiger Zeitpunkt');
  const name = cleanText(body.name, false).slice(0, 100);
  if (!name) throw new BadRequestError('Bitte den Namen angeben');
  const email = body.email.trim();
  if (/[\s<>"',;:\\]/.test(email)) throw new BadRequestError('Ungültige E-Mail-Adresse');
  const phoneRequired = page.location.kind === 'phone' && !page.location.phone;
  const phone = body.phone ? body.phone.trim() : '';
  if (phone && !phoneRe.test(phone)) throw new BadRequestError('Ungültige Telefonnummer');
  if (phoneRequired && !phone) throw new BadRequestError('Bitte eine Telefonnummer angeben');
  const notes = page.notesField && body.notes ? cleanText(body.notes, true).slice(0, 2000) : '';
  const answers: { label: string; value: string }[] = [];
  for (const q of page.questions) {
    const v = cleanText(body.answers?.[q.id] ?? '', q.multiline).slice(0, 2000);
    if (q.required && !v) throw new BadRequestError(`Bitte „${q.label}“ beantworten`);
    if (v) answers.push({ label: q.label, value: v });
  }
  assertBookingRoom(page.id, email);
  const end = start + body.duration * MIN;
  const token = newCancelToken();
  // Name in Texten an den Besucher (Einladung, Meeting-Titel): kurz, ohne Links
  const visitorName = outgoingName(name);

  // Vorprüfung ohne Lock und ohne neue Kalenderabrufe: Zuerst ohne Belegung (Vorlauf, Horizont, Verfügbarkeit, Raster),
  // dann – falls zwischengespeichert – gegen die bekannte Belegung. Nur echte Kandidaten werden unter dem Lock frisch
  // beim Anbieter nachgeprüft; erfundene Zeitpunkte binden so keine Kalenderabrufe
  const near = { start: start - DAY, end: start + DAY };
  const structural = computeSlots({ page, duration: body.duration, range: near, busy: [], pageBookings: [], now: Date.now() });
  if (!structural.includes(start)) throw new AppError(409, 'slot_taken', 'Dieser Termin ist leider nicht mehr frei – bitte einen anderen wählen');
  const cached = await slotsFor(page, body.duration, near, 'cacheOnly');
  if (cached && !cached.includes(start)) throw new AppError(409, 'slot_taken', 'Dieser Termin ist leider nicht mehr frei – bitte einen anderen wählen');

  // Termin frisch (ohne Zwischenspeicher) prüfen und sofort eintragen – nacheinander je Inhaber
  const booking = await withLock(page.userId, async () => {
    const slots = await slotsFor(page, body.duration, near, 'fresh');
    if (!slots.includes(start)) throw new AppError(409, 'slot_taken', 'Dieser Termin ist leider nicht mehr frei – bitte einen anderen wählen');
    // Grenzen erneut prüfen: Gleichzeitige Anfragen sahen oben alle noch den alten Stand. Ab hier bis zum Eintragen kein
    // await – die Adressgrenze gilt über alle Inhaber, die Sperre nur je Inhaber.
    assertBookingRoom(page.id, email);
    return bookingStore.insert({
      userId: page.userId,
      pageId: page.id,
      pageTitle: page.title,
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      name,
      email,
      phone: phone || null,
      notes: notes || null,
      answers,
      locationKind: page.location.kind,
      visitorTz: normalizeTzid(body.timeZone) ?? page.timeZone,
      cancelHash: hashToken(token),
    });
  });

  const target = page.targetCalendar!;
  const acc = c.accounts.findById(target.accountId);
  let meetId: string | null = null;
  try {
    if (!acc || acc.userId !== page.userId || !acc.enabled) throw new Error('Zielkalender nicht verfügbar');
    const cal = c.accounts.providersFor(acc).calendar;
    if (!cal) throw new Error('Zielkalender nicht verfügbar');
    const invited = INVITING_TYPES.has(acc.type);

    // Ort bzw. Meeting-Link
    let location: string | null = null;
    let meetingUrl: string | null = null;
    let onlineMeeting = false;
    const kind = page.location.kind;
    if (kind === 'tellr') {
      // Obergrenze wie beim Anlegen im Meet-Modul (MEETINGS_MAX_PER_OWNER)
      if (meetAvailable() && meetings.countForOwner(page.userId) < 500) {
        // Verfällt nach dem Termin (wird dann wie spontane Meetings aufgeräumt)
        const m = meetings.create(page.userId, `${page.title}: ${visitorName}`, { expiresAt: new Date(end + page.bufferAfter * MIN + MEETING_GRACE_MS).toISOString() });
        meetId = m.id;
        meetingUrl = joinUrl(m.token);
        location = meetingUrl;
      } else location = 'Tellr-Videoanruf (Link folgt)';
    } else if (kind === 'online') {
      if (invited) onlineMeeting = true;
      else {
        const macc = c.accounts.withCapability(page.userId, 'meetings')[0];
        const om = macc
          ? await c.accounts
              .providersFor(macc)
              .meetings!.createMeeting({ subject: `${page.title}: ${visitorName}`, start: booking.start, end: booking.end })
              .catch(() => null)
          : null;
        meetingUrl = om?.joinUrl && /^https?:\/\//i.test(om.joinUrl) ? om.joinUrl : null;
        location = meetingUrl ?? 'Online (Link folgt)';
      }
    } else if (kind === 'phone') {
      location = page.location.phone ? `Telefon: ${page.location.phone}` : `Telefon: ${phone}`;
    } else location = page.location.address ?? null;

    // Mit Einladung (Microsoft/Google) geht die Beschreibung an die Besucher-Adresse: dann keine Freitexte der
    // Besucher (Notiz, Antworten) – sie stehen in der Buchung in Tellr. Ohne Einladung bleibt der Termin beim Inhaber.
    const lines = [
      `Gebucht über die Buchungsseite „${page.title}“.`,
      '',
      `Name: ${invited ? visitorName : name}`,
      `E-Mail: ${email}`,
      ...(phone ? [`Telefon: ${phone}`] : []),
      ...(invited ? [] : answers.map((a) => `${a.label}: ${a.value}`)),
      ...(!invited && notes ? ['', 'Notiz:', notes] : []),
      ...(invited && (notes || answers.length) ? ['', 'Notiz und Antworten des Gasts: siehe Buchungen in Tellr.'] : []),
      ...(meetingUrl ? ['', `Teilnehmen: ${meetingUrl}`] : []),
      // Mit Einladung über den Anbieter landet der Storno-Link so beim Besucher (keine zweite Mail)
      ...(invited ? ['', `Termin absagen: ${cancelUrl(token)}`] : []),
    ];
    const input: EventInput = {
      title: `${page.title}: ${invited ? visitorName : name}`,
      description: lines.join('\n'),
      ...(location ? { location } : {}),
      start: booking.start,
      end: booking.end,
      timeZone: page.timeZone,
      showAs: 'busy',
      ...(invited ? { attendees: [{ name: visitorName, address: email, type: 'required' as const }] } : {}),
      ...(onlineMeeting ? { onlineMeeting: true } : {}),
    };
    const ev = await cal.createEvent(target.calendarId, input);
    if (onlineMeeting) {
      meetingUrl = ev.onlineMeetingUrl && /^https?:\/\//i.test(ev.onlineMeetingUrl) ? ev.onlineMeetingUrl : null;
      location = ev.location || meetingUrl || 'Online';
    }
    bookingStore.setDetails(booking.id, { location, meetingUrl, meetMeetingId: meetId, accountId: acc.id, calendarId: target.calendarId, eventId: ev.id, invited });
  } catch (err) {
    // Ohne Kalendereintrag keine Buchung: Termin wieder freigeben
    bookingStore.delete(booking.id);
    if (meetId) meetings.delete(meetId);
    c.log.warn({ err, page: page.id }, 'Terminbuchung: Kalendereintrag fehlgeschlagen');
    throw new AppError(502, 'calendar_failed', 'Der Termin konnte nicht eingetragen werden – bitte später erneut versuchen');
  }

  const b = bookingStore.require(booking.id);
  let confirmationSent = b.invited;
  if (!b.invited) {
    const macc = mailAccountFor(page.userId, b.accountId);
    if (macc) {
      confirmationSent = true;
      void sendVisitorMail(b, macc, 'confirmed', { ownerName: owner.name, cancelToken: token })
        .then(() => bookingStore.setMailSent(b.id, macc.id))
        .catch((err) => c.log.warn({ err, booking: b.id }, 'Terminbuchung: Bestätigungsmail fehlgeschlagen'));
    }
  }
  notifyOwner(b, 'new', page.timeZone);
  req.log.info({ page: page.id, booking: b.id }, 'Termin gebucht');
  return {
    title: page.title,
    ownerName: owner.name,
    start: b.start,
    end: b.end,
    locationKind: b.locationKind,
    location: b.location,
    meetingUrl: b.meetingUrl,
    cancelUrl: cancelUrl(token),
    confirmationSent,
  };
}

/** Zone der Seite einer Buchung (Seite evtl. gelöscht → Zone des Besuchers) */
function pageTimeZone(b: BookingRecord): string {
  if (b.pageId) {
    try {
      return pageStore.get(b.userId, b.pageId).timeZone;
    } catch {
      /* Seite gelöscht */
    }
  }
  return normalizeTzid(b.visitorTz) ?? 'UTC';
}

async function cancelBooking(b: BookingRecord, by: 'visitor' | 'owner') {
  const c = ctx();
  if (!bookingStore.cancel(b.id, by)) return;
  if (b.eventId && b.accountId && b.calendarId) {
    const acc = c.accounts.findById(b.accountId);
    const cal = acc && acc.userId === b.userId ? c.accounts.providersFor(acc).calendar : undefined;
    // Microsoft/Google schicken dem eingeladenen Besucher beim Löschen selbst eine Absage
    await cal?.deleteEvent(b.calendarId, b.eventId).catch((err) => c.log.warn({ err, booking: b.id }, 'Terminbuchung: Kalendereintrag nicht gelöscht'));
  }
  if (b.meetMeetingId && moduleActive('meet')) meetings.delete(b.meetMeetingId);
  const owner = ownerOf(b.userId);
  if (!b.invited && b.mailSent && owner) {
    const macc = mailAccountFor(b.userId, b.mailAccountId);
    if (macc) void sendVisitorMail(b, macc, 'cancelled', { ownerName: owner.name, by }).catch((err) => c.log.warn({ err, booking: b.id }, 'Terminbuchung: Absage nicht verschickt'));
  }
  if (by === 'visitor') notifyOwner(b, 'cancelled', pageTimeZone(b));
  else {
    c.bus.publish(b.userId, { type: 'booking.changed', bookingId: b.id, kind: 'cancelled', summary: b.name });
    if (b.accountId) c.bus.publish(b.userId, { type: 'calendar.changed', accountId: b.accountId });
  }
}

/* ═════════════════════════════ Modul ═════════════════════════════ */

/** Öffentliche Routen: eng je Client-Netz (IPv6 je /64) */
const pub = (max: number, timeWindow: string) => ({ config: { public: true, external: true, rateLimit: { max, timeWindow, keyGenerator: byNet } } });

type SlugParams = { Params: { slug: string } };
type TokenParams = { Params: { token: string } };
type IdParams = { Params: { id: string } };

function bookingByToken(token: string): BookingRecord {
  if (!BOOKING_TOKEN_RE.test(token)) throw new NotFoundError('Buchung');
  const b = bookingStore.byToken(token);
  if (!b || !ownerOf(b.userId)) throw new NotFoundError('Buchung');
  return b;
}

export default defineModule({
  id: 'booking',
  name: 'Terminbuchung',
  description: 'Öffentliche Buchungsseiten: Besucher buchen ohne Anmeldung freie Termine im Kalender',
  features: ['booking'],
  migrations,

  routes(app) {
    /* ───────────── Inhaber (angemeldet) ───────────── */

    const requireUser = (req: FastifyRequest) => {
      if (req.user.isGuest) throw new AppError(403, 'guest_forbidden', 'Für Gäste nicht verfügbar');
    };

    app.get('/pages', async (req): Promise<BookingPagesResult> => {
      requireUser(req);
      return { allowed: policies.get().bookingPagesAllowed, meetAvailable: meetAvailable(), pages: pageStore.list(req.user.id).map(toPageDto) };
    });

    app.post('/pages', async (req): Promise<BookingPage> => {
      requireUser(req);
      if (!policies.get().bookingPagesAllowed) throw new AppError(403, 'booking_disabled', 'Buchungsseiten sind in dieser Instanz abgeschaltet');
      if (pageStore.count(req.user.id) >= MAX_PAGES) throw new AppError(409, 'too_many_pages', `Höchstens ${MAX_PAGES} Buchungsseiten`);
      const input = checkedPageInput(req.user.id, req.body);
      const page = pageStore.create(req.user.id, input);
      audit.log('booking.page_created', { req, details: { pageId: page.id, title: page.title, active: page.active } });
      return toPageDto(page);
    });

    app.put<IdParams>('/pages/:id', async (req): Promise<BookingPage> => {
      requireUser(req);
      pageStore.get(req.user.id, req.params.id);
      const input = checkedPageInput(req.user.id, req.body);
      if (input.active && !policies.get().bookingPagesAllowed) throw new AppError(403, 'booking_disabled', 'Buchungsseiten sind in dieser Instanz abgeschaltet');
      return toPageDto(pageStore.update(req.user.id, req.params.id, input));
    });

    /** Neuer Zufallsanteil der Adresse – der bisherige Link funktioniert danach nicht mehr */
    app.post<IdParams>('/pages/:id/new-link', async (req): Promise<BookingPage> => {
      requireUser(req);
      const page = pageStore.regenerateSlug(req.user.id, req.params.id);
      audit.log('booking.page_link_renewed', { req, details: { pageId: page.id } });
      return toPageDto(page);
    });

    app.delete<IdParams>('/pages/:id', async (req) => {
      requireUser(req);
      const page = pageStore.get(req.user.id, req.params.id);
      pageStore.delete(req.user.id, page.id);
      audit.log('booking.page_deleted', { req, details: { pageId: page.id, title: page.title } });
      return { ok: true };
    });

    app.get<{ Querystring: { scope?: string } }>('/bookings', async (req): Promise<Booking[]> => {
      requireUser(req);
      const scope = req.query.scope === 'past' || req.query.scope === 'cancelled' ? req.query.scope : 'upcoming';
      return bookingStore.list(req.user.id, scope).map(publicBooking);
    });

    app.post<IdParams>('/bookings/:id/cancel', async (req) => {
      requireUser(req);
      const b = bookingStore.getForUser(req.user.id, req.params.id);
      if (b.status !== 'confirmed') throw new BadRequestError('Die Buchung ist bereits storniert');
      await cancelBooking(b, 'owner');
      return { ok: true };
    });

    /** Eintrag aus der Übersicht entfernen (nur stornierte oder vergangene Buchungen) */
    app.delete<IdParams>('/bookings/:id', async (req) => {
      requireUser(req);
      const b = bookingStore.getForUser(req.user.id, req.params.id);
      if (b.status === 'confirmed' && Date.parse(b.end) > Date.now()) throw new BadRequestError('Anstehende Buchungen bitte zuerst stornieren');
      bookingStore.delete(b.id);
      if (b.meetMeetingId && moduleActive('meet')) meetings.delete(b.meetMeetingId);
      return { ok: true };
    });

    /* ───────────── Öffentlich (ohne Anmeldung) ───────────── */

    app.get<SlugParams>('/public/pages/:slug', pub(60, '1 minute'), async (req): Promise<PublicBookingPage> => {
      const { page, owner } = publicPage(req.params.slug);
      return {
        title: page.title,
        description: page.description,
        ownerName: owner.name,
        durations: page.durations,
        location: { kind: page.location.kind, ...(page.location.kind === 'inperson' ? { address: page.location.address } : {}) },
        phoneRequired: page.location.kind === 'phone' && !page.location.phone,
        timeZone: page.timeZone,
        maxDaysAhead: page.maxDaysAhead,
        notesField: page.notesField,
        questions: page.questions,
      };
    });

    app.get<SlugParams & { Querystring: { duration?: string; start?: string; end?: string } }>(
      '/public/pages/:slug/slots',
      pub(40, '1 minute'),
      async (req): Promise<PublicBookingSlots> => {
        const q = parse(z.object({ duration: z.coerce.number().int(), start: z.string().max(40), end: z.string().max(40) }), req.query);
        const { page } = publicPage(req.params.slug);
        if (!page.durations.includes(q.duration)) throw new BadRequestError('Ungültige Dauer');
        const s = Date.parse(q.start);
        const e = Date.parse(q.end);
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) throw new BadRequestError('Ungültiger Zeitraum');
        if (e - s > MAX_SLOT_RANGE_DAYS * DAY) throw new BadRequestError(`Höchstens ${MAX_SLOT_RANGE_DAYS} Tage je Abfrage`);
        const now = Date.now();
        const range = { start: Math.max(s, now), end: Math.min(e, now + page.maxDaysAhead * DAY) };
        if (range.end <= range.start) return { slots: [] };
        // Kalenderabrufe beim Anbieter sind je Seite begrenzt (busyFor, MAX_PROVIDER_LOADS_PER_PAGE_MINUTE)
        const slots = await slotsFor(page, q.duration, range, 'cache');
        return { slots: slots.map((t) => new Date(t).toISOString()) };
      },
    );

    app.post<SlugParams>('/public/pages/:slug/book', pub(5, '10 minutes'), async (req): Promise<PublicBookingResult> => {
      const { page, owner } = publicPage(req.params.slug);
      const body = parse(bookInput, req.body);
      if (body.website) {
        // Honeypot ausgefüllt (Bot): wie eine Buchung antworten, aber nichts anlegen
        await sleep(800);
        const start = Number.isFinite(Date.parse(body.start)) ? new Date(Date.parse(body.start)).toISOString() : new Date().toISOString();
        req.log.info({ page: page.id }, 'Terminbuchung: Honeypot ausgefüllt – ignoriert');
        return {
          title: page.title,
          ownerName: owner.name,
          start,
          end: new Date(Date.parse(start) + body.duration * MIN).toISOString(),
          locationKind: page.location.kind,
          location: null,
          meetingUrl: null,
          cancelUrl: cancelUrl(newCancelToken()),
          confirmationSent: true,
        };
      }
      return createBooking(page, owner, body, req);
    });

    app.get<TokenParams>('/public/cancel/:token', pub(30, '1 minute'), async (req): Promise<PublicBookingCancelInfo> => {
      const b = bookingByToken(req.params.token);
      const owner = ownerOf(b.userId)!;
      return {
        title: b.pageTitle,
        ownerName: owner.name,
        start: b.start,
        end: b.end,
        status: b.status,
        locationKind: b.locationKind,
        location: b.location,
        meetingUrl: b.meetingUrl,
        past: Date.parse(b.start) <= Date.now(),
      };
    });

    app.post<TokenParams>('/public/cancel/:token', pub(10, '10 minutes'), async (req) => {
      const b = bookingByToken(req.params.token);
      if (b.status === 'cancelled') return { ok: true };
      if (Date.parse(b.start) <= Date.now()) throw new BadRequestError('Der Termin hat bereits begonnen und kann nicht mehr storniert werden');
      await cancelBooking(b, 'visitor');
      return { ok: true };
    });
  },

  init(c) {
    ctxRef = c;
    const prune = () => {
      try {
        const { meetingIds } = bookingStore.prune(RETENTION_DAYS);
        if (moduleActive('meet')) for (const id of meetingIds) meetings.delete(id);
      } catch (err) {
        c.log.warn({ err }, 'Terminbuchung: Aufräumen fehlgeschlagen');
      }
    };
    prune();
    setInterval(prune, DAY).unref();
  },

  shutdown() {
    ctxRef = null;
  },
});

