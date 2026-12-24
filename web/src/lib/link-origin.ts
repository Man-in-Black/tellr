/**
 * Eigene Adresse für Externe (PUBLIC_LINK_URL): Meeting-Links zeigen dorthin, gehören aber zu diesem Tellr.
 * Wird mit der App-Info gesetzt, damit auch Funktionen ohne React-Kontext eigene Links erkennen.
 */
let linkOrigin: string | null = null;

export function setLinkOrigin(url: string | undefined): void {
  try {
    linkOrigin = url ? new URL(url).origin : null;
  } catch {
    linkOrigin = null;
  }
}

/** Zeigt die Adresse auf dieses Tellr (aufgerufene Adresse oder die für Externe)? */
export const isOwnOrigin = (origin: string) => origin === window.location.origin || (linkOrigin !== null && origin === linkOrigin);
