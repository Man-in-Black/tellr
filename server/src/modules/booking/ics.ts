/**
 * Texte der Terminbuchung: iCalendar-Datei (METHOD:REQUEST bzw. CANCEL) und Bestätigungs-/Absagemails.
 * Alle Angaben der Besucher werden escaped (HTML) bzw. als iCalendar-Text kodiert – nie roh eingesetzt.
 */
import type { BookingLocationKind } from '@tellr/shared';
import { BOOKING_LOCATION_LABELS } from '@tellr/shared';

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** iCalendar-TEXT (RFC 5545 3.3.11) */
const icsText = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** Zeilen auf 75 Oktette falten (ohne UTF-8-Zeichen zu zerteilen) */
function fold(line: string): string {
  const out: string[] = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

const icsDate = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** Nur einfache Adressen in mailto: (sonst Zeichen, die die Zeile aufbrechen könnten) */
const safeMail = (a: string) => (/^[^\s<>"',;:\\]+@[^\s<>"',;:\\]+$/.test(a) ? a : 'invalid@invalid');

export interface IcsData {
  uid: string;
  method: 'REQUEST' | 'CANCEL';
  sequence: number;
  start: string;
  end: string;
  summary: string;
  description: string;
  location?: string | null;
  url?: string | null;
  organizer: { name: string; email: string };
  attendee: { name: string; email: string };
}

export function buildIcs(d: IcsData): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tellr//Terminbuchung//DE',
    'CALSCALE:GREGORIAN',
    `METHOD:${d.method}`,
    'BEGIN:VEVENT',
    `UID:${icsText(d.uid)}`,
    `DTSTAMP:${icsDate(new Date().toISOString())}`,
    `DTSTART:${icsDate(d.start)}`,
    `DTEND:${icsDate(d.end)}`,
    `SEQUENCE:${d.sequence}`,
    `SUMMARY:${icsText(d.summary)}`,
    `DESCRIPTION:${icsText(d.description)}`,
    ...(d.location ? [`LOCATION:${icsText(d.location)}`] : []),
    ...(d.url && /^https?:\/\//i.test(d.url) ? [`URL:${icsText(d.url)}`] : []),
    `ORGANIZER;CN="${d.organizer.name.replace(/["\\\r\n]/g, '')}":mailto:${safeMail(d.organizer.email)}`,
    `ATTENDEE;CN="${d.attendee.name.replace(/["\\\r\n]/g, '')}";ROLE=REQ-PARTICIPANT;PARTSTAT=${d.method === 'CANCEL' ? 'DECLINED' : 'ACCEPTED'};RSVP=FALSE:mailto:${safeMail(d.attendee.email)}`,
    `STATUS:${d.method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

/** „Donnerstag, 10. Dezember 2026, 14:00–14:30 Uhr (Europe/Berlin)“ */
export function formatRange(start: string, end: string, tz: string): string {
  const day = new Intl.DateTimeFormat('de-DE', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(start));
  const t = (iso: string) => new Intl.DateTimeFormat('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));
  return `${day}, ${t(start)}–${t(end)} Uhr (${tz})`;
}

export interface MailData {
  kind: 'confirmed' | 'cancelled';
  title: string;
  ownerName: string;
  visitorName: string;
  start: string;
  end: string;
  timeZone: string;
  locationKind: BookingLocationKind;
  location?: string | null;
  meetingUrl?: string | null;
  cancelUrl?: string | null;
  /** Wer storniert hat (nur bei kind = cancelled) */
  cancelledBy?: 'visitor' | 'owner';
}

export function buildMail(d: MailData): { subject: string; html: string; text: string } {
  const when = formatRange(d.start, d.end, d.timeZone);
  // Telefon: „Telefon: <Nummer>“ steht schon im Ort; Online-Links folgen unten als „Teilnehmen“
  const label = BOOKING_LOCATION_LABELS[d.locationKind];
  const where = !d.location ? label : d.locationKind === 'phone' ? d.location : d.locationKind === 'inperson' ? `${label}: ${d.location}` : label;
  const meeting = d.meetingUrl && /^https?:\/\//i.test(d.meetingUrl) ? d.meetingUrl : null;
  const cancel = d.cancelUrl && /^https?:\/\//i.test(d.cancelUrl) ? d.cancelUrl : null;
  if (d.kind === 'cancelled') {
    const subject = `Abgesagt: ${d.title} mit ${d.ownerName}`;
    const intro = d.cancelledBy === 'owner' ? `${d.ownerName} hat den Termin leider abgesagt.` : 'Ihr Termin wurde wie gewünscht storniert.';
    const text = [`Hallo ${d.visitorName},`, '', intro, '', `${d.title}`, when, '', 'Viele Grüße', d.ownerName].join('\n');
    const html = `<p>Hallo ${escapeHtml(d.visitorName)},</p><p>${escapeHtml(intro)}</p><p><b>${escapeHtml(d.title)}</b><br>${escapeHtml(when)}</p><p>Viele Grüße<br>${escapeHtml(d.ownerName)}</p>`;
    return { subject, html, text };
  }
  const subject = `Bestätigt: ${d.title} mit ${d.ownerName}`;
  const text = [
    `Hallo ${d.visitorName},`,
    '',
    `Ihr Termin bei ${d.ownerName} ist gebucht:`,
    '',
    d.title,
    when,
    where,
    ...(meeting ? ['', `Teilnehmen: ${meeting}`] : []),
    ...(d.locationKind === 'tellr' && meeting ? ['Ohne Tellr-Konto einfach den Link öffnen und den Namen eingeben – Sie werden dann zugelassen.'] : []),
    ...(cancel ? ['', `Termin absagen: ${cancel}`] : []),
    '',
    'Die angehängte Kalenderdatei können Sie in Ihren Kalender übernehmen.',
    '',
    'Viele Grüße',
    d.ownerName,
  ].join('\n');
  const html = [
    `<p>Hallo ${escapeHtml(d.visitorName)},</p>`,
    `<p>Ihr Termin bei ${escapeHtml(d.ownerName)} ist gebucht:</p>`,
    `<p><b>${escapeHtml(d.title)}</b><br>${escapeHtml(when)}<br>${escapeHtml(where)}</p>`,
    meeting
      ? `<p><a href="${escapeHtml(meeting)}">Jetzt teilnehmen</a>${d.locationKind === 'tellr' ? '<br>Ohne Tellr-Konto einfach den Link öffnen und den Namen eingeben – Sie werden dann zugelassen.' : ''}</p>`
      : '',
    cancel ? `<p><a href="${escapeHtml(cancel)}">Termin absagen</a></p>` : '',
    '<p>Die angehängte Kalenderdatei können Sie in Ihren Kalender übernehmen.</p>',
    `<p>Viele Grüße<br>${escapeHtml(d.ownerName)}</p>`,
  ].join('');
  return { subject, html, text };
}
