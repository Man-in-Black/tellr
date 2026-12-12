/* ───────────────────────────── Firmen ───────────────────────────── */

/** Höchstzahl Angaben („Kundennummer“, „Vertrag“ …) je Firma */
export const COMPANY_MAX_FACTS = 30;
/** Höchstlänge der Firmennotiz (Klartext) */
export const COMPANY_MAX_NOTES = 20_000;

/** Eine frei benannte Angabe zur Firma, z. B. „Kundennummer: 10042“ */
export interface CompanyFact {
  label: string;
  value: string;
}

/** Eintrag der Firmenliste (aus den Kontakten des Benutzers und den gespeicherten Firmenseiten) */
export interface CompanySummary {
  /** Firmen-Domain, z. B. „muster.de“ – zugleich die ID der Firmenseite */
  domain: string;
  /** Anzeigename: gespeicherter Name, sonst der häufigste Firmenname der Kontakte, sonst die Domain */
  name: string;
  /** Kontakte des Benutzers mit Adressen dieser Domain */
  contactCount: number;
  favorite: boolean;
  /** Zuletzt vom Benutzer geöffnet (ISO) */
  lastViewedAt: string | null;
  /** Firmenseite hat Notizen oder Angaben (für alle im Mandanten) */
  hasProfile: boolean;
}

export interface CompanyContact {
  /** Verweis zum Öffnen in „Kontakte“ */
  accountId: string;
  addressBookId: string;
  id: string;
  name: string;
  jobTitle: string | null;
  department: string | null;
  emails: string[];
  phones: { type?: string; number: string }[];
}

/** Gemeinsame Angaben zur Firma (für alle Benutzer des Mandanten) */
export interface CompanyProfile {
  /** Eigener Anzeigename (null = aus den Kontakten) */
  name: string | null;
  notes: string;
  facts: CompanyFact[];
  updatedAt: string | null;
  /** Name der Person, die zuletzt geändert hat */
  updatedBy: string | null;
}

export interface CompanyDetail {
  domain: string;
  name: string;
  /** Name aus den Kontakten (Vorschlag, falls kein eigener Name gesetzt ist) */
  contactName: string | null;
  favorite: boolean;
  profile: CompanyProfile;
  contacts: CompanyContact[];
}

export interface CompanyProfileInput {
  name?: string | null;
  notes: string;
  facts: CompanyFact[];
}
