/**
 * Provider-Schnittstellen. Jedes Konto-Modul (Microsoft, Google, IMAP, DAV, …) liefert
 * für ein Konto Implementierungen dieser Interfaces. Der Kern (Routen, gemeinsamer
 * Posteingang, Benachrichtigungen, S/MIME …) arbeitet ausschließlich gegen diese Interfaces.
 *
 * Alle IDs (Ordner, Nachrichten, Kalender …) sind für den Kern OPAK – der Provider
 * entscheidet über das Format (z. B. "mailbox::folderId" für freigegebene Postfächer).
 */
import type {
  AddressBook,
  AddressSuggestion,
  CalendarEvent,
  CalendarInfo,
  Contact,
  ContactInput,
  EventInput,
  EventResponse,
  FlagUpdate,
  FolderListResult,
  FolderRole,
  MailIdentity,
  MessageDetail,
  MessageListQuery,
  MessageSummary,
  OnlineMeeting,
  OutOfOfficeSettings,
  Paged,
  PersonAvailability,
  ServerMailRule,
  ServerMailRuleInput,
  ServerRuleMailbox,
  ShareLink,
  StorageItem,
  Task,
  TaskInput,
  TaskList,
  ThreadQuery,
  EmailAddress,
  Importance,
} from '@tellr/shared';

export interface BinaryContent {
  filename: string;
  contentType: string;
  data: Buffer;
}

/** Vom Kern aufbereitete Nachricht: Anhänge sind bereits als Buffer geladen. */
export interface ResolvedOutgoingMessage {
  from: EmailAddress;
  to: EmailAddress[];
  cc: EmailAddress[];
  bcc: EmailAddress[];
  replyTo: EmailAddress[];
  subject: string;
  html?: string;
  text?: string;
  attachments: { filename: string; contentType: string; data: Buffer; inline?: boolean; contentId?: string }[];
  inReplyTo?: string;
  references?: string[];
  reference?: { folderId: string; messageId: string; type: 'reply' | 'replyAll' | 'forward' };
  importance?: Importance;
  requestReadReceipt?: boolean;
  /** Identität, mit der gesendet wird (für Shared Mailboxes: mailboxId gesetzt) */
  identity?: MailIdentity;
}

export interface RawSendEnvelope {
  from: string;
  to: string[];
  /** Identität (für Shared Mailboxes bei Graph) */
  identity?: MailIdentity;
}

export interface PollResult {
  /** Neuer Status-Token (Delta-Link, historyId, UIDNEXT …) */
  state: string;
  /** Neue Nachrichten seit dem letzten Status (beim ersten Aufruf leer) */
  newMessages: MessageSummary[];
}

/** Ergebnis von Umbenennen/Verschieben: neue ID des Ordners und alle geänderten IDs */
export interface FolderChangeResult {
  id: string;
  /** Nur beim Umbenennen: der tatsächlich vergebene Name */
  name?: string;
  moved: { from: string; to: string }[];
}

/** Eigenschaften einer Nachricht, die beim Kopieren in ein anderes Postfach erhalten bleiben */
export interface ImportMeta {
  /** Empfangszeit (ISO) */
  date: string;
  seen: boolean;
  flagged: boolean;
  answered?: boolean;
}

export interface MailProvider {
  listFolders(): Promise<FolderListResult>;
  listMessages(query: MessageListQuery): Promise<Paged<MessageSummary>>;
  getMessage(folderId: string, messageId: string): Promise<MessageDetail>;
  /** Komplette RFC822-Quelle (nötig für S/MIME und .eml-Export) */
  getRawMessage(folderId: string, messageId: string): Promise<Buffer>;
  getAttachment(folderId: string, messageId: string, attachmentId: string): Promise<BinaryContent>;

  /** Sendet über die native API (Graph JSON, Gmail, SMTP). */
  send(message: ResolvedOutgoingMessage): Promise<void>;
  /** Sendet eine fertige MIME-Nachricht (für S/MIME). */
  sendRaw(raw: Buffer, envelope: RawSendEnvelope): Promise<void>;
  /** Entwurf speichern/aktualisieren. Liefert neue IDs zurück. */
  saveDraft?(message: ResolvedOutgoingMessage, existing?: { folderId: string; messageId: string }): Promise<{ folderId: string; messageId: string }>;

  updateFlags(folderId: string, messageIds: string[], flags: FlagUpdate): Promise<void>;
  /**
   * Optional: alle ungelesenen Nachrichten eines Ordners als gelesen markieren; liefert deren IDs.
   * Fehlt die Methode, sammelt der Kern die IDs über listMessages({ unreadOnly }) und ruft updateFlags().
   */
  markFolderRead?(folderId: string): Promise<string[]>;
  move(folderId: string, messageIds: string[], targetFolderId: string): Promise<void>;
  /**
   * Optional: Nachrichten direkt beim Anbieter in einen Ordner desselben Kontos kopieren. false = geht so nicht
   * (z. B. anderes Postfach) – dann überträgt der Kern die Nachrichten einzeln über importRaw().
   */
  copy?(folderId: string, messageIds: string[], targetFolderId: string): Promise<boolean>;
  /** Optional: fertige RFC822-Nachricht in einem Ordner ablegen, ohne sie zu senden (Kopieren zwischen Postfächern) */
  importRaw?(targetFolderId: string, raw: Buffer, meta: ImportMeta): Promise<void>;
  /** Standard: in Papierkorb verschieben; permanent = endgültig löschen */
  delete(folderId: string, messageIds: string[], permanent?: boolean): Promise<void>;

  /** Ordner-ID einer Standardrolle (inbox, sent, …) im primären Postfach */
  getSpecialFolderId(role: FolderRole): Promise<string | undefined>;
  /** Optional: Ordner-ID einer Standardrolle in einem weiteren (freigegebenen) Postfach */
  getMailboxFolderId?(mailboxId: string, role: FolderRole): Promise<string | undefined>;
  /**
   * Optional: Adresse des weiteren (freigegebenen) Postfachs, zu dem ein Ordner gehört; null/undefined = primäres
   * Postfach des Kontos (Adresse = Konto-Adresse). Z. B. für den Team-Posteingang.
   */
  mailboxAddressOf?(folderId: string): string | null | undefined;

  /** Ordnerverwaltung (optional) */
  createFolder?(name: string, parentId?: string | null): Promise<{ id: string }>;
  /** `moved` nennt alle Ordner, deren ID sich dadurch geändert hat (IMAP: auch Unterordner) */
  renameFolder?(folderId: string, name: string): Promise<FolderChangeResult>;
  deleteFolder?(folderId: string): Promise<void>;
  /**
   * Ordner samt Unterordnern unter einen anderen hängen (null = oberste Ebene). `moved` nennt alle Ordner,
   * deren ID sich dadurch geändert hat.
   */
  moveFolder?(folderId: string, parentId: string | null): Promise<FolderChangeResult>;

  /**
   * Optional, für den Suchindex: Texte (und Anhangnamen) mehrerer Nachrichten in einem Abruf.
   * Fehlt die Methode, lädt der Index jede Nachricht einzeln über getMessage().
   */
  getMessageTexts?(folderId: string, messageIds: string[]): Promise<Map<string, { text: string; attachments: string[]; encrypted?: boolean }>>;

  /**
   * Optional: alle Nachrichten einer Unterhaltung über alle Ordner hinweg
   * (inkl. Gesendet, Archiv, Papierkorb; ohne Entwürfe).
   */
  getThread?(query: ThreadQuery): Promise<MessageSummary[]>;

  /** Kontoweite Suche (alle Ordner inkl. Unterordnern). Fallback des Kerns: Suche im Posteingang */
  search?(query: string, opts: { cursor?: string; limit: number }): Promise<Paged<MessageSummary>>;

  /** Absenderadressen (inkl. Aliasse und freigegebener Postfächer) */
  listIdentities(): Promise<MailIdentity[]>;

  /**
   * Polling für Benachrichtigungen (Posteingang). Beim ersten Aufruf (state undefined)
   * nur Status ermitteln und leere newMessages liefern.
   */
  pollInbox?(state: string | undefined): Promise<PollResult>;

  /**
   * Optional: Push (IMAP IDLE, …). Ruft onChange bei Änderungen im Posteingang auf.
   * Liefert eine Funktion zum Beenden.
   */
  watchInbox?(onChange: () => void): Promise<() => void>;

  /**
   * Optional: Einladung direkt beantworten (Exchange: über den zugehörigen Kalendertermin).
   * Fehlt die Methode, schickt der Kern eine iTIP-Antwort (METHOD:REPLY) per Mail.
   */
  respondToInvite?(folderId: string, messageId: string, response: EventResponse, comment?: string): Promise<void>;

  getOutOfOffice?(): Promise<OutOfOfficeSettings>;
  setOutOfOffice?(settings: OutOfOfficeSettings): Promise<void>;

  /**
   * Optional: Posteingangsregeln, die beim Anbieter im Postfach liegen (Exchange) – je Postfach
   * (eigenes = 'me', freigegebene per Adresse). Bearbeiten lässt nicht darstellbare Teile unverändert.
   */
  listServerRules?(): Promise<ServerRuleMailbox[]>;
  saveServerRule?(mailboxId: string, ruleId: string | null, input: ServerMailRuleInput): Promise<ServerMailRule>;
  setServerRuleEnabled?(mailboxId: string, ruleId: string, enabled: boolean): Promise<void>;
  /** Neue Reihenfolge (IDs von oben nach unten) */
  reorderServerRules?(mailboxId: string, ids: string[]): Promise<void>;
  deleteServerRule?(mailboxId: string, ruleId: string): Promise<void>;

  /** Ressourcen freigeben (Verbindungen schließen) */
  dispose?(): Promise<void>;
}

export interface CalendarProvider {
  listCalendars(): Promise<CalendarInfo[]>;
  /** Liefert Termine inkl. expandierter Serien-Instanzen im Zeitraum */
  listEvents(calendarId: string, range: { start: string; end: string }): Promise<CalendarEvent[]>;
  createEvent(calendarId: string, input: EventInput): Promise<CalendarEvent>;
  updateEvent(calendarId: string, eventId: string, input: Partial<EventInput>): Promise<CalendarEvent>;
  deleteEvent(calendarId: string, eventId: string): Promise<void>;
  /** Einzelnen Termin laden – bei einer Serien-ID den Serienmaster (Beginn = erster Termin) */
  getEvent?(calendarId: string, eventId: string): Promise<CalendarEvent>;
  respondToEvent?(calendarId: string, eventId: string, response: EventResponse, comment?: string): Promise<void>;
  /**
   * Termine aus dem (Standard-)Kalender einer anderen Person, sofern sie ihn freigegeben hat.
   * null = keine Leseberechtigung bzw. Person unbekannt (dann bleibt Frei/Gebucht).
   */
  listPersonEvents?(address: string, range: { start: string; end: string }): Promise<CalendarEvent[] | null>;
  /**
   * Frei/Gebucht anderer Personen – geht beim Anbieter meist auch ohne Freigabe (innerhalb der Organisation).
   * `timeZone` (IANA) dient als Rückfall für Arbeitszeiten ohne erkennbare Zone.
   */
  getAvailability?(addresses: string[], range: { start: string; end: string }, timeZone: string): Promise<PersonAvailability[]>;
  dispose?(): Promise<void>;
}

export interface ContactsProvider {
  listAddressBooks(): Promise<AddressBook[]>;
  listContacts(addressBookId: string, opts: { search?: string; cursor?: string; limit?: number }): Promise<Paged<Contact>>;
  getContact?(addressBookId: string, contactId: string): Promise<Contact>;
  createContact(addressBookId: string, input: ContactInput): Promise<Contact>;
  updateContact(addressBookId: string, contactId: string, input: ContactInput): Promise<Contact>;
  deleteContact(addressBookId: string, contactId: string): Promise<void>;
  /** Schnelle Adress-Vorschläge (inkl. Firmenverzeichnis, falls verfügbar) */
  suggest?(query: string, limit: number): Promise<AddressSuggestion[]>;
  dispose?(): Promise<void>;
}

export interface TasksProvider {
  listTaskLists(): Promise<TaskList[]>;
  listTasks(listId: string, opts: { showCompleted?: boolean }): Promise<Task[]>;
  createTask(listId: string, input: TaskInput): Promise<Task>;
  updateTask(listId: string, taskId: string, input: TaskInput): Promise<Task>;
  deleteTask(listId: string, taskId: string): Promise<void>;
  dispose?(): Promise<void>;
}

export interface StorageProvider {
  /** folderId undefined/null = Wurzelverzeichnis */
  list(folderId?: string | null): Promise<StorageItem[]>;
  search?(query: string): Promise<StorageItem[]>;
  download(itemId: string): Promise<BinaryContent>;
  upload(folderId: string | null | undefined, filename: string, data: Buffer, contentType: string): Promise<StorageItem>;
  /** Metadaten einer Datei (Name, Größe, Änderungszeit) ohne Inhalt – für den Office-Editor */
  stat?(itemId: string): Promise<StorageItem>;
  /** Inhalt einer bestehenden Datei ersetzen (gleiche ID, kein Duplikat) – für den Office-Editor */
  update?(itemId: string, data: Buffer, contentType: string): Promise<StorageItem>;
  createShareLink?(itemId: string, opts?: { expiresDays?: number; password?: string }): Promise<ShareLink>;
  dispose?(): Promise<void>;
}

export interface MeetingsProvider {
  createMeeting(input: { subject: string; start: string; end: string }): Promise<OnlineMeeting>;
}

export interface ProviderSet {
  mail?: MailProvider;
  calendar?: CalendarProvider;
  contacts?: ContactsProvider;
  tasks?: TasksProvider;
  storage?: StorageProvider;
  meetings?: MeetingsProvider;
}
