/**
 * Merkt sich, ob die Server-Adresse einer Anbindung zuletzt von einer delegierten Rolle (`<modul>.config`) statt von
 * einem Super-Admin gesetzt wurde. Solche Adressen wurden beim Speichern zwar geprüft (assertDelegatedTarget), der
 * DNS-Eintrag könnte danach aber auf ein internes Ziel umgestellt werden – Abrufe laufen dann über safeFetch.
 */
import { kv } from './db.js';
import { sameTarget } from './safe-fetch.js';

const SCOPE = 'delegated-target';

export const delegatedTarget = {
  /**
   * Nach dem Speichern einer (geänderten) Adresse: Super-Admin → vertrauenswürdig, delegierte Rolle → eingeschränkt.
   * Unveränderte Adresse (z. B. nur „aktiv“ umgeschaltet) lässt den Zustand, wie er ist.
   */
  record(key: string, user: { isAdmin: boolean }, url: string, prevUrl: string) {
    if (!url || (prevUrl && sameTarget(url, prevUrl))) return;
    if (user.isAdmin) kv.delete(SCOPE, key);
    else kv.set(SCOPE, key, true);
  },
  forget(key: string) {
    kv.delete(SCOPE, key);
  },
  /**
   * Verbindungstest: eingeschränkt (safeFetch), wenn ein Nicht-Super-Admin eine andere als die gespeicherte Adresse
   * testet oder die gespeicherte von einer delegierten Rolle stammt. Super-Admins testen neue Adressen frei.
   */
  testRestricted(key: string, user: { isAdmin: boolean }, url: string, savedUrl: string): boolean {
    const same = !!savedUrl && !!url && sameTarget(url, savedUrl);
    return user.isAdmin ? same && this.restricted(key) : this.restricted(key) || !same;
  },
  /** Adresse stammt von einer delegierten Rolle → nur über safeFetch abrufen */
  restricted(key: string): boolean {
    return !!kv.get<boolean>(SCOPE, key);
  },
};
