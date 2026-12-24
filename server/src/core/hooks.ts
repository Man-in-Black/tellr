import type { AddressSuggestion, AutomationAction, AutomationActionKind, AutomationTriggerKind, CalendarEvent, Capability, Contact, MessageDetail, MessageSummary, OutgoingMessage, ServerEvent, TimelineItem, TimelineItemType, TimelineMode } from '@tellr/shared';
import { moduleAllowed } from './module-access.js';
import type { BinaryContent, MailProvider, TasksProvider } from './providers.js';

export interface MessageViewContext {
  userId: string;
  accountId: string;
  folderId: string;
  mail: MailProvider;
}

/** Verändert/ergänzt eine Nachricht vor der Anzeige (z. B. S/MIME entschlüsseln). */
export type MessageViewHook = (ctx: MessageViewContext, msg: MessageDetail) => Promise<MessageDetail>;

/** Transformiert die fertige MIME-Nachricht vor dem Versand (z. B. S/MIME signieren). */
export interface RawSendTransformer {
  id: string;
  /** Muss für diese Nachricht über MIME gesendet werden? */
  applies(msg: OutgoingMessage): boolean;
  /** Reihenfolge: niedriger = früher (Signieren vor Verschlüsseln) */
  order: number;
  transform(ctx: { userId: string; accountId: string; message: OutgoingMessage }, raw: Buffer): Promise<Buffer>;
}

export type AfterSendHook = (ctx: { userId: string; accountId: string; message: OutgoingMessage }) => void | Promise<void>;

/**
 * Steuert die Benachrichtigung über neue Mails (z. B. Mailregeln): suppress = für diese Nachricht nicht
 * benachrichtigen, force = auch dann benachrichtigen, wenn das Konto keine Benachrichtigungen zeigt.
 * Optional – Aufrufer ohne Benachrichtigung lassen es weg.
 */
export interface NewMailNotifyControl {
  suppress(messageId: string): void;
  force(messageId: string): void;
}

export type NewMailHook = (ctx: {
  userId: string;
  accountId: string;
  folderId: string;
  messages: MessageSummary[];
  notify?: NewMailNotifyControl;
}) => void | Promise<void>;

/**
 * Ergänzt Nachrichten einer Liste (Ordner, gemeinsamer Posteingang, Suche) vor der
 * Auslieferung, z. B. um die KI-Triage. accountId/folderId sind Vorgaben für
 * Einträge, bei denen der Provider sie nicht setzt. kind: Art der Liste (Ordner,
 * gemeinsamer Posteingang, Suche, Unterhaltung) – z. B. blendet die Wiedervorlage
 * nur in Ordnerlisten und im gemeinsamen Posteingang aus.
 */
export type MessageListKind = 'folder' | 'unified' | 'search' | 'thread';

export type MessageListHook = (
  ctx: { userId: string; accountId?: string; folderId?: string; kind?: MessageListKind },
  items: MessageSummary[],
) => MessageSummary[] | Promise<MessageSummary[]>;

/** Liefert Anhänge mit modul-eigenen IDs (z. B. "smime:…"), sonst undefined. */
export type AttachmentResolver = (
  ctx: MessageViewContext,
  messageId: string,
  attachmentId: string,
) => Promise<BinaryContent | undefined>;

/** Volltext-Suchindex (vom Modul "search" bereitgestellt) */
export interface SearchIndexHook {
  /** Konten des Benutzers, deren Index vollständig aufgebaut ist */
  readyAccounts(userId: string): Promise<Set<string>>;
  search(
    userId: string,
    opts: { q: string; accountIds: string[]; folderId?: string; limit: number; offset: number; timeZone?: string },
  ): Promise<{ items: MessageSummary[]; total: number; processingTimeMs: number }>;
  /** Suchbefehle (from:, is:unread …) entfernen – für Anbieter ohne Index */
  plainText(q: string): string;
  /** Live-Treffer nach den Suchbefehlen filtern; `ignored` = ohne Index nicht prüfbare Befehle */
  filterLive(q: string, items: MessageSummary[], timeZone?: string): { items: MessageSummary[]; ignored: string[] };
}

/** ID des einzigen Adressbuchs einer Kontaktquelle */
export const SOURCE_BOOK_ID = 'contacts';

/**
 * Zusätzliche Kontaktquelle ohne Mailkonto (z. B. ein CRM), nur lesend.
 * Erscheint als ein schreibgeschütztes Adressbuch unter der Pseudo-Konto-ID `id`.
 */
export interface ContactSource {
  /** Pseudo-Konto-ID; darf mit keiner echten Konto-ID kollidieren */
  id: string;
  /** Name der Quelle (Gruppenüberschrift, Beschriftung der Vorschläge) */
  name: string;
  /** Name des einen Adressbuchs */
  bookName: string;
  color?: string;
  /** Für diesen Benutzer eingerichtet? Sonst taucht die Quelle nicht auf. */
  available(userId: string): boolean;
  /** Alle Kontakte (accountId = id, addressBookId = SOURCE_BOOK_ID) */
  listContacts(userId: string): Promise<Contact[]>;
  suggest?(userId: string, query: string, limit: number): Promise<AddressSuggestion[]>;
}

/**
 * Zusätzliche Aufgabenquelle ohne Mailkonto (z. B. Tellr-eigene Aufgaben).
 * Erscheint mit ihren Listen unter der Pseudo-Konto-ID `id` auf der Aufgabenseite.
 */
export interface TaskSource {
  /** Pseudo-Konto-ID; darf mit keiner echten Konto-ID kollidieren */
  id: string;
  /** Name der Quelle (Gruppenüberschrift) */
  name: string;
  color?: string;
  /** Listen lassen sich in Tellr anlegen/umbenennen/löschen */
  manageable?: boolean;
  /** Für diesen Benutzer verfügbar? Sonst taucht die Quelle nicht auf. */
  available(userId: string): boolean;
  /** Aufgaben-Provider für diesen Benutzer */
  provider(userId: string): TasksProvider;
}

/** Treffer einer Wissensquelle (z. B. Wiki-Seite, Notiz, Termin) für den KI-Chat */
export interface KnowledgeHit {
  title: string;
  /** Link: intern als Pfad der Oberfläche (beginnt mit „/“, z. B. „/notes?id=…“) oder extern (http/https) */
  url: string;
  /** Fundort bzw. Zusatzangaben, z. B. „Buch › Kapitel“ oder „Mo, 08.12. 10:00 · Raum 2“ */
  location?: string;
  /** Inhalt (reiner Text, bereits gekürzt) */
  text: string;
  /** Datum des Treffers (ISO) – Termin, Nachricht, Aufgabe … */
  date?: string;
  /** Vorgang (Ticket, Lead …) noch offen? false = erledigt, geschlossen oder in Review; fehlt = keine Angabe */
  open?: boolean;
}

/** Zeitraum (ISO-Zeitpunkte, Ende exklusiv) */
export interface KnowledgeRange {
  start: string;
  end: string;
}

export interface KnowledgeSearchOptions {
  /** Höchstzahl Treffer (Quellen mit Zeitraum dürfen bei einer reinen Zeitraum-Abfrage mehr liefern) */
  limit: number;
  signal?: AbortSignal;
  /** Vom Modell erkannter Zeitraum der Frage („nächste Woche“) – vor allem für Kalender und Aufgaben */
  range?: KnowledgeRange;
  /** Zeitzone des Benutzers (IANA) für Datumsangaben */
  timeZone: string;
  /**
   * Nur Daten dieser Konten (Postfächer) verwenden – die übrigen sind einem anderen KI-Server zugeordnet.
   * Fehlt = alle Konten. Quellen ohne Kontobezug (Wiki, Notizen …) ignorieren das.
   */
  allowedAccounts?: ReadonlySet<string>;
}

/**
 * Wissensquelle für „Frag Tellr“ im KI-Chat und für Antwortvorschläge (z. B. BookStack, Notizen, Team-Chat,
 * Aufgaben, Kalender). Jedes Modul registriert seine Quelle selbst in `init()`; die Oberfläche baut daraus die
 * Schalter. `search` darf nur Daten liefern, die der Benutzer selbst sehen darf.
 */
export interface KnowledgeSource {
  /** Eindeutige ID (Schalter, gespeicherte Auswahl) */
  id: string;
  /** Anzeigename, z. B. „Wiki“ oder „Notizen“ */
  name: string;
  /** Symbol für den Schalter (Kebab-Case wie in lucide, z. B. 'book-open', 'sticky-note', 'calendar') */
  icon?: string;
  /** Was steht in der Quelle? (für das Sprachmodell und als Tooltip), z. B. „internes Wiki: Dokumentation, Anleitungen“ */
  description?: string;
  /** Reihenfolge der Schalter (klein = weiter vorn) */
  order?: number;
  /** Quelle arbeitet mit Zeiträumen (Kalender, Aufgaben) – wird auch ohne Stichwörter befragt */
  timeBased?: boolean;
  /**
   * Interne Inhalte (z. B. Team-Chat): für Antwortvorschläge an Externe nie als Vorgabe, nur ausdrücklich je Antwort
   * wählbar; im Prompt als intern gekennzeichnet (nicht wörtlich übernehmen)
   */
  internal?: boolean;
  /** Für diesen Benutzer eingerichtet? */
  available(userId: string): boolean;
  /** query = Stichwörter (kann bei Quellen mit timeBased leer sein) */
  search(userId: string, query: string, opts: KnowledgeSearchOptions): Promise<KnowledgeHit[]>;
}

/** Ein Abschnitt des KI-Wochenrückblicks (z. B. „Erledigte Aufgaben“) */
export interface ReviewSection {
  /** Einträge (werden nummeriert und sind in der Antwort klickbar) */
  hits: KnowledgeHit[];
  /** Kennzahlen als Text, z. B. „Gesamt 32,5 h, davon 28 h abrechenbar“ */
  summary?: string;
  /** Anzahl insgesamt, falls mehr Einträge existieren als geliefert */
  total?: number;
}

/**
 * Beitrag zum KI-Wochenrückblick („Was war diese Woche?“). Module registrieren ihn in `init()`,
 * z. B. die Zeiterfassung ihre Zeiteinträge. Nur eigene Daten des Benutzers liefern.
 */
export interface ReviewSource {
  id: string;
  /** Überschrift des Abschnitts, z. B. „Zeiteinträge“ */
  name: string;
  icon?: string;
  order?: number;
  available(userId: string): boolean;
  /** Quelle lässt sich auf Konten mit dieser Fähigkeit einschränken (Auswahl im Dialog, opts.accounts) */
  accountCapability?: Capability;
  collect(
    userId: string,
    range: KnowledgeRange,
    opts: {
      signal?: AbortSignal;
      timeZone: string;
      limit: number;
      /** Nur diese Konten (leer/fehlt = alle) */
      accounts?: string[];
      /** Wie KnowledgeSearchOptions.allowedAccounts: Konten anderer KI-Server nie verwenden */
      allowedAccounts?: ReadonlySet<string>;
    },
  ): Promise<ReviewSection | null>;
}

/** Anfrage an eine Briefing-Quelle: Teilnehmende eines Termins (ohne eigene Adressen) */
export interface BriefingQuery {
  /** Adressen der externen Teilnehmenden (klein geschrieben) */
  emails: string[];
  /** Domains dieser Adressen (ohne Freemailer und eigene Domain) */
  domains: string[];
  /** Termin-Titel */
  title: string;
  signal: AbortSignal;
}

/** Ein Abschnitt Hintergrundwissen für ein Besprechungs-Briefing */
export interface BriefingSection {
  /** Überschrift, z. B. „Kundendaten: Muster GmbH“ */
  title: string;
  /** Inhalt als Klartext (wird gekürzt) */
  text: string;
  /** Link: intern („/…“) oder extern (http/https) */
  url?: string;
  date?: string;
}

/**
 * Zusätzliche Quelle für das KI-Briefing vor einem Termin – für Wissen, das nicht in den Zeitstrahl
 * passt (z. B. Kundenzustand aus einer Kundenverwaltung). Mails, Notizen … kommen schon über den Zeitstrahl
 * und die Wissensquellen. Nur Daten des angefragten Benutzers liefern.
 */
export interface BriefingSource {
  id: string;
  label: string;
  available?(userId: string): boolean;
  fetch(userId: string, query: BriefingQuery): Promise<BriefingSection[]>;
}

/**
 * Beobachter der anstehenden Termine: Die Terminerinnerungen (Modul notifications) laden regelmäßig die
 * Termine der nächsten Stunden je Benutzer und reichen sie hier weiter – z. B. für Briefings im Vorfeld.
 */
export interface UpcomingEventWatcher {
  id: string;
  /** Braucht dieser Beobachter die Termine des Benutzers? (sonst werden sie seinetwegen nicht geladen) */
  wants(userId: string): boolean;
  onEvents(userId: string, events: CalendarEvent[]): Promise<void>;
}

/**
 * Anfrage an eine Zeitstrahl-Quelle: Person (Adressen, Nummern) oder Firma (Domain). Die Angaben sind
 * bereits normalisiert und aus den Kontakten des Benutzers ergänzt (Adressen klein geschrieben).
 */
export interface TimelineQuery {
  mode: TimelineMode;
  /** Adressen der Person bzw. – bei einer Firma – bekannte Adressen von Kontakten der Firma */
  emails: string[];
  /** Rufnummern (wie eingegeben; Vergleich über `phoneKey` aus core/timeline.ts) */
  phones: string[];
  /** Nur bei einer Firma: Domain (kein Freemailer, nicht die eigene) */
  domain: string | null;
  /**
   * Firmen-Domain auch bei einer Person (aus deren Adressen) – für Quellen, die nur Firmen kennen (z. B. Monitoring
   * auf der Anrufkarte); null, wenn keine zuordenbar ist
   */
  companyDomain: string | null;
  name: string | null;
  company: string | null;
  /** Zeitraum (ISO) */
  from: string;
  to: string;
  /** Höchstzahl Einträge dieser Quelle */
  limit: number;
  /** Wird beim Zeitlimit ausgelöst – Quellen sollen dann abbrechen */
  signal: AbortSignal;
}

/**
 * Quelle für den Kontakt-Zeitstrahl (Mails, Termine, Anrufe, Aufgaben …). Jedes Modul registriert
 * seine Quelle in `init()`. Die Route fragt alle Quellen parallel mit Zeitlimit ab; Fehler einer
 * Quelle werden gemeldet, brechen den Zeitstrahl aber nicht ab. Quellen liefern nur Daten des
 * angefragten Benutzers.
 */
export interface TimelineSource {
  id: string;
  /** Anzeigename, z. B. „E-Mails“ */
  label: string;
  /** Art der Einträge (Symbol, Filter) */
  type: TimelineItemType;
  /** Für diesen Benutzer eingerichtet? Sonst wird die Quelle übersprungen. */
  available?(userId: string): boolean;
  /** `source` setzt die Route */
  fetch(userId: string, query: TimelineQuery): Promise<Omit<TimelineItem, 'source'>[]>;
}

/** Vorschlag für einen Zeiteintrag (Tagesabschluss der Zeiterfassung) */
export interface TimeSuggestionItem {
  /** Eindeutig innerhalb der Quelle */
  id: string;
  /** Anzeige, z. B. Terminbetreff oder „Anruf mit …“ */
  title: string;
  /** Vorschlag für die Beschreibung des Zeiteintrags */
  description: string;
  /** ISO-Zeitstempel */
  begin: string;
  end: string;
  /** Zusatz zur Anzeige, z. B. Rufnummer oder Empfänger */
  hint?: string;
  /**
   * Verknüpfung, die der übernommene Eintrag bekommt (erkennt „schon gebucht“). seriesId: Schlüssel für
   * „gleicher Termin früher“ (z. B. Serie) – das Projekt wird dann vom letzten so verknüpften Eintrag vorgeschlagen.
   */
  link?: { type: string; id: string; label: string; url?: string | null; seriesId?: string };
}

/**
 * Quelle für Vorschläge im Tagesabschluss der Zeiterfassung (Termine, Anrufe, gesendete Mails …).
 * Module tragen sich in `init()` ein; Fehler einer Quelle blenden nur deren Vorschläge aus.
 */
export interface TimeSuggestionSource {
  id: string;
  /** Anzeigename der Quelle, z. B. „Anrufe“ */
  label: string;
  /** Nur auf Wunsch abfragen (Schalter im Tagesabschluss), z. B. gesendete Mails */
  optional?: boolean;
  /** Für diesen Benutzer eingerichtet? */
  available(userId: string): boolean;
  /** Vorschläge mit Beginn in [from, to) */
  suggest(userId: string, range: { from: string; to: string }): Promise<TimeSuggestionItem[]>;
}

/** Ein ausgelöstes Ereignis einer Automation (Platzhalter für Texte: data) */
export interface AutomationEvent {
  trigger: AutomationTriggerKind;
  /** Kurzbeschreibung fürs Protokoll, z. B. Betreff oder Host */
  subject: string;
  /** Platzhalter-Werte, z. B. { subject: 'Server down', from: 'a@b.de' } */
  data: Record<string, string>;
}

/**
 * Aktion einer Automation, die ein anderes Modul ausführt (z. B. Chat-Nachricht, Zammad-Ticket). `run` bekommt die
 * Aktion mit bereits ersetzten Platzhaltern (render) und liefert eine kurze Erfolgsmeldung; Fehler werden geworfen.
 * Ausgeführt wird immer mit den Rechten des Regel-Besitzers.
 */
export interface AutomationActionRunner {
  kind: AutomationActionKind;
  available(userId: string): boolean;
  run(userId: string, action: AutomationAction, ctx: { event: AutomationEvent; render: (template: string) => string }): Promise<string>;
}

/** Liefert das Ereignis für eine Verbindung von dieser Client-IP, ggf. ohne Inhalte gesperrter Module */
export type EventFilter = (event: ServerEvent, ip: string) => ServerEvent;

/** Zentrale Hook-Sammlung – Module registrieren sich in `init()`. */
export class Hooks {
  readonly messageView: MessageViewHook[] = [];
  readonly rawSend: RawSendTransformer[] = [];
  readonly afterSend: AfterSendHook[] = [];
  readonly newMail: NewMailHook[] = [];
  readonly messageList: MessageListHook[] = [];
  readonly attachmentResolvers: AttachmentResolver[] = [];
  readonly contactSources: ContactSource[] = [];
  readonly taskSources: TaskSource[] = [];
  readonly knowledgeSources: KnowledgeSource[] = [];
  readonly timelineSources: TimelineSource[] = [];
  /** Vorschläge für den Tagesabschluss der Zeiterfassung */
  readonly timeSuggestionSources: TimeSuggestionSource[] = [];
  readonly reviewSources: ReviewSource[] = [];
  /** Zusatzwissen für das KI-Briefing vor Terminen */
  readonly briefingSources: BriefingSource[] = [];
  /** Anstehende Termine je Benutzer (aus den Terminerinnerungen) */
  readonly upcomingEventWatchers: UpcomingEventWatcher[] = [];
  /** Aktionen der Automationen, die andere Module beisteuern (Chat, Zammad …) */
  readonly automationActions: AutomationActionRunner[] = [];
  /** Echtzeit-Ereignisse je Verbindung bereinigen (Module mit Netz-Beschränkung, core/module-access.ts) */
  readonly eventFilters: EventFilter[] = [];

  private index: SearchIndexHook | null = null;
  /** Wird vom Suchmodul gesetzt, wenn ein Index verfügbar ist */
  set searchIndex(v: SearchIndexHook | null) {
    this.index = v;
  }
  get searchIndex(): SearchIndexHook | null {
    return moduleAllowed('search') ? this.index : null;
  }

  private claimed = new WeakSet<object>();
  private owners = new Map<string, string>();

  /**
   * Alles, was das Modul in init() eingetragen hat, an seine Netz-Beschränkung binden (core/module-access.ts): Ist es für
   * die laufende Anfrage gesperrt, sind seine Quellen nicht verfügbar und seine Anzeige-Hooks wirkungslos. Versand und
   * Hintergrund-Hooks (rawSend, afterSend, newMail …) bleiben unberührt – eine Mail ginge sonst z. B. unsigniert hinaus.
   */
  claim(moduleId: string) {
    const each = <T extends object>(list: T[], wrap: (item: T) => T) =>
      list.forEach((item, i) => {
        if (this.claimed.has(item)) return;
        const wrapped = wrap(item);
        this.claimed.add(wrapped);
        list[i] = wrapped;
      });
    const source = <T extends { available?(userId: string): boolean }>(item: T): T =>
      new Proxy(item, {
        get: (target, prop) => {
          if (prop === 'available') return (userId: string) => moduleAllowed(moduleId) && (target.available?.(userId) ?? true);
          const v = Reflect.get(target, prop, target) as unknown;
          return typeof v === 'function' ? v.bind(target) : v;
        },
      });
    for (const s of [...this.contactSources, ...this.taskSources]) if (!this.owners.has(s.id)) this.owners.set(s.id, moduleId);
    each(this.contactSources, source);
    each(this.taskSources, source);
    each(this.knowledgeSources, source);
    each(this.timelineSources, source);
    each(this.timeSuggestionSources, source);
    each(this.reviewSources, source);
    each(this.briefingSources, source);
    each(this.automationActions, source);
    each(this.messageView, (hook) => async (ctx, msg) => (moduleAllowed(moduleId) ? hook(ctx, msg) : msg));
    each(this.messageList, (hook) => (ctx, items) => (moduleAllowed(moduleId) ? hook(ctx, items) : items));
    each(this.attachmentResolvers, (hook) => async (...args) => (moduleAllowed(moduleId) ? hook(...args) : undefined));
  }

  /** Modul hinter einer Pseudo-Konto-ID (Kontakt- bzw. Aufgabenquelle) */
  sourceOwner(accountId: string): string | undefined {
    return this.owners.get(accountId);
  }

  async runMessageView(ctx: MessageViewContext, msg: MessageDetail): Promise<MessageDetail> {
    let result = msg;
    for (const hook of this.messageView) result = await hook(ctx, result);
    return result;
  }

  /** Fehler einzelner Hooks brechen die Liste nicht ab – sie wird dann unverändert geliefert */
  async runMessageList(ctx: Parameters<MessageListHook>[0], items: MessageSummary[]): Promise<MessageSummary[]> {
    let result = items;
    for (const hook of this.messageList) {
      try {
        result = await hook(ctx, result);
      } catch {
        /* Liste trotzdem ausliefern */
      }
    }
    return result;
  }
}
