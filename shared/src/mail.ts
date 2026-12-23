import type { EmailAddress } from './common';
import type { TriageInfo } from './triage';
import type { TeamInboxInfo } from './teaminbox';
import type { FollowUpOption, SnoozeInfo } from './mailtools';

export type FolderRole = 'inbox' | 'sent' | 'drafts' | 'trash' | 'junk' | 'archive' | 'outbox' | 'other';

/** Postfach innerhalb eines Kontos (primär oder freigegeben). */
export interface Mailbox {
  id: string;
  name: string;
  address: string;
  shared: boolean;
}

export interface MailFolder {
  /** Opake, providerspezifische ID (kann das Postfach kodieren) */
  id: string;
  name: string;
  /** Vollständiger Pfad, z. B. "INBOX/Projekte" */
  path?: string;
  parentId?: string | null;
  role: FolderRole;
  unread?: number;
  total?: number;
  /** Zu welchem Postfach der Ordner gehört (für freigegebene Postfächer) */
  mailboxId?: string;
  /** false = reiner Container (IMAP \Noselect) */
  selectable?: boolean;
}

export interface FolderListResult {
  mailboxes: Mailbox[];
  folders: MailFolder[];
}

export type Importance = 'low' | 'normal' | 'high';

export type SmimeKind = 'signed' | 'encrypted';

export interface MessageSummary {
  id: string;
  accountId: string;
  folderId: string;
  threadId?: string;
  subject: string;
  from?: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  /** ISO-8601 */
  date: string;
  preview?: string;
  seen: boolean;
  flagged: boolean;
  answered?: boolean;
  hasAttachments: boolean;
  /** S/MIME laut MIME-Struktur (ohne Prüfung der Signatur; die erfolgt erst beim Öffnen) */
  smime?: SmimeKind;
  importance?: Importance;
  categories?: string[];
  size?: number;
  /** RFC5322 Message-ID inkl. <> (für Konversationen ohne Provider-Thread-ID) */
  messageIdHeader?: string;
  inReplyTo?: string;
  /** Nur bei Treffern aus dem Suchindex: hervorgehobene Stellen (Marker HIGHLIGHT_START/END) */
  highlight?: { subject?: string; snippet?: string };
  /** KI-Triage (Priorität/Kategorie), falls eingeordnet */
  triage?: TriageInfo;
  /** Team-Posteingang: Zuweisung/Status, falls die Nachricht in einem Team-Postfach liegt */
  team?: TeamInboxInfo;
  /** Wiedervorlage (Modul mailtools): geplant bzw. fällig geworden */
  snooze?: SnoozeInfo;
}

/** Marker für Hervorhebungen in Suchtreffern (Unicode Private Use, kollidiert nicht mit Mailtext) */
export const HIGHLIGHT_START = '\uE000';
export const HIGHLIGHT_END = '\uE001';

/** Ausgangspunkt, um eine Unterhaltung ordnerübergreifend (Gesendet, Archiv, Papierkorb …) zu laden */
export interface ThreadQuery {
  folderId: string;
  messageId: string;
  threadId?: string;
  /** Bekannte RFC5322-Message-IDs der Unterhaltung (für Anbieter ohne Thread-ID, z. B. IMAP) */
  messageIds?: string[];
}

export interface ThreadResult {
  items: MessageSummary[];
  /** false = Anbieter kann Unterhaltungen nicht ordnerübergreifend laden */
  supported: boolean;
}

export interface AttachmentInfo {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  inline?: boolean;
  /** Content-ID ohne spitze Klammern (für cid:-Referenzen im HTML) */
  contentId?: string;
}

export interface SecurityInfo {
  signed?: boolean;
  signatureValid?: boolean;
  /** false: Signatur intakt, aber Zertifikatskette nicht vertrauenswürdig (unbekannte CA, abgelaufen, …) */
  trusted?: boolean;
  /** Nur ein Teil der Nachricht ist signiert (Inline-PGP mit weiterem Text oder Anhängen) */
  partial?: boolean;
  signer?: string;
  signerCertSubject?: string;
  encrypted?: boolean;
  decrypted?: boolean;
  error?: string;
  /** Verfahren (fehlt = S/MIME) – Antworten verschlüsseln dann mit demselben */
  scheme?: 'smime' | 'pgp';
}

export interface InviteInfo {
  method?: string;
  uid?: string;
  summary?: string;
  start?: string;
  end?: string;
  location?: string;
  organizer?: EmailAddress;
  /** Eigene Antwort, soweit bekannt (Exchange: aus dem Kalender; iCalendar: unbekannt) */
  myResponse?: 'none' | 'accepted' | 'tentative' | 'declined' | 'organizer';
  /** Zusagen/Absagen direkt aus der Mail möglich */
  canRespond?: boolean;
}

export interface MessageDetail extends MessageSummary {
  bcc?: EmailAddress[];
  replyTo?: EmailAddress[];
  html?: string;
  text?: string;
  attachments: AttachmentInfo[];
  references?: string[];
  headers?: Record<string, string>;
  security?: SecurityInfo;
  listUnsubscribe?: string;
  invite?: InviteInfo;
}

export interface OutgoingAttachment {
  filename: string;
  contentType?: string;
  /** Vorher über POST /api/uploads hochgeladene Datei */
  uploadId?: string;
  contentBase64?: string;
  inline?: boolean;
  contentId?: string;
}

/** Vom Client übergebene Nachricht zum Senden oder als Entwurf. */
export interface OutgoingMessage {
  identityId?: string;
  from: EmailAddress;
  to: EmailAddress[];
  cc?: EmailAddress[];
  bcc?: EmailAddress[];
  replyTo?: EmailAddress[];
  subject: string;
  html?: string;
  text?: string;
  attachments?: OutgoingAttachment[];
  inReplyTo?: string;
  references?: string[];
  /** Bezug auf eine Originalnachricht (Antwort/Weiterleitung) */
  reference?: { folderId: string; messageId: string; type: 'reply' | 'replyAll' | 'forward' };
  importance?: Importance;
  requestReadReceipt?: boolean;
  smime?: { sign?: boolean; encrypt?: boolean };
  /** OpenPGP (PGP/MIME): signieren und/oder verschlüsseln – nicht zusammen mit S/MIME */
  pgp?: { sign?: boolean; encrypt?: boolean };
  /** Zeitversetztes Senden (ISO). Leer = sofort (bzw. nach Undo-Verzögerung) */
  sendAt?: string | null;
  /** Bestehender Entwurf, der nach dem Senden gelöscht/ersetzt wird */
  draftId?: string;
  draftFolderId?: string;
  /**
   * Nur für den Client: Inhalt stammt aus einer verschlüsselten Nachricht. Der Server wertet das
   * Feld nicht aus, speichert es bei geplantem Versand aber mit und gibt es beim Abbrechen zurück –
   * so bleibt der EFAIL-Schutz nach „Rückgängig“ bzw. dem Zurückholen eines geplanten Versands erhalten.
   */
  encryptedSource?: boolean;
  /**
   * Nur für den Client (wie encryptedSource): Postfach, aus dem zitierter bzw. übernommener Inhalt stammt – nach
   * „Rückgängig“ entscheidet es weiter mit, welcher KI-Server den Text sehen darf.
   */
  sourceAccountId?: string;
  /** Nachfassen (Modul mailtools): erinnern, wenn bis dahin keine Antwort kommt */
  followUp?: FollowUpOption | null;
}

export interface MessageListQuery {
  folderId: string;
  cursor?: string;
  limit?: number;
  search?: string;
  unreadOnly?: boolean;
  flaggedOnly?: boolean;
}

export interface FlagUpdate {
  seen?: boolean;
  flagged?: boolean;
}

export interface OutOfOfficeSettings {
  enabled: boolean;
  /** Antwort für interne Absender (bzw. alle, falls nicht unterschieden) */
  internalReply?: string;
  externalReply?: string;
  start?: string | null;
  end?: string | null;
}

/* ───────────── Posteingangsregeln im Postfach (Exchange / Microsoft 365) ───────────── */

export type ServerRuleImportance = 'low' | 'normal' | 'high';

/** Textlisten unter den Bedingungen – einer der Werte genügt */
export type ServerRuleListField =
  | 'fromAddresses'
  | 'senderContains'
  | 'sentToAddresses'
  | 'recipientContains'
  | 'subjectContains'
  | 'bodyContains'
  | 'bodyOrSubjectContains'
  | 'headerContains';

/** Ja/Nein-Bedingungen */
export type ServerRuleFlagField = 'hasAttachments' | 'sentToMe' | 'sentOnlyToMe' | 'sentCcMe' | 'sentToOrCcMe' | 'notSentToMe';

/**
 * Bedingungen bzw. Ausnahmen einer Postfachregel (Feldnamen wie Microsoft Graph). Innerhalb eines Feldes genügt
 * einer der Werte, alle gesetzten Felder müssen zutreffen.
 */
export type ServerRulePredicates = { [K in ServerRuleListField]?: string[] } & { [K in ServerRuleFlagField]?: boolean } & {
  importance?: ServerRuleImportance;
};

export type ServerRuleRecipientAction = 'forwardTo' | 'forwardAsAttachmentTo' | 'redirectTo';

export interface ServerRuleActions {
  /** Tellr-Ordner-ID (Ordner im selben Postfach) */
  moveToFolder?: string;
  copyToFolder?: string;
  /** In „Gelöschte Elemente“ verschieben */
  delete?: boolean;
  markAsRead?: boolean;
  markImportance?: ServerRuleImportance;
  assignCategories?: string[];
  forwardTo?: string[];
  forwardAsAttachmentTo?: string[];
  redirectTo?: string[];
  stopProcessingRules?: boolean;
}

export type ServerRuleActionType = Exclude<keyof ServerRuleActions, 'stopProcessingRules'>;

export interface ServerMailRule {
  id: string;
  name: string;
  enabled: boolean;
  /** Reihenfolge beim Anbieter (kleiner = früher) */
  sequence: number;
  conditions: ServerRulePredicates;
  exceptions: ServerRulePredicates;
  actions: ServerRuleActions;
  /** Teile, die Tellr nicht bearbeiten kann (Beschreibung) – sie bleiben beim Speichern unverändert erhalten */
  other: string[];
  /** Vom Anbieter gesperrt (z. B. nur im Outlook-Client ausführbare Regel) */
  readOnly: boolean;
  /** Der Anbieter meldet einen Fehler in der Regel (z. B. Zielordner gelöscht) */
  hasError: boolean;
}

export interface ServerMailRuleInput {
  name: string;
  enabled: boolean;
  conditions: ServerRulePredicates;
  exceptions: ServerRulePredicates;
  actions: ServerRuleActions;
}

export interface ServerRuleMailbox {
  /** 'me' oder Adresse des freigegebenen Postfachs */
  id: string;
  name: string;
  address: string;
  shared: boolean;
  rules: ServerMailRule[];
  /** Regeln nicht abrufbar (z. B. keine Berechtigung beim Anbieter) */
  error?: string;
}

export const SERVER_RULE_LIST_LABELS: Record<ServerRuleListField, string> = {
  fromAddresses: 'Absender ist',
  senderContains: 'Absender enthält',
  sentToAddresses: 'Gesendet an',
  recipientContains: 'Empfänger enthält',
  subjectContains: 'Betreff enthält',
  bodyContains: 'Text enthält',
  bodyOrSubjectContains: 'Betreff oder Text enthält',
  headerContains: 'Kopfzeilen enthalten',
};

export const SERVER_RULE_FLAG_LABELS: Record<ServerRuleFlagField, string> = {
  hasAttachments: 'Hat Anhang',
  sentToMe: 'An mich gesendet',
  sentOnlyToMe: 'Nur an mich gesendet',
  sentCcMe: 'Ich stehe in Cc',
  sentToOrCcMe: 'Ich stehe in An oder Cc',
  notSentToMe: 'Nicht an mich gesendet',
};

export const SERVER_RULE_IMPORTANCE_LABELS: Record<ServerRuleImportance, string> = { low: 'niedrig', normal: 'normal', high: 'hoch' };

export const SERVER_RULE_ACTION_LABELS: Record<ServerRuleActionType, string> = {
  moveToFolder: 'In Ordner verschieben',
  copyToFolder: 'In Ordner kopieren',
  delete: 'Löschen',
  markAsRead: 'Als gelesen markieren',
  markImportance: 'Wichtigkeit setzen',
  assignCategories: 'Kategorien zuweisen',
  forwardTo: 'Weiterleiten an',
  forwardAsAttachmentTo: 'Als Anlage weiterleiten an',
  redirectTo: 'Umleiten an',
};

/** Felder mit E-Mail-Adressen (statt freiem Text) */
export const SERVER_RULE_ADDRESS_FIELDS: readonly string[] = ['fromAddresses', 'sentToAddresses', 'forwardTo', 'forwardAsAttachmentTo', 'redirectTo'];

export const SERVER_RULE_LIMITS = { values: 50, value: 255, name: 255 } as const;

export interface SendResult {
  status: 'sent' | 'scheduled';
  /** Job-ID bei verzögertem Versand (Undo / Später senden) */
  jobId?: string;
  sendAt?: string;
}

export interface ScheduledSend {
  id: string;
  accountId: string;
  subject: string;
  to: EmailAddress[];
  sendAt: string;
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'cancelled';
  error?: string | null;
}

export interface UploadInfo {
  id: string;
  filename: string;
  contentType: string;
  size: number;
}
