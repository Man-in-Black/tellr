/** Rückfrage, bevor ein gespeicherter PGP-Schlüssel durch einen anderen ersetzt wird */
import type { ReactNode } from 'react';
import type { PgpKeyConflict } from '@tellr/shared';
import { ApiError } from '@/lib/api';

/** Fingerabdruck in Vierergruppen */
export const fp = (f: string) => f.toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');

/**
 * Führt `run` aus; liegt schon ein anderer Schlüssel vor, nach Bestätigung erneut mit genau den angezeigten
 * Fingerabdrücken (findet der Server inzwischen einen anderen, fragt er wieder). undefined = abgebrochen
 */
export async function saveKeyWithConfirm<T>(run: (confirmed: string[]) => Promise<T>, confirm: (text: ReactNode, opts?: { danger?: boolean }) => Promise<boolean>): Promise<T | undefined> {
  let confirmed: string[] = [];
  for (;;) {
    try {
      return await run(confirmed);
    } catch (e) {
      const conflicts = e instanceof ApiError && e.code === 'pgp_key_replace' ? (e.details as { conflicts?: PgpKeyConflict[] } | undefined)?.conflicts : undefined;
      if (!conflicts?.length) throw e;
      const ok = await confirm(
        <div className="space-y-2">
          <p>Es ist schon ein anderer Schlüssel gespeichert. Nach dem Ersetzen verschlüsselt Tellr nur noch mit dem neuen – bitte den Fingerabdruck vorher auf einem anderen Weg prüfen, z. B. am Telefon.</p>
          {conflicts.map((c) => (
            <div key={c.email} className="text-xs">
              <b>{c.email}</b>
              <div className="break-all font-mono">bisher: {fp(c.oldFingerprint)}</div>
              <div className="break-all font-mono">neu: {fp(c.newFingerprint)}</div>
            </div>
          ))}
        </div>,
        { danger: true },
      );
      if (!ok) return undefined;
      confirmed = conflicts.map((c) => c.newFingerprint);
    }
  }
}
