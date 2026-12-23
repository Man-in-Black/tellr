/* ───────────────────────────── Office-Editor (Collabora Online über WOPI) ───────────────────────────── */

/** Was der Editor auf diesem Server kann (aus der Discovery von Collabora) */
export interface OfficeCapabilities {
  /** Dateiendungen (klein, ohne Punkt), die sich bearbeiten lassen */
  edit: string[];
}

/** Ergebnis von „Bearbeiten“ an einer Datei: Kennung des Dokuments in Tellr */
export interface OfficeOpenResult {
  fileId: string;
}

export interface OfficeParticipant {
  id: string;
  name: string;
  avatarUrl?: string | null;
}

/** Unterhaltung, in die ein Dokument geteilt wurde */
export interface OfficeChatGrant {
  id: string;
  name: string;
}

/** Alles, was die Editor-Seite zum Laden des Dokuments braucht */
export interface OfficeSession {
  fileId: string;
  name: string;
  /** Adresse des Editors (urlsrc aus der Discovery + WOPISrc); per Formular-POST mit access_token laden */
  actionUrl: string;
  accessToken: string;
  /** Ablauf des Tokens in ms seit 1970 (Parameter access_token_ttl) */
  accessTokenTtl: number;
  /** Ursprung des Editors (für postMessage) */
  editorOrigin: string;
  owner: OfficeParticipant;
  isOwner: boolean;
  /** Personen, die das Dokument zusätzlich bearbeiten dürfen */
  grants: OfficeParticipant[];
  /** Unterhaltungen, deren Mitglieder mitbearbeiten dürfen (nur für den Besitzer gefüllt) */
  chatGrants: OfficeChatGrant[];
  /** Link zur Datei beim Anbieter (falls bekannt) */
  webUrl?: string;
  /** Alle aus der Organisation dürfen über den Link mitbearbeiten */
  linkAccess: boolean;
}

/** Ansicht nur zum Lesen (z. B. Mail-Anhang): Editor-Adresse und Token wie bei OfficeSession, ohne Freigaben */
export interface OfficeViewSession {
  name: string;
  /** Adresse des Editors; per Formular-POST mit access_token laden */
  actionUrl: string;
  accessToken: string;
  /** Ablauf des Tokens in ms seit 1970 */
  accessTokenTtl: number;
  /** Ursprung des Editors (für postMessage) */
  editorOrigin: string;
}

/** Eintrag der Liste zuletzt geöffneter Dokumente */
export interface OfficeDocument {
  fileId: string;
  name: string;
  isOwner: boolean;
  updatedAt: string;
}

/** Datenkanal im Anruf: Dokument für alle geöffnet */
export const MEET_TOPIC_OFFICE = 'tellr.office';

/** Ergebnis des Verbindungstests im Admin-Bereich */
export interface OfficeTestResult {
  ok: boolean;
  error?: string;
  /** Anzahl bearbeitbarer Dateiendungen */
  editable?: number;
  /** Produktname laut Discovery (z. B. Collabora Online) */
  product?: string;
}
