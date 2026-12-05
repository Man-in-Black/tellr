/**
 * Datenhaltung der Terminbuchung: Buchungsseiten (Konfiguration als JSON) und Buchungen.
 * Storno-Tokens liegen nur als SHA-256-Hash in der Datenbank – der Klartext steht ausschließlich im Link des Besuchers.
 */
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { Booking, BookingLocationKind, BookingPage, BookingPageInput } from '@tellr/shared';
import { config } from '../../config.js';
import { getDb } from '../../core/db.js';
import { NotFoundError } from '../../core/errors.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const migrations = [
  {
    id: 'booking-001',
    sql: `
      CREATE TABLE booking_pages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1,
        config_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        updated_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX booking_pages_user ON booking_pages(user_id);

      CREATE TABLE booking_bookings (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        page_id TEXT REFERENCES booking_pages(id) ON DELETE SET NULL,
        page_title TEXT NOT NULL,
        start_at TEXT NOT NULL,
        end_at TEXT NOT NULL,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        phone TEXT,
        notes TEXT,
        answers_json TEXT NOT NULL DEFAULT '[]',
        location_kind TEXT NOT NULL,
        location TEXT,
        meeting_url TEXT,
        meet_meeting_id TEXT,
        account_id TEXT,
        calendar_id TEXT,
        event_id TEXT,
        invited INTEGER NOT NULL DEFAULT 0,
        mail_account_id TEXT,
        mail_sent INTEGER NOT NULL DEFAULT 0,
        visitor_tz TEXT,
        ical_uid TEXT NOT NULL,
        cancel_hash TEXT NOT NULL UNIQUE,
        status TEXT NOT NULL DEFAULT 'confirmed',
        cancelled_by TEXT,
        cancelled_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX booking_bookings_user ON booking_bookings(user_id, start_at);
      CREATE INDEX booking_bookings_page ON booking_bookings(page_id, start_at);
    `,
  },
  {
    id: 'booking-002-email',
    sql: `CREATE INDEX booking_bookings_email ON booking_bookings(email COLLATE NOCASE, created_at);`,
  },
];

/** Konfiguration ohne die Spalten title/active */
export type PageConfig = Omit<BookingPageInput, 'title' | 'active'>;

interface PageRow {
  id: string;
  user_id: string;
  slug: string;
  title: string;
  active: number;
  config_json: string;
  created_at: string;
  updated_at: string;
}

export interface PageRecord extends BookingPageInput {
  id: string;
  userId: string;
  slug: string;
  createdAt: string;
  updatedAt: string;
}

interface BookingRow {
  id: string;
  user_id: string;
  page_id: string | null;
  page_title: string;
  start_at: string;
  end_at: string;
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
  answers_json: string;
  location_kind: string;
  location: string | null;
  meeting_url: string | null;
  meet_meeting_id: string | null;
  account_id: string | null;
  calendar_id: string | null;
  event_id: string | null;
  invited: number;
  mail_account_id: string | null;
  mail_sent: number;
  visitor_tz: string | null;
  ical_uid: string;
  cancel_hash: string;
  status: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  created_at: string;
}

export interface BookingRecord extends Booking {
  userId: string;
  meetMeetingId: string | null;
  accountId: string | null;
  calendarId: string | null;
  eventId: string | null;
  mailAccountId: string | null;
  visitorTz: string | null;
  icalUid: string;
}

const db = () => getDb();

const SLUG_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 8 Zeichen aus [a-z0-9] (≈ 41 Bit) – zusammen mit dem Rate-Limit nicht erratbar */
export function slugSuffix(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += SLUG_ALPHABET[randomInt(SLUG_ALPHABET.length)];
  return s;
}

/** Lesbarer Teil: Kleinbuchstaben, Ziffern, Bindestriche (Umlaute umgeschrieben), höchstens 40 Zeichen */
export function slugName(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  return s || 'termin';
}

export const pageUrl = (slug: string) => `${config.publicUrl}/book/${slug}`;
export const cancelUrl = (token: string) => `${config.publicUrl}/book/cancel/${token}`;

export const newCancelToken = () => randomBytes(24).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

function toPage(r: PageRow): PageRecord {
  const cfg = JSON.parse(r.config_json) as PageConfig;
  return { ...cfg, id: r.id, userId: r.user_id, slug: r.slug, title: r.title, active: !!r.active, createdAt: r.created_at, updatedAt: r.updated_at };
}

function toBooking(r: BookingRow): BookingRecord {
  let answers: { label: string; value: string }[] = [];
  try {
    answers = JSON.parse(r.answers_json);
  } catch {
    /* leer lassen */
  }
  return {
    id: r.id,
    userId: r.user_id,
    pageId: r.page_id,
    pageTitle: r.page_title,
    start: r.start_at,
    end: r.end_at,
    name: r.name,
    email: r.email,
    phone: r.phone,
    notes: r.notes,
    answers,
    locationKind: r.location_kind as BookingLocationKind,
    location: r.location,
    meetingUrl: r.meeting_url,
    status: r.status === 'cancelled' ? 'cancelled' : 'confirmed',
    cancelledBy: (r.cancelled_by as 'visitor' | 'owner' | null) ?? null,
    cancelledAt: r.cancelled_at,
    createdAt: r.created_at,
    inCalendar: !!r.event_id,
    invited: !!r.invited,
    mailSent: !!r.mail_sent,
    meetMeetingId: r.meet_meeting_id,
    accountId: r.account_id,
    calendarId: r.calendar_id,
    eventId: r.event_id,
    mailAccountId: r.mail_account_id,
    visitorTz: r.visitor_tz,
    icalUid: r.ical_uid,
  };
}

/** Öffentliche Sicht für den Inhaber (ohne interne IDs) */
export function publicBooking(b: BookingRecord): Booking {
  const { userId: _u, meetMeetingId: _m, accountId: _a, calendarId: _c, eventId: _e, mailAccountId: _ma, visitorTz: _v, icalUid: _i, ...rest } = b;
  return rest;
}

export const pageStore = {
  list(userId: string): PageRecord[] {
    return (db().prepare('SELECT * FROM booking_pages WHERE user_id = ? ORDER BY created_at').all(userId) as PageRow[]).map(toPage);
  },

  count(userId: string): number {
    return (db().prepare('SELECT COUNT(*) AS n FROM booking_pages WHERE user_id = ?').get(userId) as { n: number }).n;
  },

  get(userId: string, id: string): PageRecord {
    const r = db().prepare('SELECT * FROM booking_pages WHERE id = ? AND user_id = ?').get(id, userId) as PageRow | undefined;
    if (!r) throw new NotFoundError('Buchungsseite');
    return toPage(r);
  },

  bySlug(slug: string): PageRecord | null {
    const r = db().prepare('SELECT * FROM booking_pages WHERE slug = ?').get(slug) as PageRow | undefined;
    return r ? toPage(r) : null;
  },

  /** Neue Adresse: lesbarer Teil + frischer Zufallsanteil (bei der seltenen Kollision erneut würfeln) */
  freeSlug(name: string): string {
    for (let i = 0; i < 10; i++) {
      const slug = `${slugName(name)}-${slugSuffix()}`;
      if (!db().prepare('SELECT 1 FROM booking_pages WHERE slug = ?').get(slug)) return slug;
    }
    throw new Error('Keine freie Adresse gefunden');
  },

  create(userId: string, input: BookingPageInput): PageRecord {
    const id = randomUUID();
    const { title, active, ...cfg } = input;
    const slug = this.freeSlug(input.slugName || title);
    cfg.slugName = slugName(input.slugName || title);
    db()
      .prepare('INSERT INTO booking_pages (id, user_id, slug, title, active, config_json) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, slug, title, active ? 1 : 0, JSON.stringify(cfg));
    return this.get(userId, id);
  },

  /** Ändern; ein geänderter lesbarer Teil behält den bisherigen Zufallsanteil */
  update(userId: string, id: string, input: BookingPageInput): PageRecord {
    const prev = this.get(userId, id);
    const { title, active, ...cfg } = input;
    cfg.slugName = slugName(input.slugName || title);
    let slug = prev.slug;
    if (cfg.slugName !== prev.slugName) {
      const suffix = prev.slug.slice(-8);
      const candidate = `${cfg.slugName}-${suffix}`;
      slug = db().prepare('SELECT 1 FROM booking_pages WHERE slug = ? AND id != ?').get(candidate, id) ? this.freeSlug(cfg.slugName) : candidate;
    }
    db()
      .prepare(`UPDATE booking_pages SET slug = ?, title = ?, active = ?, config_json = ?, updated_at = ${NOW} WHERE id = ? AND user_id = ?`)
      .run(slug, title, active ? 1 : 0, JSON.stringify(cfg), id, userId);
    return this.get(userId, id);
  },

  /** Neuer Zufallsanteil – der alte Link wird ungültig */
  regenerateSlug(userId: string, id: string): PageRecord {
    const prev = this.get(userId, id);
    db().prepare(`UPDATE booking_pages SET slug = ?, updated_at = ${NOW} WHERE id = ? AND user_id = ?`).run(this.freeSlug(prev.slugName), id, userId);
    return this.get(userId, id);
  },

  delete(userId: string, id: string) {
    db().prepare('DELETE FROM booking_pages WHERE id = ? AND user_id = ?').run(id, userId);
  },
};

export const bookingStore = {
  insert(b: {
    userId: string;
    pageId: string;
    pageTitle: string;
    start: string;
    end: string;
    name: string;
    email: string;
    phone: string | null;
    notes: string | null;
    answers: { label: string; value: string }[];
    locationKind: BookingLocationKind;
    visitorTz: string | null;
    cancelHash: string;
  }): BookingRecord {
    const id = randomUUID();
    db()
      .prepare(
        `INSERT INTO booking_bookings (id, user_id, page_id, page_title, start_at, end_at, name, email, phone, notes, answers_json, location_kind, visitor_tz, ical_uid, cancel_hash)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        b.userId,
        b.pageId,
        b.pageTitle,
        b.start,
        b.end,
        b.name,
        b.email,
        b.phone,
        b.notes,
        JSON.stringify(b.answers),
        b.locationKind,
        b.visitorTz,
        `${randomUUID()}@tellr-booking`,
        b.cancelHash,
      );
    return this.require(id);
  },

  require(id: string): BookingRecord {
    const r = db().prepare('SELECT * FROM booking_bookings WHERE id = ?').get(id) as BookingRow | undefined;
    if (!r) throw new NotFoundError('Buchung');
    return toBooking(r);
  },

  getForUser(userId: string, id: string): BookingRecord {
    const b = this.require(id);
    if (b.userId !== userId) throw new NotFoundError('Buchung');
    return b;
  },

  byToken(token: string): BookingRecord | null {
    const r = db().prepare('SELECT * FROM booking_bookings WHERE cancel_hash = ?').get(hashToken(token)) as BookingRow | undefined;
    return r ? toBooking(r) : null;
  },

  setDetails(
    id: string,
    d: {
      location: string | null;
      meetingUrl: string | null;
      meetMeetingId: string | null;
      accountId: string | null;
      calendarId: string | null;
      eventId: string | null;
      invited: boolean;
    },
  ) {
    db()
      .prepare(
        'UPDATE booking_bookings SET location = ?, meeting_url = ?, meet_meeting_id = ?, account_id = ?, calendar_id = ?, event_id = ?, invited = ? WHERE id = ?',
      )
      .run(d.location, d.meetingUrl, d.meetMeetingId, d.accountId, d.calendarId, d.eventId, d.invited ? 1 : 0, id);
  },

  setMailSent(id: string, accountId: string) {
    db().prepare('UPDATE booking_bookings SET mail_sent = 1, mail_account_id = ? WHERE id = ?').run(accountId, id);
  },

  delete(id: string) {
    db().prepare('DELETE FROM booking_bookings WHERE id = ?').run(id);
  },

  /** Auf „storniert“ setzen – nur, wenn noch bestätigt (true = diese Anfrage hat storniert) */
  cancel(id: string, by: 'visitor' | 'owner'): boolean {
    return (
      db().prepare(`UPDATE booking_bookings SET status = 'cancelled', cancelled_by = ?, cancelled_at = ${NOW} WHERE id = ? AND status = 'confirmed'`).run(by, id)
        .changes > 0
    );
  },

  list(userId: string, scope: 'upcoming' | 'past' | 'cancelled', limit = 200): BookingRecord[] {
    const now = new Date().toISOString();
    const sql =
      scope === 'upcoming'
        ? `SELECT * FROM booking_bookings WHERE user_id = ? AND status = 'confirmed' AND end_at >= ? ORDER BY start_at LIMIT ?`
        : scope === 'past'
          ? `SELECT * FROM booking_bookings WHERE user_id = ? AND status = 'confirmed' AND end_at < ? ORDER BY start_at DESC LIMIT ?`
          : `SELECT * FROM booking_bookings WHERE user_id = ? AND status = 'cancelled' AND ? IS NOT NULL ORDER BY cancelled_at DESC LIMIT ?`;
    return (db().prepare(sql).all(userId, now, limit) as BookingRow[]).map(toBooking);
  },

  /** Bestätigte Buchungen eines Benutzers, die den Zeitraum überschneiden (für die Belegung) */
  confirmedInRange(userId: string, start: string, end: string): { start: string; end: string; pageId: string | null }[] {
    return (
      db()
        .prepare(`SELECT start_at, end_at, page_id FROM booking_bookings WHERE user_id = ? AND status = 'confirmed' AND start_at < ? AND end_at > ?`)
        .all(userId, end, start) as { start_at: string; end_at: string; page_id: string | null }[]
    ).map((r) => ({ start: r.start_at, end: r.end_at, pageId: r.page_id }));
  },

  upcomingCount(pageId: string): number {
    return (
      db().prepare(`SELECT COUNT(*) AS n FROM booking_bookings WHERE page_id = ? AND status = 'confirmed' AND end_at >= ?`).get(pageId, new Date().toISOString()) as {
        n: number;
      }
    ).n;
  },

  /** Bestätigte (nicht stornierte) Buchungen der letzten Zeit je Seite (Schutz vor Massenbuchungen über viele Adressen) */
  recentCount(pageId: string, sinceMs: number): number {
    return (
      db().prepare(`SELECT COUNT(*) AS n FROM booking_bookings WHERE page_id = ? AND status = 'confirmed' AND created_at >= ?`).get(pageId, new Date(Date.now() - sinceMs).toISOString()) as {
        n: number;
      }
    ).n;
  },

  /** Buchungen je Besucher-Adresse im Zeitraum, über alle Seiten und Inhaber (Schutz vor Missbrauch als Mail-Relay) */
  recentCountByEmail(email: string, sinceMs: number): number {
    return (
      db()
        .prepare('SELECT COUNT(*) AS n FROM booking_bookings WHERE email = ? COLLATE NOCASE AND created_at >= ?')
        .get(email, new Date(Date.now() - sinceMs).toISOString()) as { n: number }
    ).n;
  },

  /**
   * Daten der Besucher nicht ewig aufheben: Buchungen, die länger als `days` Tage vorbei sind, entfernen.
   * Liefert die IDs der zugehörigen Tellr-Meetings (zum Löschen durch den Aufrufer).
   */
  prune(days: number): { count: number; meetingIds: string[] } {
    const cutoff = new Date(Date.now() - days * 86_400_000).toISOString();
    const meetingIds = (
      db().prepare('SELECT meet_meeting_id FROM booking_bookings WHERE end_at < ? AND meet_meeting_id IS NOT NULL').all(cutoff) as { meet_meeting_id: string }[]
    ).map((r) => r.meet_meeting_id);
    const count = db().prepare('DELETE FROM booking_bookings WHERE end_at < ?').run(cutoff).changes;
    return { count, meetingIds };
  },
};
