/* ───────────────────────────── Checkmk (Monitoring) ───────────────────────────── */

/** Zustand eines Hosts bzw. Services (Hosts: up/down/unreachable, Services: ok/warn/crit/unknown) */
export type CheckmkState = 'up' | 'down' | 'unreachable' | 'pending' | 'ok' | 'warn' | 'crit' | 'unknown';

export const CHECKMK_STATE_LABELS: Record<CheckmkState, string> = {
  up: 'UP',
  down: 'DOWN',
  unreachable: 'UNREACH',
  pending: 'PEND',
  ok: 'OK',
  warn: 'WARN',
  crit: 'CRIT',
  unknown: 'UNKNOWN',
};

/** Ein aktuelles Problem (Host nicht erreichbar oder Service nicht OK, jeweils harter Zustand) */
export interface CheckmkProblem {
  /** Eindeutig: Instanz, Host, Service */
  key: string;
  instanceId: string;
  instanceName: string;
  kind: 'host' | 'service';
  host: string;
  hostAlias: string | null;
  /** Service-Name (nur bei kind = service) */
  service: string | null;
  state: CheckmkState;
  /** Ausgabe des Checks */
  output: string;
  /** Seit wann der Zustand besteht (ISO) */
  since: string | null;
  acknowledged: boolean;
  /** In einer geplanten Wartung (Host oder Service) */
  downtime: boolean;
  /** Ansicht in der Checkmk-Oberfläche */
  url: string;
  /** Firmen (Domains), denen der Host zugeordnet ist */
  domains: string[];
}

export interface CheckmkHost {
  instanceId: string;
  instanceName: string;
  name: string;
  alias: string | null;
  state: CheckmkState;
  /** Ordner in Checkmk, z. B. „kunden/muster“ (leer = Hauptordner) */
  folder: string;
  url: string;
}

/** Wie Hosts einer Firma zugeordnet werden */
export type CheckmkMappingKind = 'folder' | 'label' | 'hostgroup' | 'host';

export const CHECKMK_MAPPING_LABELS: Record<CheckmkMappingKind, string> = {
  folder: 'Ordner',
  label: 'Host-Label',
  hostgroup: 'Host-Gruppe',
  host: 'Host-Name',
};

/** Zuordnung von Hosts einer Checkmk-Instanz zu einer Firma */
export interface CheckmkMapping {
  instanceId: string;
  domain: string;
  kind: CheckmkMappingKind;
  /** Ordner „kunden/muster“ (mit Unterordnern), Label „kunde:muster“, Gruppe „muster“, Host „muster-*“ */
  value: string;
}

export interface CheckmkInstanceError {
  instanceId: string;
  instanceName: string;
  error: string;
}

/** Alle aktuellen Probleme (Bereich „Monitoring“) */
export interface CheckmkProblemList {
  problems: CheckmkProblem[];
  errors: CheckmkInstanceError[];
}

/** Monitoring einer Firma (Firmenseite, Anrufkarte) */
export interface CheckmkCompanyStatus {
  /** Mindestens eine Zuordnung vorhanden */
  mapped: boolean;
  mappings: CheckmkMapping[];
  hosts: CheckmkHost[];
  problems: CheckmkProblem[];
  errors: CheckmkInstanceError[];
}

/** Vorschläge für die Zuordnung (Ordner, Host-Gruppen) einer Instanz */
export interface CheckmkMappingOptions {
  folders: string[];
  hostgroups: string[];
}
