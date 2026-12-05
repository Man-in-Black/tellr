/**
 * Mail-Werkzeuge (Modul "mailtools"): Wiedervorlage, Nachfassen bei ausbleibender Antwort,
 * Mailregeln und Newsletter-Aufräumer – anbieterunabhängig, Zustand in der Tellr-Datenbank.
 */
import type { EmailAddress } from './common';

/* ───────────────────────────── Wiedervorlage ───────────────────────────── */

/** An Nachrichten einer Liste angehängt: pending = geplant (in Ordnerlisten ausgeblendet), woken = fällig geworden */
export interface SnoozeInfo {
  until: string;
  state: 'pending' | 'woken';
}

/** Nachricht, die wiedervorgelegt werden soll */
export interface SnoozeTarget {
  accountId: string;
  folderId: string;
  id: string;
  messageIdHeader?: string;
  threadId?: string;
  subject?: string;
  from?: EmailAddress;
  date?: string;
}

/** Eine Wiedervorlage (Nachricht bzw. ganze Unterhaltung) in der Übersicht */
export interface SnoozedItem {
  groupId: string;
  accountId: string;
  /** Neueste Nachricht der Gruppe (zum Öffnen) */
  folderId: string;
  id: string;
  subject: string;
  from?: EmailAddress;
  date?: string;
  until: string;
  state: 'pending' | 'woken';
  wokenAt?: string | null;
  /** Anzahl Nachrichten (Unterhaltung) */
  count: number;
}

/* ───────────────────────────── Nachfassen ───────────────────────────── */

/** Versandoption „Erinnern, wenn keine Antwort kommt“ (days relativ zum Versand oder fester Zeitpunkt) */
export interface FollowUpOption {
  days?: number;
  at?: string;
  /** Bei Fälligkeit zusätzlich eine Tellr-Aufgabe in der Liste „E-Mail“ anlegen */
  task?: boolean;
}

export type FollowUpStatus = 'pending' | 'due' | 'done';

export interface FollowUp {
  id: string;
  accountId: string;
  subject: string;
  to: EmailAddress[];
  sentAt: string;
  dueAt: string;
  status: FollowUpStatus;
  /** reply = Antwort eingegangen, manual = von Hand erledigt */
  doneReason?: 'reply' | 'manual' | null;
  /** Gesendete Nachricht (sobald im Ordner „Gesendet“ gefunden) */
  folderId?: string | null;
  messageId?: string | null;
  task: boolean;
  taskId?: string | null;
}

/** Nachfassen an einer bereits gesendeten Nachricht setzen */
export interface FollowUpForMessage {
  accountId: string;
  folderId: string;
  id: string;
  messageIdHeader?: string;
  threadId?: string;
  subject?: string;
  to?: EmailAddress[];
  cc?: EmailAddress[];
  date?: string;
  dueAt: string;
  task?: boolean;
}

/* ───────────────────────────── Regeln ───────────────────────────── */

export type MailRuleField = 'from' | 'to' | 'subject' | 'hasAttachment' | 'account';

export interface MailRuleCondition {
  field: MailRuleField;
  /** Text (enthält, ohne Groß-/Kleinschreibung) bzw. Konto-ID; bei hasAttachment leer */
  value?: string;
}

export type MailRuleAction =
  | { type: 'move'; accountId: string; folderId: string; folderName?: string }
  | { type: 'markRead' }
  | { type: 'flag' }
  | { type: 'task' }
  | { type: 'notify' }
  | { type: 'silence' };

export type MailRuleActionType = MailRuleAction['type'];

export interface MailRule {
  id: string;
  name: string;
  enabled: boolean;
  /** true = alle Bedingungen müssen zutreffen, false = eine genügt */
  matchAll: boolean;
  conditions: MailRuleCondition[];
  actions: MailRuleAction[];
  /** Weitere Regeln nicht anwenden */
  stop: boolean;
  sort: number;
  /** Regel gilt nur für dieses Konto (null = alle Konten) */
  accountId: string | null;
}

export type MailRuleInput = Omit<MailRule, 'id' | 'sort' | 'accountId'> & { accountId?: string | null };

export interface MailRuleApplyResult {
  checked: number;
  matched: number;
  errors: number;
}

export const MAIL_RULE_FIELD_LABELS: Record<MailRuleField, string> = {
  from: 'Absender enthält',
  to: 'Empfänger enthält',
  subject: 'Betreff enthält',
  hasAttachment: 'Hat Anhang',
  account: 'Konto ist',
};

export const MAIL_RULE_ACTION_LABELS: Record<MailRuleActionType, string> = {
  move: 'In Ordner verschieben',
  markRead: 'Als gelesen markieren',
  flag: 'Markieren (Flagge)',
  task: 'Tellr-Aufgabe anlegen',
  notify: 'Benachrichtigen',
  silence: 'Nicht benachrichtigen',
};

export const MAIL_RULE_LIMITS = { rules: 200, conditions: 20, actions: 10, value: 500 } as const;

/* ───────────────────────────── Newsletter ───────────────────────────── */

export interface NewsletterUnsubscribe {
  /** RFC 8058: Abbestellen per POST ohne Bestätigungsseite */
  oneClick: boolean;
  http?: string;
  mailto?: string;
  /** Ziel, an das abbestellt wird: Domain der URL bzw. mailto-Adresse (in der Liste der Absender gesetzt) */
  target?: string;
  /** Passt die (Organisations-)Domain des Ziels zur Absenderdomain? Sonst vor dem Abbestellen nachfragen */
  sameOrg?: boolean;
}

export interface NewsletterSender {
  accountId: string;
  address: string;
  name?: string;
  count: number;
  lastDate: string;
  /** Nachrichten des Absenders im durchsuchten Zeitraum (zum Archivieren/Löschen) */
  refs: { folderId: string; id: string }[];
  unsubscribe: NewsletterUnsubscribe | null;
  unsubscribedAt?: string | null;
}

export interface NewsletterScan {
  senders: NewsletterSender[];
  scanned: number;
  weeks: number;
  errors: { accountId: string; message: string }[];
}

export interface UnsubscribeResult {
  method: 'one-click' | 'mailto' | 'link';
  /** Ziel der Abmeldung (Domain der URL bzw. mailto-Adresse) */
  target: string;
  /** Bei „link“: Seite zum Abbestellen (im Browser öffnen) */
  url?: string;
}
