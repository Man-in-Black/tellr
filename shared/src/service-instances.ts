/**
 * Mehrere Instanzen eines angebundenen Dienstes (Paperless-ngx, Mail-Archiver, BookStack, Zammad, Checkmk).
 *
 * Die Administration legt Instanzen an und weist sie allen Benutzern, einzelnen Benutzern oder Gruppen zu.
 * Jeder Benutzer hinterlegt je zugewiesener Instanz seinen persönlichen Token (die Rechte im Dienst gelten) und kann
 * zusätzlich eigene, nur für ihn sichtbare Instanzen anlegen.
 */

export type InstanceService = 'paperless' | 'mailarchiver' | 'bookstack' | 'zammad' | 'checkmk';

/** Instanz in der Administration */
export interface ServiceInstanceAdmin {
  id: string;
  name: string;
  baseUrl: string;
  /** Abgeschaltete Instanzen sieht niemand (Tokens bleiben gespeichert) */
  enabled: boolean;
  /** Für alle Benutzer (außer Gästen) sichtbar – zusätzlich zu den einzeln zugewiesenen */
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
  /** Wie viele Benutzer einen Token hinterlegt haben */
  credentialCount: number;
  createdAt: string;
}

export interface ServiceInstanceInput {
  name: string;
  baseUrl: string;
  enabled: boolean;
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
}

export interface ServiceAdminConfig {
  /** Modul insgesamt eingeschaltet */
  enabled: boolean;
  instances: ServiceInstanceAdmin[];
}

/** Auswahl für die Zuweisung (bei delegierten Verwaltern nur der eigene Mandant) */
export interface ServicePrincipals {
  users: { id: string; name: string; email: string }[];
  groups: { id: string; name: string }[];
}

/** Instanz aus Sicht eines Benutzers */
export interface ServiceUserInstance {
  id: string;
  name: string;
  baseUrl: string;
  /** Eigene Instanz des Benutzers (nicht von der Administration) */
  personal: boolean;
  /** Token hinterlegt und für diese Adresse gültig */
  configured: boolean;
  /** Gekürzter Token zur Wiedererkennung */
  tokenHint: string | null;
  /** BookStack: Token-ID (nicht geheim) */
  tokenId: string | null;
}

export interface ServiceUserConfig {
  enabled: boolean;
  instances: ServiceUserInstance[];
  /** Instanz, die ohne Auswahl verwendet wird (erste eingerichtete) */
  defaultInstanceId: string | null;
}

/** Zugangsdaten eines Benutzers für eine Instanz (tokenId nur bei BookStack) */
export interface ServiceCredentialInput {
  secret?: string;
  tokenId?: string;
}

export interface ServicePersonalInstanceInput extends ServiceCredentialInput {
  name: string;
  baseUrl: string;
}

export interface ServiceTestResult {
  ok: boolean;
  authenticated: boolean;
  message: string;
}

/** Höchstzahlen */
export const SERVICE_MAX_INSTANCES = 100;
export const SERVICE_MAX_PERSONAL_INSTANCES = 10;
