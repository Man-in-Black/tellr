/**
 * Zuordnung von Absendern über die Domain (z. B. zu Kunden oder Leads):
 * Freemail-Domains taugen dafür nicht – dort teilen sich fremde Personen eine Domain.
 */
import { FREEMAIL_DOMAINS } from '@tellr/shared';

export const FREEMAIL: Set<string> = new Set(FREEMAIL_DOMAINS);

export const domainOf = (email: string) => email.slice(email.lastIndexOf('@') + 1).toLowerCase();

/** Darf über die Domain zugeordnet werden? Nicht bei Freemailern und nicht bei der eigenen Domain */
export const domainMatchable = (domain: string, ownEmail: string) => !!domain && !FREEMAIL.has(domain) && domain !== domainOf(ownEmail);
