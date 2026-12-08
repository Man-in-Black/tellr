/**
 * Anrufer erkennen: Rufnummer in allen Kontakten suchen, auf die der Benutzer Zugriff hat (Konten mit
 * Kontakten und Kontaktquellen, über den Kontaktindex des Zeitstrahls) und im 3CX-Telefonbuch.
 * Verglichen werden die letzten Ziffern, damit „+49 30 1234567“, „0049301234567“ und „030 1234567“
 * zueinander passen.
 */
import type { Contact, ThreeCxCallerMatch } from '@tellr/shared';
import type { ModuleContext } from '../../core/module.js';
import { contactsByPhone, normalizeName, phoneKey, warmContactIndex } from '../../core/timeline.js';
import type { ThreeCxClient } from './client.js';
import { searchContacts } from './directory.js';

/** Mehr Treffer zeigt keine Anrufkarte sinnvoll an */
const MAX_MATCHES = 20;

const contactName = (c: Contact) => c.displayName?.trim() || [c.firstName, c.lastName].filter(Boolean).join(' ').trim() || c.company?.trim() || '';
const otherCompany = (company: string | null | undefined, name: string) => (company?.trim() && company.trim() !== name ? company.trim() : null);

/** Kontakte im Hintergrund vorladen, damit der erste Anruf nicht warten muss */
export function warmCallerIndex(ctx: ModuleContext, userId: string) {
  warmContactIndex(ctx, userId);
}

/** Alle Kontakte mit dieser Nummer – Tellr-Kontakte zuerst, dann das 3CX-Telefonbuch (ohne Namensdoppel) */
export async function lookupCaller(ctx: ModuleContext, userId: string, number: string | null, client: ThreeCxClient, cacheKey: string): Promise<ThreeCxCallerMatch[]> {
  const key = phoneKey(number);
  if (!key) return [];
  const [own, book] = await Promise.all([
    contactsByPhone(ctx, userId, number).catch((err: unknown) => {
      ctx.log.debug({ err }, '3CX: Kontakte für Anrufererkennung nicht lesbar');
      return [] as Contact[];
    }),
    // Konfigurations-API nicht freigegeben – dann eben ohne Telefonbuch
    searchContacts(client, cacheKey, '', 100_000).catch(() => []),
  ]);

  const out: ThreeCxCallerMatch[] = [];
  const names = new Set<string>();
  for (const c of own) {
    const name = contactName(c);
    if (!name) continue;
    names.add(normalizeName(name));
    out.push({ name, company: otherCompany(c.company, name), contact: { accountId: c.accountId, addressBookId: c.addressBookId, id: c.id } });
  }
  for (const c of book) {
    if (!c.name || !c.phones.some((p) => phoneKey(p.number) === key)) continue;
    // Das 3CX-Telefonbuch spiegelt oft die eigenen Kontakte – dieselbe Person nicht zweimal
    const n = normalizeName(c.name);
    if (names.has(n)) continue;
    names.add(n);
    out.push({ name: c.name, company: otherCompany(c.company, c.name) });
  }
  return out.slice(0, MAX_MATCHES);
}
