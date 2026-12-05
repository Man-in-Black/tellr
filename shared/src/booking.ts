/* ───────────────────────── Öffentliche Terminbuchung ───────────────────────── */

/**
 * Ort eines gebuchten Termins:
 *  - tellr: Tellr-Anruf mit festem Link (Meet-Modul), Gäste ohne Konto klopfen an
 *  - online: Teams- bzw. Google-Meet-Besprechung des Zielkalenders (Microsoft/Google)
 *  - phone: Telefon – mit Nummer des Inhabers (Besucher ruft an) oder ohne (Besucher gibt seine Nummer an)
 *  - inperson: vor Ort an der angegebenen Adresse
 */
export type BookingLocationKind = 'tellr' | 'online' | 'phone' | 'inperson';

export const BOOKING_LOCATION_LABELS: Record<BookingLocationKind, string> = {
  tellr: 'Tellr-Videoanruf',
  online: 'Online-Besprechung (Teams/Google Meet)',
  phone: 'Telefon',
  inperson: 'Vor Ort',
};

export interface BookingLocation {
  kind: BookingLocationKind;
  /** Vor Ort: Adresse */
  address?: string;
  /** Telefon: Nummer des Inhabers (leer = Besucher gibt seine Nummer an und wird angerufen) */
  phone?: string;
}

/** Wöchentliches Verfügbarkeitsfenster: Wochentag (0 = Sonntag) und Uhrzeiten HH:MM in der Zone der Seite */
export interface BookingWindow {
  day: number;
  start: string;
  end: string;
}

export interface BookingQuestion {
  id: string;
  label: string;
  required: boolean;
  multiline: boolean;
}

export interface BookingCalendarRef {
  accountId: string;
  calendarId: string;
}

export interface BookingPageInput {
  title: string;
  description: string;
  /** Lesbarer Teil der Adresse (vor dem Zufallsanteil) */
  slugName: string;
  active: boolean;
  /** Dauer(n) in Minuten zur Auswahl */
  durations: number[];
  location: BookingLocation;
  /** IANA-Zeitzone, in der die Verfügbarkeitsfenster gelten */
  timeZone: string;
  windows: BookingWindow[];
  bufferBefore: number;
  bufferAfter: number;
  /** Mindestvorlauf in Minuten */
  minNotice: number;
  maxDaysAhead: number;
  /** Höchstzahl Buchungen dieser Seite je Tag (0 = unbegrenzt) */
  maxPerDay: number;
  /** Abstand der Startzeiten in Minuten (0 = Dauer) */
  slotInterval: number;
  /** Kalender, deren Termine als belegt gelten */
  checkCalendars: BookingCalendarRef[];
  /** Kalender, in den gebuchte Termine eingetragen werden */
  targetCalendar: BookingCalendarRef | null;
  /** Freies Notizfeld für Besucher anbieten */
  notesField: boolean;
  questions: BookingQuestion[];
}

export interface BookingPage extends BookingPageInput {
  id: string;
  /** Vollständiger Pfadteil, z. B. "beratung-k3x9q2ab" */
  slug: string;
  /** Öffentliche Adresse der Seite */
  url: string;
  createdAt: string;
  updatedAt: string;
  /** Anstehende bestätigte Buchungen */
  upcoming: number;
}

export interface BookingPagesResult {
  /** Richtlinie „Buchungsseiten erlauben“ */
  allowed: boolean;
  /** Tellr-Anrufe verfügbar (Meet-Modul eingerichtet) */
  meetAvailable: boolean;
  pages: BookingPage[];
}

export interface Booking {
  id: string;
  pageId: string | null;
  pageTitle: string;
  start: string;
  end: string;
  name: string;
  email: string;
  phone?: string | null;
  notes?: string | null;
  answers: { label: string; value: string }[];
  locationKind: BookingLocationKind;
  location?: string | null;
  meetingUrl?: string | null;
  status: 'confirmed' | 'cancelled';
  cancelledBy?: 'visitor' | 'owner' | null;
  cancelledAt?: string | null;
  createdAt: string;
  /** Termin im Kalender angelegt */
  inCalendar: boolean;
  /** Einladung über den Kalenderanbieter verschickt (sonst Bestätigungsmail) */
  invited: boolean;
  /** Bestätigungsmail mit .ics verschickt */
  mailSent: boolean;
}

/* ───────────── Öffentliche Seite (ohne Anmeldung) ───────────── */

export interface PublicBookingPage {
  title: string;
  description: string;
  ownerName: string;
  durations: number[];
  location: { kind: BookingLocationKind; address?: string };
  /** Besucher muss eine Telefonnummer angeben */
  phoneRequired: boolean;
  timeZone: string;
  maxDaysAhead: number;
  notesField: boolean;
  questions: { id: string; label: string; required: boolean; multiline: boolean }[];
}

export interface PublicBookingSlots {
  /** Freie Startzeiten (ISO, UTC) */
  slots: string[];
}

export interface PublicBookingInput {
  duration: number;
  start: string;
  name: string;
  email: string;
  phone?: string;
  notes?: string;
  answers?: Record<string, string>;
  /** Zeitzone des Besuchers (für die Bestätigungsmail) */
  timeZone?: string;
  /** Honeypot – muss leer bleiben */
  website?: string;
}

export interface PublicBookingResult {
  title: string;
  ownerName: string;
  start: string;
  end: string;
  locationKind: BookingLocationKind;
  location?: string | null;
  meetingUrl?: string | null;
  /** Link zum Stornieren (enthält das geheime Token) */
  cancelUrl: string;
  /** Bestätigung per Mail bzw. Einladung unterwegs */
  confirmationSent: boolean;
}

export interface PublicBookingCancelInfo {
  title: string;
  ownerName: string;
  start: string;
  end: string;
  status: 'confirmed' | 'cancelled';
  locationKind: BookingLocationKind;
  location?: string | null;
  meetingUrl?: string | null;
  /** Termin liegt in der Vergangenheit – Stornieren nicht mehr möglich */
  past: boolean;
}

/** Zufallsanteil der Adresse: Kleinbuchstaben und Ziffern */
export const BOOKING_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*-[a-z0-9]{8}$/;
/** Storno-Token (base64url) */
export const BOOKING_TOKEN_RE = /^[\w-]{32,64}$/;

/** Höchstlänge des lesbaren Adressteils einer Buchungsseite */
export const BOOKING_SLUG_NAME_MAX = 60;

/** Lesbarer Teil der Adresse: Kleinbuchstaben, Ziffern, Bindestriche (Umlaute umgeschrieben); leer, wenn nichts übrig bleibt */
export function bookingSlugName(input: string): string {
  return input
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, BOOKING_SLUG_NAME_MAX)
    .replace(/-+$/g, '');
}
