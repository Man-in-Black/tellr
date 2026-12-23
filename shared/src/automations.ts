/* ───────────────────────────── Automationen (Wenn → Dann) ───────────────────────────── */

export const AUTOMATION_MAX_RULES = 100;
export const AUTOMATION_MAX_ACTIONS = 5;

/** Auslöser einer Regel */
export type AutomationTriggerKind = 'mail' | 'call_missed' | 'monitoring';

export const AUTOMATION_TRIGGER_LABELS: Record<AutomationTriggerKind, string> = {
  mail: 'Neue E-Mail',
  call_missed: 'Verpasster Anruf',
  monitoring: 'Neues Monitoring-Problem',
};

export interface AutomationTrigger {
  kind: AutomationTriggerKind;
  /** Mail: nur dieses Konto (null = alle) */
  accountId?: string | null;
  /** Mail: Absender enthält (Adresse oder Domain, z. B. „@kunde.de“) */
  from?: string;
  /** Mail: Betreff enthält (mehrere Begriffe mit „|“ = einer davon) */
  subject?: string;
  /** Anruf: Nummer enthält */
  number?: string;
  /** Anruf: nur, wenn der Anrufer offene Vorgänge (Tickets) hat */
  withOpenCase?: boolean;
  /** Monitoring: nur Hosts dieser Firma (Domain, null = alle) */
  domain?: string | null;
  /** Monitoring: 'crit' = nur CRIT/DOWN/UNKNOWN, 'all' = auch WARN */
  severity?: 'crit' | 'all';
}

export type AutomationActionKind = 'task' | 'chat' | 'notify' | 'zammad' | 'webhook';

export const AUTOMATION_ACTION_LABELS: Record<AutomationActionKind, string> = {
  task: 'Aufgabe anlegen',
  chat: 'Chat-Nachricht senden',
  notify: 'Mich benachrichtigen',
  zammad: 'Zammad-Ticket anlegen',
  webhook: 'Webhook aufrufen',
};

/** Texte dürfen Platzhalter wie {{subject}} enthalten (siehe AUTOMATION_PLACEHOLDERS) */
export type AutomationAction =
  | { kind: 'task'; title: string; due: 'none' | 'today' | 'tomorrow'; importance: 'normal' | 'high' }
  | { kind: 'chat'; conversationId: string; text: string }
  | { kind: 'notify'; title: string }
  | { kind: 'zammad'; instanceId?: string | null; groupId: number; title: string; customer: string }
  | { kind: 'webhook'; url: string };

/** Platzhalter je Auslöser (Schlüssel → Beschreibung) */
export const AUTOMATION_PLACEHOLDERS: Record<AutomationTriggerKind, Record<string, string>> = {
  mail: { subject: 'Betreff', from: 'Absender-Adresse', fromName: 'Absender-Name', preview: 'Textanfang', account: 'Postfach' },
  call_missed: { number: 'Rufnummer', name: 'Name des Anrufers', company: 'Firma', line: 'Anlage' },
  monitoring: { host: 'Host', service: 'Service', state: 'Zustand', output: 'Ausgabe', domain: 'Firma (Domain)', url: 'Link zu Checkmk' },
};

export interface AutomationRule {
  id: string;
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  createdAt: string;
  lastRunAt: string | null;
  lastOk: boolean | null;
  /** Ergebnis bzw. Fehler des letzten Laufs */
  lastResult: string | null;
  runCount: number;
}

export interface AutomationRuleInput {
  name: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  /** Aktuelles Passwort – nötig für neue oder wieder eingeschaltete Webhook-Aktionen (Fehler password_required) */
  password?: string;
}

/** Ein Lauf (Protokoll je Regel) */
export interface AutomationRun {
  at: string;
  ok: boolean;
  /** Worauf die Regel reagiert hat, z. B. Betreff oder Host */
  subject: string;
  result: string;
}
