import type { ChatRecordingRef } from './recording';

/* ───────────────────────────── Team-Chat ───────────────────────────── */

/** Anwesenheit im Detail (verbundene Dienste: Mattermost, Teams) */
export type ChatPresence = 'online' | 'away' | 'dnd' | 'offline';

/** Ein Tellr-Benutzer aus Sicht des Chats (Verzeichnis, Mitglieder) */
export interface ChatUser {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  /** Mindestens ein Browser-Tab ist verbunden (verbundene Dienste: angemeldet, auch abwesend) */
  online: boolean;
  /** Abwesend / nicht stören (nur verbundene Dienste; fehlt = aus "online" abgeleitet) */
  presence?: ChatPresence;
  jobTitle?: string;
  department?: string;
  /** Vom Admin gesperrt – bleibt für Namen in alten Nachrichten sichtbar, ist aber nicht auswählbar */
  disabled?: boolean;
  /** Text nach "@", mit dem man die Person im Chat erwähnt (Tellr: E-Mail-Name, Mattermost: Benutzername …) */
  mention?: string;
  /** Gast (per Einladung, kein Mitarbeiter) */
  guest?: boolean;
  /** Statusnachricht (manuell oder automatisch aus Kalender/Telefon) – nur Tellr-Benutzer */
  status?: ChatUserStatus | null;
  /**
   * Gehört (inzwischen) zu einem anderen Mandanten – nur als Mitglied bestehender Unterhaltungen sichtbar,
   * ohne Online-Status und Statusnachricht, nicht auswählbar (neue Chats, Mitglieder, Anrufe, Erwähnungen)
   */
  foreign?: boolean;
}

/* ───────────────────────────── Statusnachricht ───────────────────────────── */

/** Statusnachricht einer Person (Tellr-Chat) */
export interface ChatUserStatus {
  emoji: string | null;
  text: string;
  /** Läuft ab (ISO); null = bleibt, bis man ihn ändert */
  expiresAt: string | null;
  /** Automatischer Status: 'calendar' = im Termin (bis `until`), 'phone' = im Gespräch (3CX) */
  auto?: 'calendar' | 'phone';
  /** Nur bei auto = 'calendar': Ende des Termins (ISO) – die Uhrzeit formatiert der Browser */
  until?: string | null;
}

export interface ChatStatusInput {
  emoji?: string | null;
  text: string;
  expiresAt?: string | null;
}

/** Eigener Status: manuell gesetzter und gerade angezeigter (ggf. automatischer) */
export interface ChatMyStatus {
  manual: ChatUserStatus | null;
  effective: ChatUserStatus | null;
}

export const CHAT_STATUS_MAX_TEXT = 100;

/** Vorschläge im Status-Dialog */
export const CHAT_STATUS_PRESETS: { emoji: string; text: string; expires: 'h1' | 'today' | 'week' | 'never' }[] = [
  { emoji: '📅', text: 'In einem Meeting', expires: 'h1' },
  { emoji: '🍽️', text: 'Mittagspause', expires: 'h1' },
  { emoji: '🚗', text: 'Unterwegs', expires: 'today' },
  { emoji: '🏠', text: 'Homeoffice', expires: 'today' },
  { emoji: '🤒', text: 'Krank', expires: 'today' },
  { emoji: '🌴', text: 'Im Urlaub', expires: 'week' },
  { emoji: '🎯', text: 'Konzentriert – bitte nur Dringendes', expires: 'h1' },
];

/** Anzeigetext eines Status (Uhrzeit des automatischen Termin-Status im lokalen Format) */
export function statusLabel(s: ChatUserStatus | null | undefined, timeOf: (iso: string) => string): string {
  if (!s) return '';
  if (s.auto === 'calendar') return s.until ? `Im Termin bis ${timeOf(s.until)}` : 'Im Termin';
  if (s.auto === 'phone') return 'Im Gespräch';
  return s.text;
}

/** Status noch gültig? */
export function statusActive(s: ChatUserStatus | null | undefined, now = Date.now()): s is ChatUserStatus {
  return !!s && (!s.expiresAt || new Date(s.expiresAt).getTime() > now);
}

export interface ChatMember {
  userId: string;
  role: 'owner' | 'member';
  /** Bis zu dieser Nachricht (seq) hat das Mitglied gelesen */
  lastReadSeq: number;
  joinedAt: string;
}

export interface ChatAttachment {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  /** Sprachnachricht (Aufnahme im Chat): Dauer und Wellenform */
  voice?: ChatVoiceInfo | null;
}

/** Kennzeichnung einer Audio-Datei als Sprachnachricht */
export interface ChatVoiceInfo {
  durationMs: number;
  /** Stützwerte der Wellenform (0–100), höchstens CHAT_VOICE_WAVEFORM Werte */
  waveform?: number[];
}

/** Höchstdauer einer Sprachnachricht */
export const CHAT_VOICE_MAX_MS = 5 * 60_000;
/** Anzahl Wellenform-Stützwerte */
export const CHAT_VOICE_WAVEFORM = 64;

/* ───────────────────────────── Umfragen ───────────────────────────── */

export interface ChatPollOption {
  id: string;
  /** Text der Option (bei Terminabstimmungen leer – Anzeige aus start) */
  label: string;
  /** Terminabstimmung: vorgeschlagener Beginn (ISO) */
  start?: string | null;
  votes: number;
  /** Wer gestimmt hat (fehlt bei anonymen Umfragen) */
  voterIds?: string[];
}

/** Umfrage bzw. Terminabstimmung an einer Nachricht */
export interface ChatPoll {
  kind: 'poll' | 'schedule';
  question: string;
  multiple: boolean;
  anonymous: boolean;
  /** Terminabstimmung: Dauer der vorgeschlagenen Termine in Minuten */
  durationMin?: number | null;
  /** Endet automatisch (ISO) */
  endsAt: string | null;
  /** Vom Ersteller beendet (ISO) */
  closedAt: string | null;
  createdBy: string | null;
  options: ChatPollOption[];
  /** Anzahl Personen, die abgestimmt haben */
  voterCount: number;
  /** Meine Stimmen (Options-IDs) */
  myVotes: string[];
}

export interface ChatPollInput {
  kind: 'poll' | 'schedule';
  question: string;
  /** Umfrage: label · Terminabstimmung: start (ISO) */
  options: { label?: string; start?: string }[];
  multiple: boolean;
  anonymous: boolean;
  endsAt?: string | null;
  durationMin?: number | null;
}

export const CHAT_POLL_MIN_OPTIONS = 2;
export const CHAT_POLL_MAX_OPTIONS = 10;

/** Umfrage beendet (vom Ersteller oder Enddatum erreicht)? */
export function pollClosed(p: Pick<ChatPoll, 'closedAt' | 'endsAt'>, now = Date.now()): boolean {
  return !!p.closedAt || (!!p.endsAt && new Date(p.endsAt).getTime() <= now);
}

/* ───────────────────────────── Threads ───────────────────────────── */

/** Zusammenfassung der Antworten im Thread einer Nachricht */
export interface ChatThreadSummary {
  count: number;
  lastAt: string | null;
  /** Zuletzt Antwortende (höchstens 5) */
  participantIds: string[];
  /** Für mich: ungelesene Antworten (nur wenn ich dem Thread folge) */
  unread?: number;
  /** Ich folge dem Thread (Ausgangsnachricht geschrieben, geantwortet oder erwähnt) */
  following?: boolean;
}

/** Thread: Ausgangsnachricht und alle Antworten (aufsteigend) */
export interface ChatThreadPage {
  root: ChatMessage;
  items: ChatMessage[];
}

export interface ChatReaction {
  emoji: string;
  userIds: string[];
  /** Anzahl, falls nicht alle Personen bekannt sind (Nextcloud Talk liefert nur Zähler) */
  count?: number;
}

/** Ereignis einer Systemnachricht (wird im Client übersetzt) */
export interface ChatSystemEvent {
  /** 'text' = fertiger Text eines verbundenen Dienstes (Mattermost, Talk, Teams) */
  /** 'call' = Tellr-Anruf (Modul meet): wird als Anruf-Karte angezeigt */
  /** 'joined' = über einen Einladungslink beigetreten (actorId = neue Person, userIds = [wer eingeladen hat]) */
  /** 'recording' = Aufnahme eines Tellr-Anrufs (Modul meet): wird als Aufnahme-Karte angezeigt */
  /** 'office' = Dokument zum gemeinsamen Bearbeiten geteilt (Modul office): wird als Dokument-Karte angezeigt */
  action: 'created' | 'added' | 'removed' | 'left' | 'renamed' | 'text' | 'call' | 'joined' | 'recording' | 'office';
  actorId: string;
  userIds?: string[];
  name?: string;
  text?: string;
  /** Nur bei 'call' */
  call?: ChatCallInfo;
  /** Nur bei 'recording' */
  recording?: ChatRecordingRef;
  /** Nur bei 'office' */
  office?: { fileId: string; name: string };
}

export interface ChatMessage {
  id: string;
  /** Fortlaufende Nummer (global aufsteigend) – Sortierung, Lesestand, Paginierung */
  seq: number;
  conversationId: string;
  /** null = Systemnachricht oder gelöschter Benutzer */
  senderId: string | null;
  kind: 'text' | 'system';
  /** Text (leichtes Markdown); bei Systemnachrichten JSON eines ChatSystemEvent */
  body: string;
  createdAt: string;
  editedAt?: string | null;
  deleted: boolean;
  replyTo?: { id: string; senderId: string | null; body: string; deleted: boolean; hasAttachments: boolean } | null;
  attachments: ChatAttachment[];
  reactions: ChatReaction[];
  /** Anzeigename des Absenders bei verbundenen Diensten (falls nicht unter participants) */
  senderName?: string | null;
  /** Verbundene Dienste: Nachricht erwähnt mich (@name, @all …) – in Gruppen wird nur dann benachrichtigt */
  mention?: boolean;
  /** Anruf-Beitrag (Mattermost Calls) – wird als Karte statt als Text angezeigt */
  call?: ChatCallInfo | null;
  /** Formatierte Meldungen von Bots/Webhooks (Mattermost-Nachrichtenanhänge) */
  cards?: ChatCard[];
  /** Beitrag eines Bots oder Webhooks (auch wenn er über das eigene Konto eingeliefert wurde) */
  bot?: boolean;
  /** Von mir als wichtig markiert (nur in Tellr gespeichert; fehlt bei Echtzeit-Ereignissen = unverändert) */
  flagged?: boolean;
  /** Umfrage bzw. Terminabstimmung (Tellr-Chat) */
  poll?: ChatPoll | null;
  /** Ausgangsnachricht eines Threads: Anzahl Antworten usw. */
  thread?: ChatThreadSummary | null;
  /** Antwort in einem Thread: ID der Ausgangsnachricht */
  threadRootId?: string | null;
  /** Thread-Antwort, die zusätzlich im Verlauf der Unterhaltung steht */
  threadBroadcast?: boolean;
  /** Thread-Antwort: ich folge diesem Thread (für Benachrichtigungen) */
  threadFollowing?: boolean;
}

/** Als wichtig markierte Nachricht mit Kopie der Eckdaten (Liste „Wichtig“, auch wenn der Verlauf nicht geladen ist) */
export interface ChatFlaggedMessage {
  messageId: string;
  conversationId: string;
  seq: number;
  senderName: string | null;
  /** Textauszug zum Zeitpunkt des Markierens */
  excerpt: string;
  messageAt: string;
  flaggedAt: string;
}

/** Eckdaten, die der Client beim Markieren mitschickt (verbundene Dienste lassen sich nicht einzeln abfragen) */
export interface ChatFlagInput {
  flagged: boolean;
  seq?: number;
  senderName?: string | null;
  excerpt?: string;
  messageAt?: string;
}

/** Formatierte Meldung (Mattermost "message attachment" / Slack-Format) */
export interface ChatCard {
  /** Farbe des Randstreifens (CSS-Farbe) */
  color?: string | null;
  /** Text über der Karte */
  pretext?: string | null;
  author?: string | null;
  authorUrl?: string | null;
  title?: string | null;
  titleUrl?: string | null;
  /** Haupttext (leichtes Markdown) */
  text?: string | null;
  fields?: { title: string; value: string; short: boolean }[];
  imageUrl?: string | null;
  footer?: string | null;
  /** Zeitpunkt (ISO) */
  ts?: string | null;
}

/** Klartext der Karten für Vorschau, Suche und Benachrichtigungen */
export function cardsText(cards: ChatCard[] | null | undefined): string {
  if (!cards?.length) return '';
  return cards
    .map((c) => [c.pretext, c.title, c.text, ...(c.fields ?? []).map((f) => `${f.title}: ${f.value}`)].filter(Boolean).join('\n'))
    .filter(Boolean)
    .join('\n');
}

/** Anruf-Beitrag im Verlauf */
export interface ChatCallInfo {
  startedAt: string;
  /** null = läuft noch */
  endedAt: string | null;
  /** Wer teilgenommen hat (soweit bekannt) */
  participantIds: string[];
  title?: string | null;
  /** Zahl der Gäste ohne Tellr-Konto (Tellr-Anrufe) */
  guestCount?: number;
}

/** Laufender Anruf in einer Unterhaltung (Mattermost Calls oder Tellr-Anruf) */
export interface ChatCall {
  /** Tellr-Anruf über LiveKit (Modul meet): Beitreten öffnet die Anruf-Ansicht in Tellr */
  tellr?: boolean;
  startedAt: string;
  /** Wer den Anruf gestartet hat */
  ownerId: string | null;
  /** Wer gerade im Anruf ist */
  participantIds: string[];
  /** Beitreten: Unterhaltung im Dienst öffnen (dort läuft der Anruf) */
  joinUrl?: string | null;
}

/** Eingehender (oder verpasster) Anruf aus einem verbundenen Dienst – löst Klingeln bzw. Hinweis aus */
export interface ChatRing {
  /** Name der anrufenden Person */
  caller: string;
  /** Name der Gruppe (leer bei Direktnachrichten) */
  title: string;
  direct: boolean;
  /** Anruf ist vorbei, ohne dass ich dabei war ("Verpasster Anruf") */
  missed?: boolean;
}

/* ───────────── Verbundene Dienste (Mattermost, Nextcloud Talk, Microsoft Teams) ───────────── */

export type ChatBridgeType = 'mattermost' | 'talk' | 'teams';

export const CHAT_BRIDGE_LABELS: Record<ChatBridgeType, string> = { mattermost: 'Mattermost', talk: 'Nextcloud Talk', teams: 'Microsoft Teams' };

/** Herkunft einer Unterhaltung, die nicht im Tellr-Chat selbst liegt */
export interface ChatSource {
  connectionId: string;
  type: ChatBridgeType;
  /** Name der Verbindung */
  label: string;
  /** Zusatz wie Team-Name (Mattermost) */
  context?: string | null;
  /** Unterhaltung im Original öffnen */
  webUrl?: string | null;
  /** Anruf im Dienst starten (fehlt = webUrl), z. B. Teams-Anruf-Link */
  callUrl?: string | null;
}

/** Was in einer Unterhaltung möglich ist (Tellr-Chat: alles) */
export interface ChatCapabilities {
  edit: boolean;
  delete: boolean;
  react: boolean;
  reply: boolean;
  files: boolean;
  typing: boolean;
  /** Lesestand der anderen ist bekannt (Lesebestätigungen) */
  readReceipts: boolean;
  /** Name/Beschreibung ändern, Mitglieder verwalten, verlassen */
  manage: boolean;
  /** Anrufe sind beim Dienst verfügbar (Beitreten/Starten öffnet den Dienst) */
  calls?: boolean;
  /** Threads, Umfragen, Sprachnachrichten (nur Tellr-Chat) */
  threads?: boolean;
  polls?: boolean;
  voice?: boolean;
}

/** Verbindung eines Benutzers zu einem externen Chat-Dienst */
export interface ChatConnection {
  id: string;
  type: ChatBridgeType;
  label: string;
  baseUrl: string;
  /** Angemeldet als */
  username: string;
  displayName?: string | null;
  status: 'connecting' | 'ok' | 'error';
  error?: string | null;
  /** Teams: Online-Status braucht noch die Zustimmung bei Microsoft (Presence.Read.All) */
  presenceConsent?: boolean;
  /** Teams: zugehöriges Microsoft-Konto (für die Zustimmung) */
  accountId?: string | null;
  createdAt: string;
}

export interface ChatConnectionInput {
  type: ChatBridgeType;
  label?: string;
  baseUrl?: string;
  /** Mattermost: Benutzername/E-Mail; Talk: Nextcloud-Benutzername */
  username?: string;
  /** Mattermost: Passwort (alternativ token); Talk: App-Passwort */
  password?: string;
  /** Mattermost: persönliches Zugriffstoken */
  token?: string;
  /** Talk: Zugangsdaten aus einem vorhandenen Nextcloud-Konto übernehmen; Teams: Microsoft-365-Konto (Pflicht) */
  fromAccountId?: string;
}

export interface ChatConversation {
  id: string;
  kind: 'direct' | 'group';
  /** Nur bei Gruppen; Direktnachrichten zeigen den Namen des Gegenübers */
  name: string | null;
  description?: string | null;
  createdAt: string;
  lastMessageAt: string;
  members: ChatMember[];
  lastMessage?: ChatMessage | null;
  unread: number;
  muted: boolean;
  pinned: boolean;
  myRole: 'owner' | 'member';
  /** Nur bei verbundenen Diensten */
  source?: ChatSource | null;
  /** Fehlt = Tellr-Chat (alles möglich) */
  capabilities?: ChatCapabilities;
  /** Mitgliederzahl, wenn members nicht vollständig ist (verbundene Dienste) */
  memberCount?: number | null;
  /** Bekannte Personen der Unterhaltung, die keine Tellr-Benutzer sind (Namen, Avatare, Online-Status) */
  participants?: ChatUser[];
  /** Laufender Anruf (verbundene Dienste mit Anrufen bzw. Tellr-Anruf) */
  call?: ChatCall | null;
  /** Von mir als ungelesen markiert (nur in Tellr) – zählt als ungelesen, bis ich sie wieder öffne */
  markedUnread?: boolean;
  /** Von mir als wichtig markiert (nur in Tellr) */
  important?: boolean;
  /** Anzahl meiner als wichtig markierten Nachrichten darin */
  flaggedCount?: number;
  /** Ungelesene Antworten in Threads, denen ich folge (zählen nicht zu unread) */
  threadUnread?: number;
}

/** Persönliche Markierungen einer Unterhaltung (PUT /chat/conversations/:id/prefs) */
export interface ChatConversationPrefs {
  muted?: boolean;
  pinned?: boolean;
  markedUnread?: boolean;
  important?: boolean;
}

/** Gruppe, aus der der Benutzer entfernt wurde – nur noch als Hinweis „Zugriff entzogen“ in der Liste */
export interface ChatRevokedConversation {
  id: string;
  name: string | null;
  revokedAt: string;
}

/** Abschnitt der Seitenleiste eines verbundenen Dienstes (Mattermost: Favoriten, Kanäle, Direktnachrichten, eigene) */
export interface ChatCategory {
  id: string;
  connectionId: string;
  kind: 'favorites' | 'channels' | 'direct' | 'custom';
  name: string;
  /** Team, falls der Benutzer in mehreren Teams ist */
  context?: string | null;
  /** Sortierung wie im Dienst eingestellt */
  sorting: 'alpha' | 'recent' | 'manual';
  /** Im Dienst eingeklappt (Ausgangszustand) */
  collapsed: boolean;
  /** Unterhaltungen in der Reihenfolge des Dienstes */
  conversationIds: string[];
}

export interface ChatMessagePage {
  items: ChatMessage[];
  /** Es gibt ältere Nachrichten */
  hasMore: boolean;
}

export interface ChatSearchHit {
  message: ChatMessage;
  conversationId: string;
}

/** Persönliche Chat-Einstellungen (UserSettings.modules.chat) */
export interface ChatSettings {
  /** Desktop-Benachrichtigung / Toast für neue Chatnachrichten */
  notify: boolean;
  sound: boolean;
  /** Enter sendet (sonst Strg/⌘+Enter) */
  enterToSend: boolean;
  /** Sortierung der Unterhaltungsliste (Abschnitte verbundener Dienste folgen deren Einstellung) */
  listSort: 'recent' | 'alpha';
  /** Automatischer Status „Im Termin bis …“ aus dem eigenen Kalender */
  autoStatusCalendar: boolean;
  /** Automatischer Status „Im Gespräch“ aus der Telefonanlage (3CX) */
  autoStatusPhone: boolean;
  /** E-Mail bei ungelesenen Chatnachrichten, solange man offline ist (nur wenn der Administrator es freigibt) */
  mailNotify: boolean;
  /** Wartezeit bis zur E-Mail in Minuten – null = Vorgabe des Administrators */
  mailDelayMin: number | null;
}

export const DEFAULT_CHAT_SETTINGS: ChatSettings = {
  notify: true,
  sound: true,
  enterToSend: true,
  listSort: 'recent',
  autoStatusCalendar: false,
  autoStatusPhone: false,
  mailNotify: true,
  mailDelayMin: null,
};

/** Erlaubte Wartezeit (Minuten) bis zur E-Mail über ungelesene Chatnachrichten */
export const CHAT_MAIL_DELAY_MIN = 5;
export const CHAT_MAIL_DELAY_MAX = 1440;

/* ───────────────────────────── Erwähnungen ───────────────────────────── */

/** Erwähnungen, die alle Mitglieder einer Gruppe betreffen */
export const MENTION_ALL_HANDLES = ['all', 'channel', 'here'] as const;

/** Erwähnungs-Kürzel eines Tellr-Benutzers: Teil der E-Mail-Adresse vor dem @ */
export function mentionHandle(email: string | null | undefined): string | undefined {
  const local = (email ?? '').split('@')[0]?.trim().toLowerCase();
  return local && /^[\w.+-]+$/.test(local) ? local : undefined;
}

const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Erwähnt der Text die Person (@kürzel) oder alle (@all, @channel, @here)? */
export function mentionsHandle(body: string, handle: string | null | undefined): boolean {
  if (!body.includes('@')) return false;
  const names = [...MENTION_ALL_HANDLES, ...(handle ? [reEscape(handle)] : [])];
  return new RegExp(`(?<![\\w@.])@(${names.join('|')})(?![\\w-]|\\.\\w)`, 'i').test(body);
}

/** Schnell-Reaktionen in der Nachrichtenleiste */
export const CHAT_QUICK_REACTIONS = ['👍', '❤️', '😂', '😮', '😢', '🎉'] as const;

/* ───────────────────────────── Gast-Einladungen ───────────────────────────── */

/** Einladungslink für eine Person ohne Tellr-Konto (einmalig gültig) */
export interface ChatInvite {
  id: string;
  createdBy: string;
  createdByName: string;
  /** Gruppen-Chat, dem der Gast beitritt (null = keiner) */
  conversationId: string | null;
  conversationName: string | null;
  /** Nach dem Beitritt eine Direktnachricht mit der einladenden Person öffnen */
  direct: boolean;
  /** Sichtbarkeitsgruppen, in die der Gast aufgenommen wird (nur Admins) */
  groupIds: string[];
  /** Freitext, z. B. Name oder Firma der eingeladenen Person */
  note: string | null;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  usedBy: string | null;
  usedByName: string | null;
}

export interface ChatInviteCreated {
  invite: ChatInvite;
  /** Vollständiger Link – nur jetzt sichtbar */
  url: string;
}

/** Öffentliche Infos zu einem Einladungslink (Seite /invite/<token>) */
export interface ChatInvitePublic {
  appName: string;
  inviterName: string;
  conversationName: string | null;
  note: string | null;
  expiresAt: string;
  /** Anmeldung mit Passwort möglich (sonst nur Beitritt mit bestehendem Konto) */
  canRegister: boolean;
}

export interface ChatInviteAccepted {
  /** Unterhaltung, die nach dem Beitritt geöffnet wird */
  conversationId: string | null;
}
