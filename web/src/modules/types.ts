/**
 * Frontend-Modul-System. Jedes Feature (Mail, Kalender, KI, S/MIME …) ist ein
 * WebModule und kann Navigation, Routen und Erweiterungen für andere Bereiche
 * beisteuern. Neue Module in `modules/index.ts` eintragen.
 */
import type { ComponentType, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { QueryClient } from '@tanstack/react-query';
import type { AppInfo, AccountInfo, CalendarEvent, ChatAttachment, ChatMessage, ChatSystemEvent, ChatUser, TtEntry, TtLink } from '@tellr/shared';
import type {
  AttachmentExtensionProps,
  ComposerAttachSource,
  ComposerExtensionProps,
  ConversationExtensionProps,
  MessageExtensionProps,
  MessageListBadgeProps,
  MessageListFilterDef,
  MessageListToolbarProps,
} from '@/features/mail/extension-types';

export interface NavItem {
  /** Pfad ohne führenden Slash, z. B. "mail" */
  path: string;
  label: string;
  icon: LucideIcon;
  /** Sortierung in der Navigationsleiste */
  order: number;
  /** React-Hook, der eine Zahl für ein Badge liefert (z. B. ungelesene Chatnachrichten); 0 = kein Badge */
  useBadge?: () => number;
  /**
   * Ziel beim Wechsel aus einem anderen Bereich (z. B. zuletzt offener Mailordner); null = `/${path}`.
   * Ist der Bereich schon offen, führt der Eintrag weiter auf `/${path}`.
   */
  lastPath?: () => string | null;
  /**
   * Statusanzeige (z. B. laufender Timer), rendert null, wenn nichts anliegt:
   * 'rail' = unter dem Eintrag in der ausgeklappten Leiste, 'dot' = Markierung am Symbol der
   * eingeklappten Leiste, 'icon' = Markierung am Symbol der mobilen Navigation
   */
  Status?: ComponentType<{ variant: 'rail' | 'dot' | 'icon' }>;
  /** Ein Satz, was der Bereich ist – für den Rundgang im Einrichtungsassistenten */
  description?: string;
}

/** Globale Aktion ohne eigene Seite (z. B. KI-Chat öffnen): Seitenleiste, Befehlspalette, mobil im „Mehr“-Menü */
export interface ShellAction {
  id: string;
  label: string;
  icon: LucideIcon;
  order: number;
  /** Zusätzliche Suchbegriffe für die Befehlspalette */
  keywords?: string;
  run: () => void;
  /** React-Hook: true, solange die Aktion „an“ ist (z. B. Panel geöffnet) */
  useActive?: () => boolean;
  /** Aus einem SidePanelDef erzeugt – am Desktop steckt sie in der Leiste rechts, nicht links */
  sidePanel?: boolean;
  /** Ein Satz, was die Aktion tut – für den Rundgang im Einrichtungsassistenten */
  description?: string;
}

/**
 * Panel in der Seitenleiste rechts (wie bei Gmail): eingeklappt ein Symbol in der schmalen
 * Leiste, aufgeklappt ein Reiter unten. Der Inhalt wird erst beim Aufklappen geladen und
 * bringt seinen eigenen Kopf mit; Anpinnen und Einklappen übernimmt die Leiste.
 */
export interface SidePanelDef {
  /** Eindeutig, z. B. "calendar" – öffnen per openSidePanel(id) */
  id: string;
  label: string;
  icon: LucideIcon;
  order: number;
  component: ComponentType;
  /** Name als Aktion (Befehlspalette, mobil „Mehr“); Standard: „<label>-Leiste“ */
  actionLabel?: string;
  /** Zusätzliche Suchbegriffe für die Befehlspalette */
  keywords?: string;
  /** React-Hook für ein Badge am Symbol (z. B. ungelesene Chatnachrichten); 0 = keins */
  useBadge?: () => number;
  /** Markierung am Symbol (z. B. Play-Zeichen bei laufendem Timer); small = Reiter unten im Panel */
  Status?: ComponentType<{ small?: boolean }>;
  /** Ein Satz, wofür die Leiste gut ist – für den Rundgang im Einrichtungsassistenten */
  description?: string;
}

/** Erweiterung an einem Zeiteintrag (z. B. Ticket verknüpfen) */
export interface TimeEntryExtensionProps {
  entry: TtEntry;
  /** Verknüpfung hinzufügen; markDone setzt zusätzlich das erste Status-Schlagwort (z. B. „gebucht“) */
  addLink: (link: TtLink, opts?: { markDone?: boolean }) => Promise<void>;
  /** Name des ersten Status-Schlagworts (z. B. „gebucht“) oder null */
  doneTag: string | null;
  compact?: boolean;
}

/** Erweiterung im Kopf eines Tages der Zeiterfassung (z. B. Tickets für alle Einträge zuordnen) */
export interface TimeDayExtensionProps {
  /** Tag als yyyy-MM-dd */
  day: string;
  entries: TtEntry[];
  /** Verknüpfung an einem Eintrag hinzufügen; markDone setzt zusätzlich das erste Status-Schlagwort */
  addLink: (entry: TtEntry, link: TtLink, opts?: { markDone?: boolean }) => Promise<void>;
  doneTag: string | null;
  compact?: boolean;
}

/**
 * Kachel auf der Startseite „Mein Tag“. Die Komponente bringt ihren Inhalt mit (am besten in <HomeCard>
 * aus features/home/HomeCard) und rendert null, wenn sie nichts zu zeigen hat bzw. nicht eingerichtet ist.
 */
export interface HomeWidget {
  /** Eindeutig, z. B. "calendar" */
  id: string;
  title: string;
  /** Reihenfolge (klein = weiter oben/links) */
  order: number;
  component: ComponentType;
  /** Breite Kachel (zwei Spalten am Desktop) */
  wide?: boolean;
}

/** Firma (Domain) für Erweiterungen der Firmenseite und der Anrufkarte */
export interface CompanyExtensionProps {
  /** Firmen-Domain, z. B. „muster.de“ */
  domain: string;
  /** Anzeigename der Firma */
  name: string;
  /** Schmale Darstellung (Anrufkarte) */
  compact?: boolean;
}

/**
 * Abschnitt auf der Firmenseite (z. B. Monitoring, Fernwartung). Die Komponente bringt ihren Rahmen mit
 * (am besten <CompanyCard> aus features/companies/CompanyCard) und rendert null, wenn sie nichts beizutragen hat.
 */
export interface CompanyPanel {
  id: string;
  /** Reihenfolge (klein = weiter oben) */
  order: number;
  component: ComponentType<CompanyExtensionProps>;
}

/** Erweiterung im Detail eines Termins (z. B. „Als Zeit buchen“) */
export interface EventExtensionProps {
  event: CalendarEvent;
  /** Detailansicht schließen */
  onClose: () => void;
}

/** Dialog, der Links einfügt (z. B. Wiki-Seiten im Chat) */
export interface LinkSourceDialogProps {
  open: boolean;
  onClose: () => void;
  /** Link an der Cursorposition einfügen */
  insertLink: (name: string, url: string) => void;
  /** Unterhaltung, in die gerade geschrieben wird (verbundene Dienste: x~…) */
  conversationId?: string;
}

/** Zusätzlicher Eintrag im Menü „Anhängen“ der Chat-Eingabe (z. B. „Wiki-Seite verlinken …“) */
export interface ChatLinkSource {
  id: string;
  label: string;
  icon: ReactNode;
  dialog: ComponentType<LinkSourceDialogProps>;
}

/** Darstellung einer Chat-Systemnachricht mit eigenem Ereignis (z. B. 'recording' = Aufnahme-Karte des Moduls meet) */
export interface ChatSystemMessageProps {
  message: ChatMessage;
  event: ChatSystemEvent;
  me: string | undefined;
  users: Map<string, ChatUser>;
}

export interface ChatSystemRenderer {
  /** ChatSystemEvent.action, für die die Komponente zuständig ist */
  action: ChatSystemEvent['action'];
  component: ComponentType<ChatSystemMessageProps>;
}

/** Erweiterung unter den Datei-Anhängen einer Tellr-Chat-Nachricht (z. B. „Transkribieren“ bei Audio) */
export interface ChatAttachmentExtensionProps {
  message: ChatMessage;
  attachment: ChatAttachment;
  /** Eigene Nachricht (andere Farben der Blase) */
  mine: boolean;
}

export interface RouteDef {
  /** z. B. "mail/*" */
  path: string;
  element: ReactNode;
}

export interface SettingsSection {
  id: string;
  label: string;
  icon?: LucideIcon;
  order: number;
  component: ComponentType;
  /**
   * Schritt im Einrichtungsassistenten (Einstellungen → Einrichtung): Der Assistent zeigt die Anleitung und darunter
   * genau diesen Abschnitt zum Einstellen. Ohne Angabe taucht der Abschnitt im Assistenten nicht auf.
   */
  onboarding?: OnboardingGuide;
}

/** Gruppen im Einrichtungsassistenten (Reihenfolge siehe features/onboarding/steps) */
export type OnboardingGroup = 'basics' | 'mail' | 'together' | 'connect' | 'ai' | 'more';

export interface OnboardingGuide {
  group: OnboardingGroup;
  /** Reihenfolge im Assistenten (Standard: order des Abschnitts) */
  order?: number;
  /** Ein, zwei Sätze: was ist das, wofür braucht man es */
  intro: string;
  /** Kurze Anleitung bzw. was sich hier einstellen lässt */
  points?: string[];
  /** Nur ein Hinweis, kein Muss (z. B. API-Schlüssel) – wird als „optional“ gekennzeichnet */
  optional?: boolean;
  /**
   * React-Hook: true, sobald der Abschnitt erkennbar eingerichtet ist (z. B. Konto vorhanden). Der Schritt gilt dann
   * als erledigt, auch ohne Klick. Darf Abfragen auslösen, muss Fehler aber selbst als false werten.
   */
  useConfigured?: () => boolean;
}

/**
 * Abschnitt im Admin-Bereich. permission: Berechtigung(en) aus Rollen, mit denen der Abschnitt sichtbar ist
 * (eine genügt, z. B. ['mailcow.config', 'mailcow.manage']) – ohne Angabe nur für Super-Admins.
 */
export interface AdminSection extends SettingsSection {
  permission?: string | string[];
}

/** Ein Treffer der zentralen Suche (Strg/⌘ + K) */
export interface SearchHit {
  /** Eindeutig innerhalb der Quelle */
  id: string;
  label: string;
  /** Label mit Treffer-Markierungen (HIGHLIGHT_START/END, siehe Highlighted) */
  highlight?: string;
  /** Kleiner Zusatz rechts (Absender, Datum, Ordner …) */
  hint?: string;
  icon?: ReactNode;
  /** Ziel in der App … */
  to?: string;
  /** … oder eine eigene Aktion (z. B. externen Link öffnen) */
  run?: () => void;
}

export interface SearchGroup {
  hits: SearchHit[];
  /** Überschrift statt des Quellennamens, z. B. mit Trefferzahl */
  title?: string;
  /** Eintrag „Alle Treffer anzeigen“ am Ende der Gruppe */
  more?: { label?: string; to: string };
}

export interface SearchContext {
  signal: AbortSignal;
  qc: QueryClient;
  features: Record<string, boolean>;
  /** Angemeldete Person */
  userId?: string;
}

/**
 * Quelle der zentralen Suche: Die Befehlspalette fragt alle aktiven Quellen parallel ab
 * und zeigt die Treffer gruppiert an. Fehler (z. B. kein Token hinterlegt) blenden die Gruppe still aus.
 */
export interface SearchProvider {
  id: string;
  /** Gruppenüberschrift, z. B. „Kontakte“ */
  label: string;
  /** Reihenfolge der Gruppen (klein = weiter oben) */
  order: number;
  /** Mindestlänge des Suchbegriffs (Standard 2) */
  minLength?: number;
  search(q: string, ctx: SearchContext): Promise<SearchHit[] | SearchGroup>;
}

export interface ModuleActivationContext {
  app: AppInfo;
  accounts: AccountInfo[];
}

export interface WebModule {
  id: string;
  /** Nur aktiv, wenn der Server dieses Feature-Flag meldet (AppInfo.features) */
  feature?: string;
  /** Feinere Aktivierungslogik, z. B. "nur wenn ein Konto Meetings kann" */
  isActive?(ctx: ModuleActivationContext): boolean;
  nav?: NavItem[];
  routes?: RouteDef[];
  /** Globale Aktionen (siehe ShellAction) */
  actions?: ShellAction[];
  /** Panels der Seitenleiste rechts (siehe SidePanelDef) */
  sidePanels?: SidePanelDef[];
  /**
   * Eigenständige Fenster ohne Navigationsleiste (z. B. Verfassen im Popup).
   * Pfade liegen unter "window/", z. B. "window/compose".
   */
  windows?: RouteDef[];
  /** Einstellungsseiten (für jeden Benutzer) */
  settings?: SettingsSection[];
  /** Seiten im Admin-Bereich (nur Administratoren), z. B. Integrationen */
  admin?: AdminSection[];
  /** Buttons in der Werkzeugleiste des Editors (z. B. KI, Teams-Meeting) */
  composerToolbar?: ComponentType<ComposerExtensionProps>[];
  /** Zusätzliche Optionen im Verfassen-Dialog (z. B. S/MIME-Schalter) */
  composerOptions?: ComponentType<ComposerExtensionProps>[];
  /** Weitere Quellen im Menü „Anhängen“ des Editors (z. B. Paperless) */
  composerAttachSources?: ComposerAttachSource[];
  /** Weitere Einträge im Menü „Anhängen“ der Chat-Eingabe, die Links einfügen (z. B. BookStack) */
  chatLinkSources?: ChatLinkSource[];
  /** Eigene Darstellung von Chat-Systemnachrichten (z. B. Aufnahme-Karte) */
  chatSystemMessages?: ChatSystemRenderer[];
  /** Erweiterungen an Datei-Anhängen im Tellr-Chat (z. B. Transkription von Audio) */
  chatAttachmentExtras?: ComponentType<ChatAttachmentExtensionProps>[];
  /** Knöpfe an Mail-Anhängen in der Nachrichtenansicht (z. B. „An Paperless senden“) */
  attachmentActions?: ComponentType<AttachmentExtensionProps>[];
  /** Aktionen in der Nachrichtenansicht (z. B. "Zusammenfassen") */
  messageActions?: ComponentType<MessageExtensionProps>[];
  /** Hinweise/Banner über dem Nachrichteninhalt (z. B. S/MIME-Status) */
  messageBanners?: ComponentType<MessageExtensionProps>[];
  /** Aktionen für eine ganze Unterhaltung (z. B. KI-Zusammenfassung des Verlaufs) */
  conversationActions?: ComponentType<ConversationExtensionProps>[];
  /** Kennzeichen an Zeilen der Mailliste (z. B. Zuständige und Status im Team-Posteingang) */
  messageListBadges?: ComponentType<MessageListBadgeProps>[];
  /** Zusätzliche clientseitige Filter der Mailliste (Auswahl über messageListToolbar) */
  messageListFilters?: MessageListFilterDef[];
  /** Knöpfe/Menüs in der Werkzeugleiste der Mailliste (z. B. Filter „Mir zugewiesen“) */
  messageListToolbar?: ComponentType<MessageListToolbarProps>[];
  /** Knöpfe an jedem Zeiteintrag der Zeiterfassung (z. B. Ticket oder Lead verknüpfen) */
  timeEntryActions?: ComponentType<TimeEntryExtensionProps>[];
  /** Knöpfe im Kopf eines Tages der Zeiterfassung (z. B. Tickets automatisch zuordnen) */
  timeDayActions?: ComponentType<TimeDayExtensionProps>[];
  /** Kacheln der Startseite „Mein Tag“ (siehe HomeWidget) */
  homeWidgets?: HomeWidget[];
  /** Knöpfe im Detail eines Termins (z. B. „Als Zeit buchen“) */
  eventActions?: ComponentType<EventExtensionProps>[];
  /** Abschnitte der Firmenseite (siehe CompanyPanel) */
  companyPanels?: CompanyPanel[];
  /**
   * Knöpfe bzw. kompakte Hinweise zu einer Firma: im Kopf der Firmenseite und (compact) auf der Anrufkarte,
   * z. B. Fernwartung starten oder Monitoring-Probleme; rendert null, wenn nichts anliegt
   */
  companyActions?: ComponentType<CompanyExtensionProps>[];
  /** Quellen der zentralen Suche in der Befehlspalette (siehe SearchProvider) */
  search?: SearchProvider[];
  /** Wird einmal nach dem Login gerendert (unsichtbare Dienste, z. B. Benachrichtigungen) */
  services?: ComponentType[];
}
