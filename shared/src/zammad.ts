/**
 * Typen der Zammad-Anbindung (https://zammad.org): Tickets ansehen und bearbeiten, Tickets aus Mails anlegen,
 * Tickets im Kontakt-Verlauf, auf der Anrufkarte, in der Suche und als Wissensquelle der KI.
 */

/** Status, Priorität, Gruppe … */
export interface ZammadNamed {
  id: number;
  name: string;
}

/** Ticketstatus mit Art (new, open, pending reminder, pending close, closed, merged, removed) */
export interface ZammadState extends ZammadNamed {
  type: string;
}

/** Ansicht aus Zammad („Meine zugewiesenen Tickets“, „Offene Tickets“ …) */
export interface ZammadOverview {
  /** Kennung der Ansicht (`link` in Zammad) */
  link: string;
  name: string;
  count: number;
}

export interface ZammadUserRef {
  id: number;
  name: string;
  email: string | null;
  organization: string | null;
}

export interface ZammadMe {
  id: number;
  name: string;
  email: string | null;
  /** Darf Tickets bearbeiten (Agent); sonst nur Kunde */
  agent: boolean;
}

export interface ZammadMeta {
  me: ZammadMe;
  states: ZammadState[];
  priorities: ZammadNamed[];
  groups: ZammadNamed[];
}

export interface ZammadStatus {
  me: ZammadMe;
  overviews: ZammadOverview[];
}

export interface ZammadTicket {
  id: number;
  number: string;
  title: string;
  stateId: number | null;
  state: string | null;
  /** Art des Status (siehe ZammadState.type) */
  stateType: string | null;
  priorityId: number | null;
  priority: string | null;
  groupId: number | null;
  group: string | null;
  /** null = nicht zugewiesen */
  owner: ZammadUserRef | null;
  customer: ZammadUserRef | null;
  organization: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  /** Wiedervorlage bei „warten auf …“ */
  pendingTime: string | null;
  articleCount: number | null;
  /** Noch nicht geschlossen */
  open: boolean;
  /** Ticket in der Zammad-Oberfläche */
  url: string;
}

export interface ZammadTicketList {
  tickets: ZammadTicket[];
  count: number;
  page: number;
  pageSize: number;
}

export interface ZammadAttachment {
  id: number;
  filename: string;
  size: number;
  contentType: string;
}

export interface ZammadArticle {
  id: number;
  from: string | null;
  to: string | null;
  cc: string | null;
  subject: string | null;
  /** Inhalt als HTML (im Browser vor der Anzeige bereinigen) */
  html: string;
  internal: boolean;
  /** Customer, Agent, System */
  sender: string | null;
  /** email, note, phone, web … */
  type: string | null;
  createdAt: string | null;
  createdBy: string | null;
  attachments: ZammadAttachment[];
}

export interface ZammadTicketDetail {
  ticket: ZammadTicket;
  articles: ZammadArticle[];
  tags: string[];
}

/** Änderung am Ticket (nur gesetzte Felder) */
export interface ZammadTicketUpdate {
  title?: string;
  stateId?: number;
  priorityId?: number;
  groupId?: number;
  /** null = Zuweisung aufheben */
  ownerId?: number | null;
  /** Wiedervorlage (ISO) bei „warten auf …“ */
  pendingTime?: string | null;
}

/** Antwort per E-Mail (Zammad versendet sie) oder Notiz */
export interface ZammadArticleInput {
  kind: 'note' | 'email' | 'phone';
  html: string;
  internal: boolean;
  to?: string;
  cc?: string;
  subject?: string;
  /** Vorher über POST /api/uploads hochgeladen */
  uploadIds?: string[];
  /** Gleichzeitig am Ticket ändern */
  update?: ZammadTicketUpdate;
}

export interface ZammadCreateInput {
  title: string;
  groupId: number;
  /** Adresse des Kunden – unbekannte legt Zammad als neuen Kunden an */
  customer: string;
  stateId?: number;
  priorityId?: number;
  /** true = mir zuweisen */
  assignToMe?: boolean;
  /** Erster Artikel: Notiz (Standard), Telefonnotiz oder E-Mail an den Kunden (Zammad versendet sie) */
  kind: 'note' | 'phone' | 'email';
  html: string;
  internal?: boolean;
  uploadIds?: string[];
}

/** Ticket aus einer Mail anlegen bzw. die Mail an ein Ticket hängen */
export interface ZammadFromMailInput {
  mail: { accountId: string; folderId: string; messageId: string };
  /** Bestehendes Ticket (anhängen) – sonst neues Ticket */
  ticketId?: number;
  title?: string;
  groupId?: number;
  stateId?: number;
  priorityId?: number;
  assignToMe?: boolean;
  /** Kunde abweichend vom Absender */
  customer?: string;
  /** Anhänge der Mail übernehmen */
  attachments: boolean;
  /** Als interne Notiz statt als eingehende Kunden-Mail */
  asNote?: boolean;
}

export interface ZammadFromMailResult {
  ticket: ZammadTicket;
  /** Anhänge, die wegen der Größe weggelassen wurden */
  skippedAttachments: string[];
}

/** Treffer der Benutzersuche (Kunde, Besitzer) */
export interface ZammadUserHit extends ZammadUserRef {
  agent: boolean;
}
