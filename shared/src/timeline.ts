/* ───────────────────────────── Kontakt-Zeitstrahl ───────────────────────────── */

/**
 * Freemail-Domains: dort teilen sich fremde Personen eine Domain – für die Zuordnung zu einer Firma
 * (Zeitstrahl „Firma“, Leads, Kunden) taugen sie nicht.
 */
export const FREEMAIL_DOMAINS = [
  'gmail.com', 'googlemail.com', 'gmx.de', 'gmx.net', 'gmx.at', 'gmx.ch', 'web.de', 't-online.de', 'outlook.com', 'outlook.de',
  'hotmail.com', 'hotmail.de', 'live.com', 'live.de', 'msn.com', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'aol.de', 'freenet.de', 'mail.de', 'posteo.de', 'posteo.net', 'mailbox.org', 'protonmail.com', 'proton.me',
  'arcor.de', 'online.de', 'vodafone.de', 'email.de', 'kabelmail.de',
] as const;

/** Art eines Eintrags (bestimmt Symbol und Filter) */
export type TimelineItemType = 'mail' | 'event' | 'call' | 'task' | 'note' | 'archive' | 'document' | 'time' | 'case' | 'recording' | 'alert' | 'remote' | 'other';

export const TIMELINE_TYPE_LABELS: Record<TimelineItemType, string> = {
  mail: 'E-Mails',
  event: 'Termine',
  call: 'Anrufe',
  task: 'Aufgaben',
  note: 'Notizen',
  archive: 'Archiv',
  document: 'Dokumente',
  time: 'Zeiten',
  case: 'Vorgänge',
  recording: 'Aufnahmen',
  alert: 'Monitoring',
  remote: 'Fernwartung',
  other: 'Sonstiges',
};

/** Ein Berührungspunkt mit einer Person bzw. Firma */
export interface TimelineItem {
  /** Eindeutig innerhalb der Quelle */
  id: string;
  /** ID der Quelle (z. B. "mail", "calendar", "calls") */
  source: string;
  type: TimelineItemType;
  /** Zeitpunkt (ISO); bei ganztägigen Terminen YYYY-MM-DD */
  at: string;
  end?: string | null;
  title: string;
  subtitle?: string | null;
  /** Richtung bei Mails und Anrufen */
  direction?: 'in' | 'out' | 'missed' | null;
  /** Noch offen (Aufgabe, Vorgang) */
  open?: boolean;
  /** Kurze Kennzeichnung, z. B. Status */
  badge?: string | null;
  /** Ziel: Pfad in Tellr („/…“) oder externe https-Adresse */
  link?: string | null;
}

/** Ergebnis einer Quelle (Fehler einzelner Quellen brechen den Zeitstrahl nicht ab) */
export interface TimelineSourceInfo {
  id: string;
  label: string;
  type: TimelineItemType;
  ok: boolean;
  /** Zeitlimit überschritten */
  timedOut?: boolean;
  error?: string | null;
  count: number;
  ms: number;
}

export type TimelineMode = 'person' | 'company';

/** Anfrage an POST /api/timeline/query */
export interface TimelineRequest {
  mode: TimelineMode;
  emails?: string[];
  phones?: string[];
  name?: string | null;
  company?: string | null;
  /** Firmen-Domain direkt (Firmenseite) */
  domain?: string | null;
  /** Nur diese Quellen (IDs); sonst alle */
  sources?: string[];
  /** Zeitraum (ISO), Standard: ein Jahr zurück bis ein halbes Jahr voraus */
  from?: string;
  to?: string;
  /** Höchstzahl Einträge je Quelle */
  limit?: number;
  /** Zeitlimit je Quelle in ms (z. B. kürzer im Anruf-Popup) */
  timeoutMs?: number;
}

/** Wer bzw. was abgefragt wurde – ergänzt aus den Kontakten des Benutzers */
export interface TimelineSubject {
  mode: TimelineMode;
  name: string | null;
  company: string | null;
  emails: string[];
  phones: string[];
  /** Firmen-Domain (kein Freemailer, nicht die eigene) */
  domain: string | null;
  /** Firmenansicht möglich (Domain oder Firmenname bekannt) */
  companyAvailable: boolean;
}

export interface TimelineResult {
  subject: TimelineSubject;
  /** Neueste (bzw. künftige) zuerst */
  items: TimelineItem[];
  sources: TimelineSourceInfo[];
}
