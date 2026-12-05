/**
 * Team-Posteingang: gemeinsamer Bearbeitungsstand für Mails in einem geteilten Postfach
 * (freigegebenes Microsoft-Postfach, dasselbe IMAP-Postfach bei mehreren Benutzern …).
 *
 * Jede Person hat das Postfach mit eigener Kontoverbindung eingebunden – die Provider-IDs
 * unterscheiden sich also. Der benutzerübergreifende Schlüssel einer Nachricht ist daher
 * Team-Postfach + Message-ID-Header (Rückfall ohne Message-ID: Hash aus Absender, Betreff, Datum).
 */

export type TeamStatus = 'open' | 'progress' | 'waiting' | 'done';

export const TEAM_STATUSES: TeamStatus[] = ['open', 'progress', 'waiting', 'done'];

export const TEAM_STATUS_LABELS: Record<TeamStatus, string> = {
  open: 'Offen',
  progress: 'In Arbeit',
  waiting: 'Wartet',
  done: 'Erledigt',
};

/** Status nach dem Senden einer Antwort aus dem Team-Postfach (Einstellung je Postfach) */
export type TeamAutoOnReply = 'none' | 'waiting' | 'done';

/** Teamzustand einer Nachricht – hängt als `team` an MessageSummary/MessageDetail */
export interface TeamInboxInfo {
  boxId: string;
  /** Benutzerübergreifender Schlüssel der Nachricht im Team-Postfach */
  key: string;
  status: TeamStatus;
  assigneeId: string | null;
  /** Anzahl interner Kommentare */
  comments: number;
}

export interface TeamMember {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
}

/** Team-Postfach aus Sicht eines Mitglieds (nur Postfächer, die es selbst eingebunden hat) */
export interface TeamInbox {
  id: string;
  name: string;
  address: string;
  autoOnReply: TeamAutoOnReply;
  /** Mitglieder, die das Postfach eingebunden haben (mögliche Zuständige) */
  members: TeamMember[];
  /** Mir zugewiesen und nicht erledigt */
  assignedOpen: number;
}

/** Team-Postfach in der Verwaltung */
export interface TeamInboxAdmin {
  id: string;
  name: string;
  address: string;
  /** IMAP-Server des Postfachs – IMAP-Konten zählen nur mit genau diesem Server als eingebunden */
  imapHost?: string | null;
  autoOnReply: TeamAutoOnReply;
  userIds: string[];
  groupIds: string[];
  createdAt: string;
  /** Mandant des Postfachs – Mitglieder nur aus diesem Mandanten */
  tenantId?: string;
}

export interface TeamInboxInput {
  name: string;
  address: string;
  imapHost?: string | null;
  /** Mandant (nur Super-Admins; sonst der eigene) */
  tenantId?: string;
  autoOnReply?: TeamAutoOnReply;
  userIds?: string[];
  groupIds?: string[];
}

/** Auswahl für die Verwaltung (Benutzer und Gruppen) */
export interface TeamInboxDirectory {
  users: TeamMember[];
  groups: { id: string; name: string; memberCount: number }[];
}

export interface TeamComment {
  id: string;
  userId: string | null;
  text: string;
  createdAt: string;
}

export type TeamHistoryAction = 'assign' | 'status' | 'comment' | 'auto';

export interface TeamHistoryEntry {
  id: number;
  userId: string | null;
  action: TeamHistoryAction;
  /** assign: Benutzer-IDs, status/auto: Status */
  from: string | null;
  to: string | null;
  createdAt: string;
}

export type TeamPresenceMode = 'viewing' | 'replying';

export interface TeamPresence {
  userId: string;
  mode: TeamPresenceMode;
}

/** Angaben zur Nachricht für Übersicht und Benachrichtigungen (vom Client mitgeschickt) */
export interface TeamMessageMeta {
  subject?: string;
  from?: string;
  fromName?: string;
  date?: string;
}

export interface TeamItemDetail {
  box: { id: string; name: string; address: string };
  info: TeamInboxInfo;
  members: TeamMember[];
  comments: TeamComment[];
  history: TeamHistoryEntry[];
  presence: TeamPresence[];
  updatedAt: string | null;
}

/** Eintrag der Übersicht (nur Nachrichten mit Teamzustand, also zugewiesen, mit Status oder Kommentar) */
export interface TeamOverviewItem extends TeamMessageMeta {
  boxId: string;
  key: string;
  status: TeamStatus;
  assigneeId: string | null;
  comments: number;
  updatedAt: string;
}

export type TeamOverviewFilter = 'mine' | 'unassigned' | 'open' | 'done' | 'all';

/** Fundort einer Nachricht im eigenen Postfach (für Links aus Benachrichtigungen) */
export type TeamLocation =
  | { kind: 'message'; accountId: string; folderId: string; id: string }
  | { kind: 'folder'; accountId: string; folderId: string; search?: string };

/** Ein Teamzustand gilt für eine Unterhaltung über die neueste Nachricht mit Teamzustand */
export function conversationTeam(messages: { team?: TeamInboxInfo; date: string }[]): TeamInboxInfo | undefined {
  let best: { team?: TeamInboxInfo; date: string } | undefined;
  for (const m of messages) if (m.team && (!best || m.date > best.date)) best = m;
  return best?.team;
}
