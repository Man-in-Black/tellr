/** Typen für Benutzerverwaltung, Profile, 2FA, API-Tokens, Webhooks und Admin-Bereich. */
import type { LinkOpenMode, ModuleInfo, ServerEvent, User } from './app';

/* ───────────────────────────── Login ───────────────────────────── */

export type LoginResult = { user: User; twoFactorRequired?: false } | { twoFactorRequired: true; ticket: string };

/* ───────────────────────────── Profil ───────────────────────────── */

/** Wöchentliches Zeitfenster: Wochentag (0 = Sonntag) und Uhrzeiten HH:MM */
export interface WeeklyWindow {
  day: number;
  start: string;
  end: string;
}

export interface UserProfile {
  jobTitle?: string;
  department?: string;
  company?: string;
  phone?: string;
  mobile?: string;
  timezone?: string;
  locale?: string;
  bio?: string;
  /** Arbeitszeiten (in `timezone`, sonst der Zeitzone des Browsers) – für Terminsuche, Buchungsseiten und die Kalenderansicht */
  workingHours?: WeeklyWindow[];
}

export interface ProfileInfo {
  user: User;
  profile: UserProfile;
  createdAt: string;
  lastLoginAt?: string | null;
}

export interface SessionInfo {
  /** Öffentliche ID (Hash), nicht das Sitzungsgeheimnis */
  id: string;
  userAgent?: string | null;
  ip?: string | null;
  createdAt: string;
  lastSeenAt?: string | null;
  expiresAt: string;
  current: boolean;
  twoFactor: boolean;
}

/* ───────────────────────────── 2FA ───────────────────────────── */

export interface TwoFactorStatus {
  enabled: boolean;
  recoveryCodesLeft: number;
  /** Durch Richtlinie vorgeschrieben */
  required: boolean;
}

export interface TwoFactorSetup {
  secret: string;
  otpauthUrl: string;
  /** QR-Code als SVG-Markup */
  qrSvg: string;
}

/* ───────────────────────────── API & Webhooks ───────────────────────────── */

export type ApiScope = 'read' | 'write' | 'admin';

export interface ApiTokenInfo {
  id: string;
  name: string;
  /** Erkennbarer Anfang des Tokens, z. B. "kvt_ab12cd34" */
  prefix: string;
  scopes: ApiScope[];
  createdAt: string;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
}

export interface ApiTokenCreated {
  /** Nur einmalig sichtbar */
  token: string;
  info: ApiTokenInfo;
}

/** Ereignisse, die per Webhook abonniert werden können (Chat: nur neue Nachrichten, kein Tippen/Lesestatus) */
export type WebhookEvent = Exclude<
  ServerEvent['type'],
  | 'hello'
  | 'ping'
  | 'chat.message.updated'
  | 'chat.conversation'
  | 'chat.read'
  | 'chat.typing'
  | 'chat.presence'
  | 'chat.status'
  | 'chat.connection'
  | 'chat.categories'
  | 'chat.call'
  | 'meet.invite'
  | 'meet.state'
  | 'threecx.call'
  | 'timetrack.changed'
  | 'notes.changed'
  | 'booking.changed'
  | 'secret.opened'
  | 'teaminbox.comment'
  | 'teaminbox.presence'
  | 'teaminbox.notify'
  | 'mail.snooze'
  | 'mail.followup'
  | 'office.shared'
  | 'office.closed'
  | 'ai.briefing'
  | 'ai.briefing.reminder'
>;

export const WEBHOOK_EVENTS: WebhookEvent[] = ['mail.new', 'mail.changed', 'mail.triage', 'calendar.reminder', 'calendar.changed', 'account.status', 'send.status', 'chat.message', 'teaminbox.changed'];

export interface Webhook {
  id: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  active: boolean;
  createdAt: string;
  lastDeliveryAt?: string | null;
  lastStatus?: number | null;
  lastError?: string | null;
}

export interface WebhookCreated {
  webhook: Webhook;
  /** Signatur-Geheimnis (HMAC-SHA256, Header X-Tellr-Signature) – nur einmalig sichtbar */
  secret: string;
}

/* ───────────────────────────── Admin ───────────────────────────── */

export interface AdminUser extends User {
  disabled: boolean;
  createdAt: string;
  lastLoginAt?: string | null;
  /** Zuletzt aktiv in Tellr (auf ca. 5 Minuten genau) */
  lastSeenAt?: string | null;
  accountCount: number;
  sessionCount: number;
  profile: UserProfile;
  /** Gast: von wem eingeladen */
  invitedBy?: string | null;
  /** Mitglied dieser Sichtbarkeitsgruppen */
  groupIds: string[];
  /** E-Mail-Adresse vom Benutzer selbst gewählt (Registrierung, Gast-Beitritt, Profil) – keine SSO-Verknüpfung per E-Mail */
  emailSelfSet?: boolean;
  /** Anmeldung (bzw. erneute Passwortprüfung) gesperrt bis – null = nicht gesperrt */
  loginLockedUntil?: string | null;
  /** Direkt zugewiesene Rollen (ohne Rollen über Gruppen) */
  roleIds?: string[];
}

/** Vom Admin gepflegte Gruppe: Mitglieder sehen sich gegenseitig im Chat (wichtig für Gäste) */
export interface UserGroup {
  id: string;
  name: string;
  description: string | null;
  memberIds: string[];
  createdAt: string;
  /** Mandant der Gruppe – Mitglieder stammen nur aus diesem Mandanten */
  tenantId?: string;
}

/* ───────────────────────────── Mandanten ───────────────────────────── */

/** ID des Standardmandanten (Bestandsbenutzer, kann nicht gelöscht werden) */
export const DEFAULT_TENANT_ID = 'default';

/** Berechtigung „Mandanten-Admin“: verwaltet die Benutzer des eigenen Mandanten */
export const TENANT_ADMIN_PERMISSION = 'users.manage';

/** Mandant: voneinander abgeschottete Firma bzw. Team in einer Tellr-Instanz */
export interface Tenant {
  id: string;
  name: string;
  /** E-Mail-Domains (klein geschrieben) – neue Benutzer mit dieser Domain landen automatisch hier */
  domains: string[];
  createdAt: string;
  /** Anzahl Benutzer (inkl. Gäste) */
  userCount: number;
}

export interface TenantInput {
  name: string;
  domains?: string[];
}

/**
 * Was die Benutzerverwaltung für die aktuelle Person anzeigen darf (Super-Admin: alles, Mandanten-Admin: eigener Mandant).
 * assignableRoles: Rollen, die sie vergeben darf (Mandanten-Admin: nur Rollen, deren Berechtigungen sie selbst hat).
 */
export interface UserAdminScope {
  superAdmin: boolean;
  /** null = mandantenübergreifend (Super-Admin) */
  tenantId: string | null;
  tenants: Pick<Tenant, 'id' | 'name'>[];
  assignableRoles: Pick<Role, 'id' | 'name' | 'description' | 'permissions'>[];
}

/**
 * Berechtigung, die ein Modul anmeldet. Je Modul gibt es höchstens zwei:
 * `<modul>.config` (Anbindung einrichten: Adresse, Zugangsdaten, Test) und
 * `<modul>.manage` (Inhalte verwalten, z. B. Postfächer oder Nebenstellen).
 * Super-Admins (isAdmin) haben immer alle Berechtigungen.
 */
export interface PermissionInfo {
  /** z. B. "mailcow.config" */
  id: string;
  /** Modul-ID, z. B. "mailcow" */
  module: string;
  /** Anzeigename des Moduls */
  moduleName: string;
  kind: 'config' | 'manage';
  label: string;
  description?: string;
  /**
   * Wirkt instanzweit, also über alle Mandanten (z. B. Anbindungen einrichten: *.config). Sonst beschränkt
   * sich die Berechtigung auf Benutzer und Daten des eigenen Mandanten.
   */
  instanceWide?: boolean;
}

/** Rolle: Bündel von Berechtigungen, zugewiesen an Benutzer und/oder Benutzergruppen */
export interface Role {
  id: string;
  name: string;
  description: string | null;
  permissions: string[];
  userIds: string[];
  groupIds: string[];
  createdAt: string;
}

export interface RolesView {
  roles: Role[];
  /** Berechtigungen aller aktiven Module */
  permissions: PermissionInfo[];
}

/** Benutzer in Kurzform (Auswahllisten in Modul-Verwaltungen ohne Zugriff auf die Benutzerverwaltung) */
export interface UserBrief {
  id: string;
  name: string;
  email: string;
}

export interface SystemPolicies {
  allowRegistration: boolean;
  /** Zwei-Faktor-Authentifizierung für alle Benutzer verpflichtend */
  require2fa: boolean;
  /** Gültigkeit einer Sitzung in Tagen */
  sessionDays: number;
  /** Erlaubte Kontotypen (leer = alle) */
  allowedAccountTypes: string[];
  /** Maximale Anzahl Konten pro Benutzer (0 = unbegrenzt) */
  maxAccountsPerUser: number;
  usersCanCreateApiTokens: boolean;
  /** Alle Benutzer dürfen Gäste in Chats einladen (Admins immer) */
  usersCanInviteGuests: boolean;
  /**
   * Interne Ziele, die von Benutzern eingetragene Server (IMAP/SMTP, DAV, WebDAV, Chat-Dienste, Webhooks …)
   * trotzdem erreichen dürfen: Hostnamen (auch *.firma.lan), IP-Adressen oder Netze in CIDR-Schreibweise.
   * Leer = private, Loopback- und Link-Local-Adressen sind für Benutzer gesperrt (Schutz vor SSRF).
   */
  internalTargets: string[];
  /** Wie die Desktop-App fremde Links öffnet, solange der Benutzer nichts anderes wählt */
  linkOpenMode: LinkOpenMode;
  /** linkOpenMode gilt verbindlich – Benutzer können ihn nicht ändern */
  linkOpenModeEnforced: boolean;
  /** Benutzer dürfen öffentliche Buchungsseiten (Terminbuchung ohne Anmeldung) anbieten */
  bookingPagesAllowed: boolean;
  /**
   * E-Mail an Benutzer, die offline sind und Chatnachrichten nicht innerhalb der Wartezeit gelesen haben – verschickt
   * über ihr eigenes Postfach an sich selbst. Benutzer können sie abschalten bzw. eine eigene Wartezeit wählen.
   */
  chatMailEnabled: boolean;
  /** Vorgabe der Wartezeit in Minuten */
  chatMailDelayMin: number;
  /** Auch Gäste benachrichtigen – über das Postfach der einladenden Person, ohne Nachrichtentexte */
  chatMailGuests: boolean;
}

export interface AuditEntry {
  id: number;
  createdAt: string;
  action: string;
  actorId?: string | null;
  actorEmail?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  ip?: string | null;
  details?: Record<string, unknown> | null;
}

export interface AdminOverview {
  version: string;
  uptimeSec: number;
  nodeVersion: string;
  users: { total: number; admins: number; disabled: number; with2fa: number };
  sessionsActive: number;
  accounts: { total: number; byType: Record<string, number>; withErrors: number };
  scheduledPending: number;
  apiTokens: number;
  dbSizeBytes: number;
  uploadsSizeBytes: number;
  modules: ModuleInfo[];
  features: Record<string, boolean>;
  recentAudit: AuditEntry[];
}

/* ───────────────────────────── Module ein-/ausschalten ───────────────────────────── */

/**
 * Soll-Zustand eines Moduls (gilt ab dem nächsten Start):
 * active = an · disabled = im Admin-Bereich abgeschaltet ·
 * env = per TELLR_MODULES/TELLR_DISABLED_MODULES abgeschaltet (nicht schaltbar) ·
 * unavailable = technisch nicht nutzbar (z. B. S/MIME ohne openssl)
 */
export type AdminModuleStatus = 'active' | 'disabled' | 'env' | 'unavailable';

export interface AdminModuleState {
  id: string;
  name: string;
  description?: string;
  status: AdminModuleStatus;
  /** Läuft gerade (beim letzten Start geladen) */
  loaded: boolean;
  /** Soll-Zustand weicht vom laufenden ab → wirkt nach dem Neustart */
  pending: boolean;
  /** Im Admin-Bereich schaltbar */
  toggleable: boolean;
  /** Kontotypen, die das Modul bereitstellt */
  accountTypes: string[];
  /** Verbundene Konten dieser Typen (Warnung beim Abschalten) */
  accounts: number;
}

export interface AdminModulesView {
  modules: AdminModuleState[];
  /** Neustart aus der Oberfläche möglich (Container mit Restart-Richtlinie) */
  restartable: boolean;
  /** Mindestens eine Änderung wartet auf einen Neustart */
  pending: boolean;
}

/** Benanntes Netz für die Zugriffsbeschränkung (Admin → Module) */
export interface AccessNetwork {
  id: string;
  name: string;
  /** IP-Adressen und Netze (CIDR), IPv4 oder IPv6 */
  entries: string[];
}

/** Aus welchen Netzen sind welche Module erreichbar? */
export interface ModuleNetworksView {
  networks: AccessNetwork[];
  /** Beschränkbare Module mit den IDs ihrer erlaubten Netze (leer = überall erreichbar) */
  modules: { id: string; name: string; networkIds: string[]; hint?: string }[];
  /** Adresse, unter der Tellr diese Anfrage sieht */
  clientIp: string;
  /** Vorgeschalteter Proxy, dem Tellr nicht vertraut (TRUST_PROXY) – clientIp ist dann die des Proxys */
  proxyUntrusted: boolean;
  /** Zwei-Faktor-Anmeldung in Tellr eingerichtet? Ohne sie lässt sich nichts ändern */
  twoFactorEnabled: boolean;
}

/* ───────────────────────────── Dienste (OAuth-Apps, KI) ───────────────────────────── */

export type ServiceKey = 'microsoft' | 'google' | 'ai' | 'search' | 'places' | 'sso' | 'transcription' | 'office';

/** Herkunft eines Werts: im Admin-Bereich gesetzt, aus der .env oder Standardwert */
export type SettingSource = 'admin' | 'env' | 'default';

export interface ServiceFieldState {
  /** Aktueller Wert (bei Geheimnissen nie enthalten) */
  value?: string | number | boolean | null;
  secret: boolean;
  /** Ist ein (geheimer) Wert hinterlegt? */
  isSet: boolean;
  source: SettingSource;
  /** Name(n) der zugehörigen Umgebungsvariable */
  envVar: string;
  /** Wert aus der .env (nur bei nicht-geheimen Feldern) */
  envValue?: string | number | boolean | null;
  envSet: boolean;
}

export interface ServiceSettingsView {
  microsoft: Record<'clientId' | 'clientSecret' | 'tenant', ServiceFieldState>;
  google: Record<'clientId' | 'clientSecret' | 'placesApiKey', ServiceFieldState>;
  ai: Record<'enabled' | 'backend' | 'baseUrl' | 'model' | 'apiKey' | 'temperature' | 'reasoning', ServiceFieldState>;
  search: Record<'enabled' | 'url' | 'apiKey' | 'indexBodies' | 'indexAttachments' | 'maxAgeDays' | 'includeTrash' | 'syncIntervalMin', ServiceFieldState>;
  places: Record<'osmEnabled' | 'photonUrl', ServiceFieldState>;
  sso: Record<
    'enabled' | 'issuer' | 'clientId' | 'clientSecret' | 'scopes' | 'buttonLabel' | 'passwordLogin' | 'autoCreate' | 'allowedGroup' | 'adminGroup' | 'logoutAtProvider',
    ServiceFieldState
  >;
  transcription: Record<'enabled' | 'provider' | 'url' | 'model' | 'apiKey' | 'language' | 'maxMb', ServiceFieldState>;
  office: Record<'enabled' | 'url' | 'internalUrl' | 'wopiUrl', ServiceFieldState>;
  publicUrl: string;
  redirectUri: string;
  /** Redirect-URI für die Anmeldung per SSO (OIDC) */
  ssoRedirectUri: string;
}

/**
 * Änderungen: Wert setzen; `null` = Überschreibung entfernen (wieder .env/Standard);
 * leerer String bei Geheimnissen = unverändert lassen.
 */
export type ServiceSettingsPatch = { [K in ServiceKey]?: Record<string, string | number | boolean | null | undefined> };

/* ───────────────────────────── Microsoft 365: automatische App-Einrichtung ───────────────────────────── */

/** tenant = nur die eigene Organisation, multi = alle Organisationen + private Microsoft-Konten */
/**
 * Wer sich anmelden darf: tenant = nur die eigene Organisation, orgs = mehrere Organisationen
 * (ohne private Konten, ggf. auf die im Entra-Portal erlaubten Mandanten beschränkt),
 * multi = alle Microsoft-Konten inkl. privater Outlook.com-Konten.
 */
export type MsAppAudience = 'tenant' | 'orgs' | 'multi';

export type MsProvisionState = 'waiting' | 'working' | 'done' | 'failed' | 'cancelled' | 'expired';

export interface MsProvisionStep {
  label: string;
  status: 'running' | 'done' | 'warning' | 'failed';
  detail?: string;
}

/** Von Tellr automatisch angelegte bzw. aktualisierte Entra-ID-App */
export interface MsProvisionedApp {
  appId: string;
  objectId: string;
  displayName: string;
  tenantId: string;
  tenantName?: string | null;
  audience: MsAppAudience;
  /** Im Entra-Portal auf bestimmte Mandanten beschränkt: Anzahl der weiteren erlaubten Organisationen */
  allowedTenants?: number | null;
  /** Ablauf des von Tellr erzeugten geheimen Clientschlüssels */
  secretExpiresAt: string;
  /** Administratorzustimmung für die Organisation wurde erteilt */
  consentGranted: boolean;
  provisionedAt: string;
  /** Microsoft-Konto des Administrators, mit dem eingerichtet wurde */
  provisionedBy?: string | null;
  /** Link zur App im Entra-Portal */
  portalUrl: string;
}

export interface MsProvisionStatus {
  id: string;
  state: MsProvisionState;
  /** Code, den der Administrator auf der Microsoft-Seite eingibt */
  userCode?: string;
  verificationUri?: string;
  expiresAt?: string;
  /** Angemeldetes Microsoft-Konto */
  signedInAs?: string | null;
  steps: MsProvisionStep[];
  error?: string;
  result?: MsProvisionedApp;
}

export interface MsProvisionOverview {
  /** Zuletzt automatisch eingerichtete App (falls vorhanden) */
  app: MsProvisionedApp | null;
  /** Ist diese App aktuell in Tellr hinterlegt (Client-ID stimmt überein)? */
  active: boolean;
  /** Laufender oder kürzlich beendeter Vorgang des aktuellen Admins */
  job: MsProvisionStatus | null;
}
