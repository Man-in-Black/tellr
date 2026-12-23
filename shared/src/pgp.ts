/* ───────────────────────────── OpenPGP ───────────────────────────── */

/** Eigener PGP-Schlüssel (mit privatem Teil, verschlüsselt gespeichert) */
export interface PgpKeyInfo {
  id: string;
  fingerprint: string;
  /** Kurz-ID (16 Hex-Zeichen) */
  keyId: string;
  emails: string[];
  userIds: string[];
  algorithm: string;
  createdAt: string;
  expiresAt: string | null;
}

/** Öffentlicher Schlüssel eines Empfängers */
export interface PgpContactKey {
  email: string;
  fingerprint: string;
  keyId: string;
  userIds: string[];
  expiresAt: string | null;
  /** Herkunft: von Hand importiert, aus dem Web Key Directory, vom Schlüsselserver, aus einer Mail */
  source: 'import' | 'wkd' | 'keyserver' | 'mail';
  updatedAt: string;
}

/** Ergebnis einer Schlüsselsuche */
export interface PgpLookupResult {
  found: PgpContactKey[];
  /** Wo gesucht wurde, z. B. „WKD“, „keys.openpgp.org“ */
  searched: string[];
}

/** Ein anderer Schlüssel ist schon gespeichert (Fehler pgp_key_replace, details.conflicts) – Ersetzen erst nach Rückfrage */
export interface PgpKeyConflict {
  email: string;
  oldFingerprint: string;
  newFingerprint: string;
}
