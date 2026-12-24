/**
 * Modul-System. Ein Modul kann
 *  - Kontotypen bereitstellen (accountTypes → Provider für Mail/Kalender/…),
 *  - eigene API-Routen unter /api/<modul-id>/… registrieren,
 *  - Hooks in den Kern einhängen (Nachrichtenansicht, Versand, neue Mails …),
 *  - Hintergrundjobs starten und eigene DB-Migrationen mitbringen.
 *
 * Neue Module werden in `src/modules/index.ts` eingetragen.
 */
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type {
  AccountSettings,
  AccountStatus,
  Capability,
  FieldDef,
} from '@tellr/shared';
import type { AppConfig } from '../config.js';
import type { DB, kv as KvStore } from './db.js';
import type { ProviderSet } from './providers.js';
import type { EventBus } from './events.js';
import type { Hooks } from './hooks.js';
import type { AccountService } from './accounts.js';
import type { MailService } from './mail-service.js';
import type { Registry } from './registry.js';
import type { ConfigSection } from './config-transfer.js';

/** Konto aus der Datenbank, Secrets bereits entschlüsselt. */
export interface AccountRecord {
  id: string;
  userId: string;
  type: string;
  name: string;
  email: string;
  color: string;
  config: Record<string, any>;
  settings: AccountSettings;
  secrets: Record<string, any>;
  enabled: boolean;
  status: AccountStatus;
  statusMessage?: string | null;
  sort: number;
  /** Die Anmeldung mit genau diesem Anmeldenamen und Server hat schon geklappt (core/login-identity.ts) */
  loginProven: boolean;
}

/** Wird an Provider übergeben – Zugriff auf Konto-Daten und Persistenz. */
export interface AccountContext {
  /** Immer aktueller Stand des Kontos */
  readonly account: AccountRecord;
  /** Secrets zusammenführen und verschlüsselt speichern (z. B. erneuerte Tokens) */
  setSecrets(patch: Record<string, unknown>): void;
  /** Nicht-geheime Konfiguration zusammenführen und speichern */
  setConfig(patch: Record<string, unknown>): void;
  setStatus(status: AccountStatus, message?: string | null): void;
  log: FastifyBaseLogger;
}

/** Ergebnis einer Konto-Einrichtung (OAuth-Callback oder Formular). */
export interface AccountSetupResult {
  email: string;
  name: string;
  config?: Record<string, unknown>;
  secrets: Record<string, unknown>;
  settings?: Partial<AccountSettings>;
  /** Vorschlag für die Kontofarbe */
  color?: string;
}

export interface OAuthHandler {
  /** features: zusätzliche Funktionen, für die weitere Berechtigungen nötig sind (z. B. "chat" für Teams) */
  getAuthorizeUrl(p: { state: string; redirectUri: string; codeChallenge: string; loginHint?: string; features?: string[] }): string;
  handleCallback(p: { code: string; redirectUri: string; codeVerifier: string; features?: string[] }): Promise<AccountSetupResult>;
  /** Administratorzustimmung für eine ganze Organisation, z. B. Microsoft Entra ID */
  adminConsent?: {
    /** Möglich? (z. B. nicht ohne konfigurierte App) */
    available(): boolean;
    /** Auch für fremde Organisationen? (nicht, wenn die App nur für die eigene Organisation eingerichtet ist) */
    otherTenants?(): boolean;
    /** Zustimmungs-URL; tenant = Mandanten-ID/Domain oder leer für "Organisation des Admins" */
    url(p: { tenant?: string; redirectUri: string; state?: string }): string;
    /**
     * Bedeutet die Fehlermeldung "Organisation hat (noch) nicht zugestimmt"? Liefert den Mandanten.
     * knownTenant: Mandant des bereits verbundenen Kontos, falls die Meldung keinen nennt.
     */
    tenantFromError(message: string, knownTenant?: string): string | null;
  };
}

/** Wer richtet ein – und (beim Ändern der Zugangsdaten) mit welcher bisherigen Konfiguration */
export interface AccountSetupOptions {
  userId: string;
  prev?: Record<string, unknown>;
}

export interface AccountTypeDefinition {
  type: string;
  label: string;
  description?: string;
  icon?: string;
  capabilities: Capability[];
  auth: 'oauth' | 'form';
  /** Felder für die Einrichtung per Formular */
  fields?: FieldDef[];
  /** Felder für einen bestimmten Benutzer (z. B. nur ihm zugewiesene Server); Standard: fields */
  fieldsFor?(userId: string): FieldDef[];
  /** Zusätzliche, später änderbare Einstellungen (landen in account.settings) */
  settingsFields?: FieldDef[];
  /** Ist der Typ nutzbar (z. B. OAuth-Client konfiguriert)? Standard: true */
  isConfigured?(): boolean;
  oauth?: OAuthHandler;
  /** Formular-Einrichtung: Werte prüfen, Verbindung testen, Config/Secrets trennen */
  setup?(values: Record<string, unknown>, opts?: AccountSetupOptions): Promise<AccountSetupResult>;
  /**
   * Konfiguration aus einer Konfigurationsdatei (Import) übernehmen: ohne Anmeldung so neu ableiten wie setup() und
   * modul-eigene Felder nie ungeprüft aus der vom Benutzer veränderbaren Datei übernehmen. null = ungültig (überspringen).
   * trusted: Gesamtimport durch die Administration; prev: Konfiguration des Kontos, das aktualisiert wird.
   */
  importConfig?(config: Record<string, unknown>, opts: { trusted: boolean; prev?: Record<string, unknown> }): Record<string, unknown> | null;
  /** Tatsächliche Fähigkeiten eines Kontos (falls abhängig von der Konfiguration) */
  getCapabilities?(account: AccountRecord): Capability[];
  createProviders(ctx: AccountContext): ProviderSet;
}

export interface ModuleContext {
  config: AppConfig;
  db: DB;
  kv: typeof KvStore;
  log: FastifyBaseLogger;
  bus: EventBus;
  hooks: Hooks;
  accounts: AccountService;
  mail: MailService;
  registry: Registry;
}

export interface ServerModule {
  id: string;
  name: string;
  description?: string;
  /** Feature-Flags fürs Frontend (z. B. "ai", "smime", "push") */
  features?: string[];
  /** Ob das Modul aktiv ist (z. B. abhängig von Umgebungsvariablen). Standard: true */
  isEnabled?(): boolean;
  migrations?: { id: string; sql: string }[];
  accountTypes?: AccountTypeDefinition[];
  /** Routen werden unter /api/<id>/… registriert, Login ist automatisch erforderlich */
  routes?(app: FastifyInstance, ctx: ModuleContext): void | Promise<void>;
  /** Nach dem Laden aller Module (Hooks, Hintergrundjobs) */
  init?(ctx: ModuleContext): void | Promise<void>;
  shutdown?(): void | Promise<void>;
  /** Abschnitte für Export/Import der Konfiguration (Admin-Konfiguration, persönliche Zugangsdaten …) */
  configSections?: ConfigSection[];
  /**
   * Berechtigungen, die sich über Rollen vergeben lassen (ID = `<modul>.<kind>`). Routen prüfen sie mit
   * requirePermission(req, '<modul>.config') – Super-Admins dürfen immer alles.
   */
  permissions?: ModulePermission[];
  /** false: Zugriff lässt sich nicht auf Netze beschränken (reine Verwaltung). Standard: true, siehe core/module-access.ts */
  networkRestrictable?: boolean;
}

/**
 * Berechtigung eines Moduls: config = Anbindung einrichten (Adresse, Zugangsdaten, Test),
 * manage = Inhalte verwalten (Postfächer, Nebenstellen …). Ohne label die Standardbeschriftung.
 */
export interface ModulePermission {
  kind: 'config' | 'manage';
  label?: string;
  description?: string;
  /** Wirkt über alle Mandanten (Standard: bei config ja, bei manage nein – manage-Routen begrenzen auf den Mandanten) */
  instanceWide?: boolean;
}

export function defineModule(m: ServerModule): ServerModule {
  return m;
}
