/* ───────────────────────────── Sichere Einmal-Links ───────────────────────────── */

/**
 * Zugangsdaten u. Ä. sicher weitergeben: Der Inhalt wird im Browser verschlüsselt (AES-256-GCM), der Schlüssel steht
 * nur im Fragment des Links (#…) und erreicht den Server nie. Nach dem letzten erlaubten Abruf bzw. nach Ablauf
 * löscht der Server den verschlüsselten Inhalt.
 */

/** Höchstgröße des verschlüsselten Inhalts (Base64url) */
export const SECRET_MAX_CIPHERTEXT = 96 * 1024;
/** Längste Gültigkeit in Stunden (30 Tage) */
export const SECRET_MAX_HOURS = 24 * 30;
export const SECRET_MAX_VIEWS = 10;

export interface SecretLinkCreateInput {
  /** AES-GCM-Chiffrat (Base64url) */
  ciphertext: string;
  /** Nonce (Base64url, 12 Byte) */
  iv: string;
  /** Salz der Passphrase (Base64url) – null ohne Passphrase */
  salt: string | null;
  /** Eigene Beschreibung (nur für den Ersteller sichtbar), z. B. „WLAN Muster GmbH“ */
  label: string;
  expiresInHours: number;
  maxViews: number;
}

export type SecretLinkStatus = 'active' | 'used' | 'expired' | 'revoked';

/** Eigener Link in der Übersicht */
export interface SecretLinkInfo {
  id: string;
  label: string;
  createdAt: string;
  expiresAt: string;
  maxViews: number;
  views: number;
  lastOpenedAt: string | null;
  status: SecretLinkStatus;
  /** Adresse ohne Schlüssel (der Schlüssel ist nur beim Anlegen bekannt) */
  url: string;
}

/** Öffentliche Angaben vor dem Abruf (verbraucht keinen Abruf) */
export interface SecretLinkPublicMeta {
  senderName: string;
  hasPassphrase: boolean;
  expiresAt: string;
  remainingViews: number;
}

/** Verschlüsselter Inhalt beim Abruf */
export interface SecretLinkPayload {
  ciphertext: string;
  iv: string;
  salt: string | null;
  /** Danach noch mögliche Abrufe */
  remainingViews: number;
}
