import type { AccountTypeInfo } from './accounts';
import type { EmailAddress } from './common';
import type { CalendarEvent, CalendarPerson } from './pim';
import type { MessageSummary } from './mail';
import type { ChatCall, ChatMessage, ChatPresence, ChatRing, ChatUserStatus } from './chat';
import type { TriageInfo } from './triage';
import type { ThreeCxIncomingCall } from './telephony';
import type { MeetCallState } from './meet';
import type { TeamComment, TeamInboxInfo, TeamPresence } from './teaminbox';
import type { FollowUp, SnoozedItem } from './mailtools';

export interface User {
  id: string;
  email: string;
  name: string;
  isAdmin: boolean;
  twoFactorEnabled: boolean;
  /** URL des Profilbilds (falls vorhanden) */
  avatarUrl?: string | null;
  /** Richtlinie verlangt 2FA, die aber noch nicht eingerichtet ist → Einrichtung erzwingen */
  mustSetup2fa?: boolean;
  /** Admin hat ein Passwort gesetzt → Benutzer muss es beim nächsten Login ändern */
  mustChangePassword?: boolean;
  /** Konto ist mit einem SSO-Anbieter verknüpft */
  ssoLinked?: boolean;
  /** Gast (per Einladung): nur Chat und Anrufe, sieht nur Personen aus gemeinsamen Chats und Gruppen */
  isGuest?: boolean;
  /** Mandant (Firma/Team in dieser Instanz); Standardmandant „default“ */
  tenantId?: string;
  /**
   * Berechtigungen aus Rollen (z. B. "mailcow.manage") – nur in /api/app gesetzt. Super-Admins (isAdmin)
   * dürfen ohnehin alles; die Liste ist für sie leer.
   */
  permissions?: string[];
}

export interface ModuleInfo {
  id: string;
  name: string;
  description?: string;
  /** Feature-Flags, die das Modul im Frontend freischaltet (z. B. "ai", "smime") */
  features?: string[];
}

export interface AppInfo {
  name: string;
  version: string;
  setupRequired: boolean;
  allowRegistration: boolean;
  user: User | null;
  modules: ModuleInfo[];
  accountTypes: AccountTypeInfo[];
  /** Aggregierte Feature-Flags aller aktiven Module */
  features: Record<string, boolean>;
  vapidPublicKey?: string | null;
  publicUrl: string;
  /** Adresse in Links für Externe (PUBLIC_LINK_URL, sonst = publicUrl; fehlt bei älteren Servern) */
  linkUrl?: string;
  /** Aufruf über die Adresse für Externe: nur Gastseiten und Anmeldung mit Gastkonten */
  external?: boolean;
  policies: {
    require2fa: boolean;
    usersCanCreateApiTokens: boolean;
    usersCanInviteGuests: boolean;
    /** Vorgabe des Administrators für fremde Links in der Desktop-App */
    linkOpenMode: LinkOpenMode;
    /** Vorgabe ist verbindlich (Benutzereinstellung wird ignoriert) */
    linkOpenModeEnforced: boolean;
    /** E-Mail bei ungelesenen Chatnachrichten (fehlt bei älteren Servern) */
    chatMail?: { enabled: boolean; delayMin: number };
  };
  /** Interaktive API-Dokumentation (OpenAPI/Swagger) */
  apiDocsUrl: string;
  /** Anmeldung über einen OIDC-Anbieter (Authentik, Keycloak, …) – null = aus */
  sso: SsoInfo | null;
}

export interface SsoInfo {
  /** Beschriftung des Anmeldeknopfs */
  label: string;
  /** Anmeldung mit Passwort für alle erlaubt (false = nur noch Administratoren als Notzugang) */
  passwordLogin: boolean;
}

export interface Signature {
  id: string;
  name: string;
  /** html = WYSIWYG/HTML-Signatur, raw = unveränderter Quelltext (HTML oder Text) */
  mode: 'html' | 'raw';
  content: string;
  /** Für ein bestimmtes Konto/Absender (optional) */
  accountId?: string | null;
  identityAddress?: string | null;
  defaultNew: boolean;
  defaultReply: boolean;
}

export interface Template {
  id: string;
  name: string;
  subject?: string;
  html: string;
}

/** Ein in der Mail-Seitenleiste oben angepinnter Ordner */
export interface FavoriteFolder {
  accountId: string;
  folderId: string;
}

/**
 * Wie die Desktop-App fremde Links (http/https) öffnet:
 * - ask: jedes Mal fragen
 * - browser: im Standardbrowser des Systems
 * - sandbox: in einem abgeschotteten Fenster der App (eigene, flüchtige Sitzung ohne Cookies, Downloads und Berechtigungen)
 */
export type LinkOpenMode = 'ask' | 'browser' | 'sandbox';
export const LINK_OPEN_MODES: readonly LinkOpenMode[] = ['ask', 'browser', 'sandbox'];

export interface UserSettings {
  theme: 'system' | 'light' | 'dark';
  language: 'de' | 'en';
  calendarMode: 'overlay' | 'split';
  calendarView: 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'listWeek';
  weekStartsOn: 0 | 1;
  /**
   * Sichtbare Stunden in Tages-/Wochenansicht: ganzer Tag oder Arbeitszeit (aus dem Profil) mit
   * `before`/`after` Stunden davor/danach. Termine außerhalb erweitern den Bereich immer.
   */
  calendarHours: { mode: 'all' | 'work'; before: number; after: number };
  /** Kalender anderer Personen, die zusätzlich angezeigt werden (wie „Kalender öffnen“ in Outlook) */
  calendarPeople: CalendarPerson[];
  /**
   * Kalender (Schlüssel `accountId|calendarId`), die „Mein Tag“ NICHT berücksichtigt. Bewusst eine Ausschlussliste:
   * neu hinzukommende Kalender erscheinen automatisch.
   */
  homeHiddenCalendars: string[];
  /** Externe Bilder/Inhalte standardmäßig blockieren (Tracking-Schutz) */
  blockRemoteContent: boolean;
  /** Absender/Domains, deren externe Inhalte immer geladen werden */
  trustedSenders: string[];
  /** Verzögerung zum Rückgängigmachen des Versands (0 = aus) */
  undoSendSeconds: number;
  readingPane: 'right' | 'bottom' | 'off';
  /**
   * Hintergrund des Nachrichteninhalts im Lesebereich:
   * - auto: folgt dem Hell-/Dunkelmodus von Tellr
   * - light / dark: immer hell bzw. dunkel (je Nachricht trotzdem von Hand umschaltbar)
   */
  mailContentTheme: 'auto' | 'light' | 'dark';
  /**
   * Wann gilt eine Nachricht als gelesen?
   * - delay: beim Anzeigen, nach `markReadDelaySec` Sekunden
   * - leave: erst beim Wechsel zu einer anderen Nachricht bzw. beim Schließen
   * - manual: nie automatisch, nur von Hand
   */
  markReadMode: 'delay' | 'leave' | 'manual';
  /** Verzögerung für markReadMode = 'delay' (Sekunden, 0 = sofort) */
  markReadDelaySec: number;
  density: 'comfortable' | 'compact';
  composeFormat: 'html' | 'text';
  /** Verfassen-Fenster: im Hauptfenster (verschiebbar) oder als eigenes Browserfenster */
  composeWindow: 'inline' | 'popup';
  threading: boolean;
  /** Fremde Links in der Desktop-App öffnen (default = Vorgabe des Administrators) */
  linkOpenMode: 'default' | LinkOpenMode;
  /** Favoriten-Ordner in der Mail-Seitenleiste (Reihenfolge = Anzeige) */
  favoriteFolders: FavoriteFolder[];
  notifications: {
    desktop: boolean;
    sound: boolean;
    calendarReminders: boolean;
  };
  ai: {
    defaultLanguage: string;
    /** Eigener KI-Server (ID aus GET /api/ai/servers); fehlt/null = Standard-Server. Postfächer können abweichen. */
    server?: string | null;
    /** Modell auf dem eigenen KI-Server (null = dessen Standardmodell) */
    model?: string | null;
    /** Gespeicherte KI-Chats nach so vielen Tagen ohne Aktivität löschen (0 = nie) */
    chatRetentionDays?: number;
    /** „Antwort vorschlagen“: frühere eigene Antworten auf ähnliche Mails einbeziehen (Standard im Dialog) */
    replyPastReplies?: boolean;
    /** „Antwort vorschlagen“: standardmäßig einbezogene Wissensquellen (IDs aus GET /api/ai/knowledge-sources) */
    replySources?: string[];
    /** Briefings vor Terminen mit externen Teilnehmenden automatisch erstellen (Standard: an) */
    briefingAuto?: boolean;
    /** So viele Minuten vor Beginn an das Briefing erinnern (0 = nie, Standard 15) */
    briefingRemindMinutes?: number;
    /**
     * Kalender (Schlüssel `accountId|calendarId`), für die es KEIN automatisches Briefing und keine Erinnerung gibt.
     * Ausschlussliste wie `homeHiddenCalendars`: neue Kalender sind automatisch dabei. Von Hand geht es überall.
     */
    briefingHiddenCalendars?: string[];
  };
  /** Freier Bereich für Modul-Einstellungen */
  modules?: Record<string, unknown>;
}

/**
 * Fortschritt des Einrichtungsassistenten (liegt unter `UserSettings.modules.onboarding`).
 * Fehlt der Eintrag, ist das Konto neu: Der Assistent öffnet sich nach der ersten Anmeldung von selbst.
 */
export interface OnboardingState {
  /**
   * active = begonnen bzw. pausiert, finished = „Einrichtung abschließen“ geklickt (Offenes bleibt als Erinnerung),
   * legacy = Konto bestand schon vor dem Assistenten (kein automatischer Start, keine Erinnerung, bis man ihn startet)
   */
  status: 'active' | 'finished' | 'legacy';
  /** Erledigte bzw. übersprungene Schritte (ID des Einstellungsabschnitts) – fehlt = offen */
  steps: Record<string, 'done' | 'skipped'>;
  /** Zuletzt geöffneter Schritt (zum Fortsetzen) */
  current?: string | null;
  /** Erinnerung links oben ausgeblendet */
  hideReminder?: boolean;
}

export const DEFAULT_USER_SETTINGS: UserSettings = {
  theme: 'system',
  language: 'de',
  calendarMode: 'overlay',
  calendarView: 'timeGridWeek',
  weekStartsOn: 1,
  calendarHours: { mode: 'all', before: 1, after: 1 },
  calendarPeople: [],
  homeHiddenCalendars: [],
  blockRemoteContent: true,
  trustedSenders: [],
  undoSendSeconds: 10,
  readingPane: 'right',
  mailContentTheme: 'auto',
  markReadMode: 'delay',
  markReadDelaySec: 1,
  density: 'comfortable',
  composeFormat: 'html',
  composeWindow: 'inline',
  threading: false,
  linkOpenMode: 'default',
  favoriteFolders: [],
  notifications: { desktop: true, sound: false, calendarReminders: true },
  ai: { defaultLanguage: 'Deutsch', model: null, chatRetentionDays: 90 },
  modules: {},
};

/* ───────────────────────── Echtzeit-Ereignisse (SSE) ───────────────────────── */

export type ServerEvent =
  | { type: 'hello'; time: string }
  | { type: 'ping'; time: string }
  /** forceNotify: Mailregel „Benachrichtigen“ – auch bei Konten ohne Benachrichtigung anzeigen */
  | { type: 'mail.new'; accountId: string; folderId: string; messages: MessageSummary[]; forceNotify?: boolean }
  | { type: 'mail.changed'; accountId: string; folderId?: string }
  /** KI-Triage abgeschlossen bzw. korrigiert (triage null = Einordnung entfernt) */
  | { type: 'mail.triage'; accountId: string; items: { id: string; folderId: string; triage: TriageInfo | null }[] }
  | { type: 'calendar.reminder'; event: CalendarEvent; minutesBefore: number }
  /** KI-Briefing zu einem Termin erstellt, aktualisiert oder fehlgeschlagen */
  | { type: 'ai.briefing'; briefing: MeetingBriefingInfo }
  /** Erinnerung vor einem Termin mit (oder ohne) fertigem Briefing */
  | { type: 'ai.briefing.reminder'; briefing: MeetingBriefingInfo | null; event: MeetingBriefingEvent; minutesBefore: number }
  | { type: 'calendar.changed'; accountId: string }
  | { type: 'account.status'; accountId: string; status: 'ok' | 'error' | 'reauth'; message?: string | null }
  | { type: 'send.status'; jobId: string; status: 'sent' | 'failed' | 'scheduled' | 'cancelled'; error?: string | null; subject?: string }
  /* Team-Chat */
  | { type: 'chat.message'; conversationId: string; message: ChatMessage }
  | { type: 'chat.message.updated'; conversationId: string; message: ChatMessage }
  | { type: 'chat.conversation'; conversationId: string; removed?: boolean; revoked?: boolean }
  | { type: 'chat.read'; conversationId: string; userId: string; seq: number }
  | { type: 'chat.typing'; conversationId: string; userId: string }
  | { type: 'chat.presence'; userId: string; online: boolean; presence?: ChatPresence }
  /** Statusnachricht einer Person geändert (null = keiner) */
  | { type: 'chat.status'; userId: string; status: ChatUserStatus | null }
  /** Status einer Verbindung zu Mattermost/Talk geändert (Liste neu laden) */
  | { type: 'chat.connection'; connectionId: string; status: 'connecting' | 'ok' | 'error'; error?: string | null }
  /** Abschnitte/Favoriten eines verbundenen Dienstes geändert (neu laden) */
  | { type: 'chat.categories'; connectionId: string }
  /** Anruf begonnen/geändert/beendet (call null); ring = jemand ruft mich an; declinedBy = Gegenüber hat abgelehnt (Tellr-Anruf) */
  | { type: 'chat.call'; conversationId: string; call: ChatCall | null; ring?: ChatRing; declinedBy?: string }
  /** Einladung in einen laufenden Tellr-Anruf (auch ohne Mitgliedschaft in der Unterhaltung); active=false: vorbei/zurückgenommen */
  | { type: 'meet.invite'; callId: string; title: string; caller: string; active: boolean }
  /** Stand des Anrufs für die Tellr-Teilnehmenden: Wartebereich, Gäste, Gast-Link */
  | { type: 'meet.state'; state: MeetCallState }
  /** 3CX: Anruf an der eigenen Nebenstelle klingelt, wurde angenommen, ist vorbei oder verpasst */
  | { type: 'threecx.call'; call: ThreeCxIncomingCall }
  /** Zeiterfassung: eigene Einträge, gemeinsame Kunden/Projekte/Tätigkeiten oder Import-Fortschritt geändert */
  | { type: 'timetrack.changed'; scope: 'entries' | 'masterdata' }
  /** Notiz angelegt, geändert oder gelöscht (andere Fenster/Geräte); clientId = auslösender Browser-Tab */
  | { type: 'notes.changed'; id: string; removed?: boolean; clientId?: string }
  /** Terminbuchung: neue Buchung bzw. Storno (summary = kurzer Text für die Meldung) */
  | { type: 'booking.changed'; bookingId: string; kind: 'new' | 'cancelled'; summary: string }
  /** Ein eigener sicherer Link wurde abgerufen */
  | { type: 'secret.opened'; id: string; label: string; views: number; maxViews: number }
  /** Team-Posteingang: Zuweisung oder Status einer Nachricht geändert (auch als Webhook) */
  | { type: 'teaminbox.changed'; boxId: string; boxAddress: string; key: string; change: 'assigned' | 'status'; info: TeamInboxInfo; subject?: string; byUserId: string | null }
  /** Team-Posteingang: neuer bzw. gelöschter interner Kommentar (comment null = gelöscht) */
  | { type: 'teaminbox.comment'; boxId: string; key: string; comments: number; comment: TeamComment | null; commentId: string }
  /** Team-Posteingang: wer sieht sich die Nachricht gerade an bzw. antwortet (flüchtig) */
  | { type: 'teaminbox.presence'; boxId: string; key: string; presence: TeamPresence[] }
  /** Team-Posteingang: persönliche Benachrichtigung (Zuweisung, Erwähnung) */
  | { type: 'teaminbox.notify'; boxId: string; key: string; title: string; body?: string }
  /** Wiedervorlagen geändert; woken = eben fällig gewordene (Benachrichtigung) */
  | { type: 'mail.snooze'; woken?: SnoozedItem[] }
  /** Nachfassen geändert; due = eben fällig gewordene (keine Antwort erhalten) */
  | { type: 'mail.followup'; due?: FollowUp[] }
  /** Office-Editor: jemand hat ein Dokument zum gemeinsamen Bearbeiten freigegeben */
  | { type: 'office.shared'; fileId: string; name: string; byName: string }
  /** Office-Editor: der Besitzer hat die Bearbeitung beendet – das Dokument schließt sich auch bei den anderen */
  | { type: 'office.closed'; fileId: string; name: string; byName: string };

/* ───────────────────────────── KI ───────────────────────────── */

export type AiAction =
  | 'rewrite'
  | 'formal'
  | 'friendly'
  | 'shorter'
  | 'longer'
  | 'fix'
  | 'translate'
  | 'summarize'
  | 'reply'
  | 'compose'
  | 'subject'
  | 'extract_tasks'
  | 'custom';

export interface AiRequest {
  action: AiAction;
  /** Ausgangstext (Markierung, Entwurf oder E-Mail-Inhalt) */
  text: string;
  /** Freie Anweisung (bei custom/compose/reply) */
  instruction?: string;
  /** Zielsprache (translate) bzw. Antwortsprache */
  language?: string;
  /** Zusätzlicher Kontext, z. B. ursprüngliche E-Mail bei Antworten */
  context?: string;
  model?: string;
  /** Ergebnis als HTML (für den Editor) statt reinem Text */
  html?: boolean;
  /** Hintergrundwissen (frühere eigene Antworten, Wiki …) aus POST /api/ai/reply-context – nur bei reply */
  background?: string;
  /** Konto, aus dem der Text stammt (Mail bzw. Entwurf) – bestimmt den KI-Server */
  accountId?: string;
  /**
   * Postfach der Originalmail, wenn sie mitgeht (Antwort, Weiterleitung). Hat es einen anderen KI-Server als accountId
   * (Absender gewechselt), lehnt der Server ab.
   */
  sourceAccountId?: string;
}

/* ── KI-Chat ── */

export interface AiChatTurn {
  role: 'user' | 'assistant';
  content: string;
}

/** Angehängter Kontext eines KI-Chats: eine einzelne Mail, ein ganzer Verlauf oder ein aufgezeichnetes Gespräch (als Text) */
export interface AiChatContext {
  /** meeting = aufgezeichnetes Gespräch, briefing = Besprechungs-Briefing vor einem Termin */
  kind: 'message' | 'conversation' | 'meeting' | 'briefing';
  /** Anzeigename, z. B. der Betreff */
  title: string;
  text: string;
}

/** Wochenrückblick: Zeitraum und optional Auswahl der Quellen bzw. Konten */
export interface AiReviewRequest {
  start: string;
  end: string;
  /** Nur diese Quellen (IDs aus /ai/review-sources); fehlt/leer = alle */
  sources?: string[];
  /** Je Quelle nur diese Konten (z. B. Postfächer); fehlt/leer = alle Konten der Quelle */
  sourceAccounts?: Record<string, string[]>;
}

/** Quelle des Wochenrückblicks (Auswahl im Dialog) */
export interface AiReviewSourceInfo {
  id: string;
  name: string;
  icon?: string;
  /** Konten, auf die sich die Quelle einschränken lässt (z. B. Postfächer) */
  accounts?: { id: string; name: string; email?: string }[];
}

export interface AiChatRequest {
  /** Verlauf des Chats, die letzte Nachricht ist die aktuelle Frage */
  messages: AiChatTurn[];
  context?: AiChatContext;
  /** Postfach (Suchindex bzw. Live-Suche) nach passenden Mails durchsuchen und als Quellen mitgeben */
  searchMailbox?: boolean;
  /** Veraltet (ältere Clients): Wiki durchsuchen – entspricht knowledgeSources = ['bookstack'] */
  searchKnowledge?: boolean;
  /** IDs der einzubeziehenden Wissensquellen (Wiki, Notizen, Team-Chat, Aufgaben, Kalender …) */
  knowledgeSources?: string[];
  /** Wochenrückblick: Daten dieses Zeitraums (wichtige Mails, erledigte Aufgaben, Termine, Zeiteinträge) zusammenfassen */
  review?: AiReviewRequest;
  /** Zeitzone des Browsers (IANA), für Datumsangaben und relative Zeiträume */
  timeZone?: string;
  model?: string;
  /**
   * Schlüssel des Kontexts (z. B. "message|konto|ordner|id", "briefing|id") – daraus ergibt sich das Konto und
   * damit der KI-Server. Fehlt = KI-Server des Benutzers.
   */
  contextKey?: string;
  /** KI-Server, an den der bisherige Verlauf ging (Ereignis „server“) – der Chat bleibt bei diesem Server */
  serverId?: string;
}

/** Eine Wissensquelle, die der Benutzer im KI-Chat (und für Antwortvorschläge) einschalten kann */
export interface AiKnowledgeSourceInfo {
  id: string;
  /** Anzeigename, z. B. „Wiki“, „Notizen“ */
  name: string;
  /** Symbol (Kebab-Case, z. B. 'book-open', 'sticky-note', 'calendar') – unbekannte Namen zeigen ein Standardsymbol */
  icon?: string;
  /** Kurzbeschreibung (Tooltip) */
  description?: string;
  /** Quelle arbeitet mit Zeiträumen (Kalender, Aufgaben) statt nur mit Stichwörtern */
  timeBased?: boolean;
  /** Interne Inhalte (z. B. Team-Chat) – für Antwortvorschläge nicht vorausgewählt, nur ausdrücklich wählbar */
  internal?: boolean;
}

/** Quelle, die in einen Antwortvorschlag eingeflossen ist (frühere eigene Antwort oder Wissenstreffer) */
export interface AiUsedSource {
  kind: 'reply' | 'knowledge';
  title: string;
  /** Name der Quelle, z. B. „Gesendet“, „Wiki“ */
  source: string;
  /** Link: intern (beginnt mit „/“) oder extern (http/https) */
  url?: string;
  /** Bei früheren Antworten: die gesendete Mail */
  ref?: { accountId: string; folderId: string; id: string };
  date?: string;
  icon?: string;
}

/** POST /api/ai/reply-context: Hintergrund für „Antwort vorschlagen“ sammeln */
export interface AiReplyContextRequest {
  /** Die Mail (bzw. der Verlauf), auf die geantwortet wird – für die Stichwörter der Suche */
  text: string;
  /** Absenderadresse der Mail */
  from?: string;
  subject?: string;
  pastReplies: boolean;
  sources: string[];
  timeZone?: string;
  model?: string;
  /** Konto der Mail – bestimmt den KI-Server; frühere Antworten kommen nur aus Konten desselben Servers */
  accountId?: string;
}

export interface AiReplyContextResult {
  /** Fertiger Hintergrundtext für AiRequest.background */
  background: string;
  sources: AiUsedSource[];
  /** Quellen, die nicht durchsucht werden konnten */
  failed?: string[];
}

/** Eine Seite einer Wissensquelle (z. B. Wiki), die als Quelle in die Antwort eingeflossen ist */
/** Termin, zu dem ein Briefing gehört (Schlüssel: Konto, Kalender, Termin-ID, Beginn) */
export interface MeetingBriefingRef {
  accountId: string;
  calendarId: string;
  eventId: string;
  start: string;
}

/** Angaben zum Termin, aus denen ein Briefing entsteht */
export interface MeetingBriefingEvent extends MeetingBriefingRef {
  title: string;
  end: string;
  location?: string | null;
  /** Beschreibung als Klartext */
  description?: string | null;
  organizer?: { name?: string; address: string } | null;
  attendees: { name?: string; address: string; type?: 'required' | 'optional' | 'resource' }[];
}

export type MeetingBriefingStatus = 'running' | 'ready' | 'failed';

/** Briefing ohne Inhalt (Ereignisse, Listen) */
export interface MeetingBriefingInfo extends MeetingBriefingRef {
  id: string;
  title: string;
  status: MeetingBriefingStatus;
  /** Gibt es schon einen fertigen Text (auch während einer Aktualisierung bzw. nach einem Fehler)? */
  hasContent: boolean;
  /** Automatisch im Vorfeld erstellt (sonst von Hand) */
  auto: boolean;
  error?: string | null;
  /** Zeitpunkt des letzten fertigen Textes */
  generatedAt?: string | null;
  updatedAt: string;
}

export interface MeetingBriefing extends MeetingBriefingInfo {
  /** Briefing als Markdown; [n] verweist auf `sources` */
  content: string | null;
  sources: AiKnowledgeSource[];
  /** Quellen, die nicht erreichbar waren */
  failed: string[];
  /** Externe Teilnehmende, zu denen gesucht wurde */
  people: { name?: string; address: string }[];
  model?: string | null;
}

export interface AiKnowledgeSource {
  /** Nummer, unter der die KI die Quelle zitiert ([n]) */
  n: number;
  title: string;
  url: string;
  /** Fundort, z. B. Buchname */
  location?: string;
  /** Name der Quelle, z. B. „BookStack“ */
  source: string;
  /** ID der Quelle (für das Symbol) */
  sourceId?: string;
  icon?: string;
  /** Datum des Treffers (Termin, Nachricht, Aufgabe …) */
  date?: string;
}

/** Eine Mail, die als Quelle in die Antwort eingeflossen ist */
export interface AiChatSource {
  accountId: string;
  folderId: string;
  id: string;
  subject: string;
  from?: EmailAddress;
  date: string;
}

/**
 * Antwort von POST /api/ai/chat: NDJSON, eine Zeile je Ereignis.
 * status = Zwischenschritt (z. B. Suchanfrage), sources = gefundene Mails, delta = Antworttext.
 */
export type AiChatEvent =
  /** KI-Server, der antwortet (kommt zuerst) – bei der nächsten Frage als serverId mitschicken */
  | { t: 'server'; id: string }
  | { t: 'status'; text: string }
  | { t: 'sources'; items: AiChatSource[]; query: string }
  | { t: 'knowledge'; items: AiKnowledgeSource[]; query: string; failed?: string[] }
  | { t: 'delta'; v: string }
  | { t: 'error'; message: string }
  | { t: 'done' };

/** Eine gespeicherte Chatnachricht (inkl. Quellen der Postfach-Suche) */
export interface AiChatStoredMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  sources?: AiChatSource[];
  searchQuery?: string;
  /** Treffer aus Wissensquellen (z. B. Wiki) */
  knowledge?: AiKnowledgeSource[];
  knowledgeQuery?: string;
  error?: string;
}

/** Gespeicherter KI-Chat (pro Benutzer auf dem Server) */
export interface AiChatRecord {
  id: string;
  title: string;
  /** Titel vom Benutzer gesetzt – wird nicht mehr automatisch angepasst */
  titleManual?: boolean;
  /** Schlüssel des Kontexts (z. B. Mail), um den Chat dazu wiederzufinden */
  contextKey?: string | null;
  context?: AiChatContext | null;
  /** Nachricht, auf die "Als Antwort" antwortet */
  replyRef?: { accountId: string; folderId: string; id: string } | null;
  searchMailbox: boolean;
  /** Wissensquellen (z. B. Wiki) einbeziehen – veraltet, siehe knowledgeSources */
  searchKnowledge?: boolean;
  /** Eingeschaltete Wissensquellen (IDs) */
  knowledgeSources?: string[];
  model?: string | null;
  /** KI-Server, an den der Verlauf ging (fehlt bei älteren Chats) */
  serverId?: string | null;
  messages: AiChatStoredMessage[];
  createdAt: string;
  updatedAt: string;
}

/** Eintrag der Chat-Liste (ohne Nachrichten und Kontexttext) */
export interface AiChatSummary {
  id: string;
  title: string;
  kind: 'global' | AiChatContext['kind'];
  contextTitle?: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Ein verfügbares Sprachmodell (Details nur, wenn das Backend sie liefert, z. B. Ollama) */
export interface AiModelInfo {
  name: string;
  /** Dateigröße in Bytes */
  sizeBytes?: number;
  /** z. B. "8.0B" */
  parameterSize?: string;
  /** z. B. "Q4_K_M" */
  quantization?: string;
  family?: string;
}

export interface AiStatus {
  enabled: boolean;
  reachable: boolean;
  baseUrl?: string;
  model?: string;
  models: string[];
  modelDetails?: AiModelInfo[];
  /** Die Administration hat die wählbaren Modelle eingeschränkt (models enthält nur die freigegebenen) */
  restricted?: boolean;
  error?: string;
  /** KI-Server, für den der Status gilt (je nach Konto bzw. Benutzer-Einstellung) */
  server?: AiServerInfo;
  /** Standardmodell des Servers (ohne Wahl des Benutzers bzw. des Postfachs) – `model` ist das wirksame */
  serverModel?: string;
  /** Gewählter KI-Server ist nicht (mehr) verfügbar – KI-Aufrufe schlagen fehl, bis ein anderer gewählt ist */
  serverUnavailable?: boolean;
}

/** ID des Standard-KI-Servers (Einstellungen unter „Dienste & Anmeldung“ bzw. .env) */
export const AI_DEFAULT_SERVER = 'default';

/**
 * Denkmodus eines KI-Servers – wie viel „Nachdenken“ (Reasoning) Tellr bei Denkmodellen anfordert. Denk-Tokens werden
 * wie Ausgabe abgerechnet, sind aber unsichtbar.
 * - auto: Einordnungen und Suchanfragen ohne Denken, Texte (Chat, Briefing, Schreibhilfe) mit wenig Denken
 * - low: überall wenig Denken
 * - off: überall ohne Denken
 * - server: nichts mitschicken (Verhalten des Servers bzw. Modells)
 */
export type AiReasoningMode = 'auto' | 'low' | 'off' | 'server';
export const AI_REASONING_MODES: readonly AiReasoningMode[] = ['auto', 'low', 'off', 'server'];

/** Wofür ein KI-Aufruf war (Verbrauchsstatistik) */
export type AiTask = 'triage' | 'search' | 'knowledge-search' | 'reply-search' | 'summary' | 'action' | 'chat' | 'briefing';

/** GET /api/ai/admin/usage: Verbrauch je Funktion, Server und Modell */
export interface AiUsageRow {
  task: AiTask;
  serverId: string;
  serverName: string;
  model: string;
  calls: number;
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  reasoningTokens: number;
}

export interface AiUsageView {
  days: number;
  rows: AiUsageRow[];
}

/** Ein KI-Server, den der Benutzer wählen darf */
export interface AiServerInfo {
  id: string;
  name: string;
  backend: 'ollama' | 'openai';
  /** Standardmodell des Servers */
  model?: string;
}

/** GET /api/ai/servers: wählbare KI-Server und die aktuelle Zuordnung */
export interface AiServerChoice {
  servers: AiServerInfo[];
  /** Eigener Server des Benutzers (Einstellung ai.server; 'default', wenn keiner gewählt) */
  userServer: string;
  /** Postfächer (Konten mit Mail, Kalender oder Aufgaben) und ihr wirksamer Server */
  accounts: { id: string; name: string; email: string; server: string | null; model: string | null; effective: string }[];
}

/** Admin → KI-Server: ein zusätzlicher Server (der Standard-Server steht unter „Dienste & Anmeldung“) */
export interface AiServerAdmin {
  id: string;
  name: string;
  backend: 'ollama' | 'openai';
  baseUrl: string;
  apiKeyConfigured: boolean;
  /** Standardmodell (leer = erstes verfügbares) */
  model: string;
  reasoning: AiReasoningMode;
  enabled: boolean;
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
  createdAt: string;
}

export interface AiServerInput {
  name: string;
  backend: 'ollama' | 'openai';
  baseUrl: string;
  /** Leer = unverändert (nur bei gleicher Adresse) */
  apiKey?: string;
  model: string;
  reasoning?: AiReasoningMode;
  enabled: boolean;
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
}

export interface AiServersAdminView {
  /** Standard-Server aus „Dienste & Anmeldung“ */
  standard: { name: string; backend: 'ollama' | 'openai'; baseUrl: string; model: string; reasoning: AiReasoningMode; enabled: boolean };
  servers: AiServerAdmin[];
}

export interface AiServerTestResult {
  ok: boolean;
  message: string;
  models?: AiModelInfo[];
}

/**
 * Welche Modelle ein Benutzer wählen darf: 'inherit' = wie die globale Freigabe, 'all' = alle Modelle des
 * KI-Servers, Liste = nur diese Modelle.
 */
export type AiUserModelRule = 'inherit' | 'all' | string[];

export interface AiModelAccessUser {
  id: string;
  name: string;
  email: string;
  isAdmin: boolean;
  isGuest: boolean;
  disabled: boolean;
  rule: AiUserModelRule;
}

/** Admin → KI-Modelle */
export interface AiModelAccessView {
  /** Globale Freigabe: null = alle Modelle des KI-Servers */
  global: string[] | null;
  users: AiModelAccessUser[];
  /** Auf dem KI-Server installierte Modelle (leer, wenn er nicht erreichbar ist) */
  available: AiModelInfo[];
  /** Standardmodell aus „Dienste & Anmeldung“ */
  defaultModel: string;
  error?: string;
}

/* ───────────────────────────── S/MIME ───────────────────────────── */

export interface SmimeCertInfo {
  id: string;
  email: string;
  subject: string;
  issuer: string;
  notBefore: string;
  notAfter: string;
  fingerprint: string;
  hasPrivateKey: boolean;
}
