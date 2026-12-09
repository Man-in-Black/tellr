/**
 * Posteingangsregeln im Exchange-Postfach (Microsoft Graph: mailFolders/inbox/messageRules).
 *
 * Tellr bildet nur einen Teil der Bedingungen/Aktionen ab (ServerRulePredicates/ServerRuleActions). Alles andere
 * (z. B. Größe, Vertraulichkeit, endgültig löschen) wird als Text in `other` gemeldet und beim Speichern aus der
 * gespeicherten Regel übernommen – Bearbeiten in Tellr verliert also nichts, was Outlook angelegt hat.
 * Ordner-IDs werden wie im Mail-Provider mit dem Postfach kodiert („me|…“ bzw. „adresse|…“).
 */
import {
  SERVER_RULE_FLAG_LABELS,
  type ServerMailRule,
  type ServerMailRuleInput,
  type ServerRuleActions,
  type ServerRuleFlagField,
  type ServerRulePredicates,
} from '@tellr/shared';
import { BadRequestError, HttpError } from '../../core/errors.js';
import { decId, enc, encId, mbPath, type GraphClient } from './graph.js';

interface GRecipient {
  emailAddress?: { address?: string | null; name?: string | null } | null;
}

type GPredicates = Record<string, unknown>;
type GActions = Record<string, unknown>;

interface GRule {
  id: string;
  displayName?: string | null;
  sequence?: number | null;
  isEnabled?: boolean | null;
  isReadOnly?: boolean | null;
  hasError?: boolean | null;
  conditions?: GPredicates | null;
  exceptions?: GPredicates | null;
  actions?: GActions | null;
}

const TEXT_FIELDS = ['senderContains', 'recipientContains', 'subjectContains', 'bodyContains', 'bodyOrSubjectContains', 'headerContains'] as const;
const ADDRESS_FIELDS = ['fromAddresses', 'sentToAddresses'] as const;
const FLAG_FIELDS = Object.keys(SERVER_RULE_FLAG_LABELS) as ServerRuleFlagField[];
const PREDICATE_KEYS = new Set<string>([...TEXT_FIELDS, ...ADDRESS_FIELDS, ...FLAG_FIELDS, 'importance']);

const RECIPIENT_ACTIONS = ['forwardTo', 'forwardAsAttachmentTo', 'redirectTo'] as const;
const ACTION_KEYS = new Set<string>(['moveToFolder', 'copyToFolder', 'delete', 'markAsRead', 'markImportance', 'assignCategories', ...RECIPIENT_ACTIONS, 'stopProcessingRules']);

/** Bezeichnungen für Teile, die Tellr nur anzeigt */
const OTHER_LABELS: Record<string, string> = {
  categories: 'Kategorie',
  isApprovalRequest: 'Genehmigungsanfrage',
  isAutomaticForward: 'automatische Weiterleitung',
  isAutomaticReply: 'automatische Antwort',
  isEncrypted: 'verschlüsselt',
  isMeetingRequest: 'Besprechungsanfrage',
  isMeetingResponse: 'Besprechungsantwort',
  isNonDeliveryReport: 'Unzustellbarkeitsbericht',
  isPermissionControlled: 'Rechteverwaltung',
  isReadReceipt: 'Lesebestätigung',
  isSigned: 'signiert',
  isVoicemail: 'Voicemail',
  messageActionFlag: 'Kennzeichnung',
  sensitivity: 'Vertraulichkeit',
  withinSizeRange: 'Größe',
  permanentDelete: 'endgültig löschen',
};

const isSet = (v: unknown) => v !== null && v !== undefined && v !== false && !(Array.isArray(v) && v.length === 0);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);

const addresses = (v: unknown): string[] =>
  Array.isArray(v) ? (v as GRecipient[]).map((r) => r?.emailAddress?.address?.trim() ?? '').filter(Boolean) : [];

/** Adressen → Graph-Empfänger; Anzeigenamen aus der bisherigen Regel bleiben erhalten */
function recipients(list: string[], previous: unknown): GRecipient[] {
  const names = new Map<string, string>();
  if (Array.isArray(previous))
    for (const r of previous as GRecipient[]) {
      const a = r?.emailAddress?.address?.toLowerCase();
      if (a && r.emailAddress?.name) names.set(a, r.emailAddress.name);
    }
  return list.map((address) => {
    const name = names.get(address.toLowerCase());
    return { emailAddress: name ? { address, name } : { address } };
  });
}

function fromPredicates(p: GPredicates | null | undefined): ServerRulePredicates {
  const out: ServerRulePredicates = {};
  if (!p) return out;
  for (const k of TEXT_FIELDS) {
    const v = strings(p[k]);
    if (v.length) out[k] = v;
  }
  for (const k of ADDRESS_FIELDS) {
    const v = addresses(p[k]);
    if (v.length) out[k] = v;
  }
  for (const k of FLAG_FIELDS) if (p[k] === true) out[k] = true;
  if (p.importance === 'low' || p.importance === 'normal' || p.importance === 'high') out.importance = p.importance;
  return out;
}

function fromActions(a: GActions | null | undefined, mb: string): ServerRuleActions {
  const out: ServerRuleActions = {};
  if (!a) return out;
  if (typeof a.moveToFolder === 'string' && a.moveToFolder) out.moveToFolder = encId(mb, a.moveToFolder);
  if (typeof a.copyToFolder === 'string' && a.copyToFolder) out.copyToFolder = encId(mb, a.copyToFolder);
  if (a.delete === true) out.delete = true;
  if (a.markAsRead === true) out.markAsRead = true;
  if (a.markImportance === 'low' || a.markImportance === 'normal' || a.markImportance === 'high') out.markImportance = a.markImportance;
  const cats = strings(a.assignCategories);
  if (cats.length) out.assignCategories = cats;
  for (const k of RECIPIENT_ACTIONS) {
    const v = addresses(a[k]);
    if (v.length) out[k] = v;
  }
  if (a.stopProcessingRules === true) out.stopProcessingRules = true;
  return out;
}

function otherParts(r: GRule): string[] {
  const out: string[] = [];
  const add = (prefix: string, obj: Record<string, unknown> | null | undefined, known: Set<string>) => {
    if (!obj) return;
    for (const [k, v] of Object.entries(obj)) if (!k.startsWith('@') && !known.has(k) && isSet(v)) out.push(`${prefix}: ${OTHER_LABELS[k] ?? k}`);
  };
  add('Bedingung', r.conditions, PREDICATE_KEYS);
  add('Ausnahme', r.exceptions, PREDICATE_KEYS);
  add('Aktion', r.actions, ACTION_KEYS);
  return out;
}

export function toServerRule(r: GRule, mb: string): ServerMailRule {
  return {
    id: r.id,
    name: r.displayName ?? '',
    enabled: !!r.isEnabled,
    sequence: r.sequence ?? 0,
    conditions: fromPredicates(r.conditions),
    exceptions: fromPredicates(r.exceptions),
    actions: fromActions(r.actions, mb),
    other: otherParts(r),
    readOnly: !!r.isReadOnly,
    hasError: !!r.hasError,
  };
}

/** Nicht abgebildete Teile der bisherigen Regel (nur gesetzte Werte) */
function keepUnknown(obj: Record<string, unknown> | null | undefined, known: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (obj) for (const [k, v] of Object.entries(obj)) if (!k.startsWith('@') && !known.has(k) && isSet(v)) out[k] = v;
  return out;
}

function toPredicates(input: ServerRulePredicates, previous: GPredicates | null | undefined): GPredicates {
  const out = keepUnknown(previous, PREDICATE_KEYS);
  for (const k of TEXT_FIELDS) if (input[k]?.length) out[k] = input[k];
  for (const k of ADDRESS_FIELDS) if (input[k]?.length) out[k] = recipients(input[k]!, previous?.[k]);
  for (const k of FLAG_FIELDS) if (input[k]) out[k] = true;
  if (input.importance) out.importance = input.importance;
  return out;
}

function folderIn(mb: string, value: string): string {
  const f = decId(value);
  if (f.mb.toLowerCase() !== mb.toLowerCase()) throw new BadRequestError('Der Zielordner muss im selben Postfach liegen wie die Regel');
  return f.id;
}

function toActions(input: ServerRuleActions, previous: GActions | null | undefined, mb: string): GActions {
  const out = keepUnknown(previous, ACTION_KEYS);
  if (input.moveToFolder) out.moveToFolder = folderIn(mb, input.moveToFolder);
  if (input.copyToFolder) out.copyToFolder = folderIn(mb, input.copyToFolder);
  if (input.delete) out.delete = true;
  if (input.markAsRead) out.markAsRead = true;
  if (input.markImportance) out.markImportance = input.markImportance;
  if (input.assignCategories?.length) out.assignCategories = input.assignCategories;
  for (const k of RECIPIENT_ACTIONS) if (input[k]?.length) out[k] = recipients(input[k]!, previous?.[k]);
  if (input.stopProcessingRules) out.stopProcessingRules = true;
  return out;
}

/** Verständliche Meldung, wenn Microsoft die Regeln eines Postfachs nicht herausgibt */
export function serverRuleError(err: unknown): string {
  if (err instanceof HttpError && (err.status === 401 || err.status === 403))
    return 'Microsoft gibt die Regeln dieses Postfachs über die Schnittstelle nicht frei – bearbeitbar nur in Outlook bzw. in der Exchange-Verwaltung.';
  return err instanceof Error ? err.message : String(err);
}

/** Regel-API eines Postfachs ('me' oder Adresse eines freigegebenen Postfachs) */
export class GraphRules {
  constructor(private graph: GraphClient) {}

  private base(mb: string) {
    return `${mbPath(mb)}/mailFolders/inbox/messageRules`;
  }

  private raw(mb: string): Promise<GRule[]> {
    return this.graph.all<GRule>(this.base(mb));
  }

  async list(mb: string): Promise<ServerMailRule[]> {
    const rules = await this.raw(mb);
    return rules.map((r) => toServerRule(r, mb)).sort((a, b) => a.sequence - b.sequence || a.name.localeCompare(b.name, 'de'));
  }

  async save(mb: string, ruleId: string | null, input: ServerMailRuleInput): Promise<ServerMailRule> {
    const base = this.base(mb);
    const previous = ruleId ? await this.graph.json<GRule>(`${base}/${enc(ruleId)}`) : null;
    if (previous?.isReadOnly) throw new BadRequestError('Diese Regel ist bei Microsoft schreibgeschützt und lässt sich nur in Outlook ändern');
    const body: Record<string, unknown> = {
      displayName: input.name,
      isEnabled: input.enabled,
      conditions: toPredicates(input.conditions, previous?.conditions),
      exceptions: toPredicates(input.exceptions, previous?.exceptions),
      actions: toActions(input.actions, previous?.actions, mb),
    };
    if (previous) {
      const saved = await this.graph.json<GRule | undefined>(`${base}/${enc(previous.id)}`, { method: 'PATCH', body });
      return toServerRule(saved?.id ? saved : await this.graph.json<GRule>(`${base}/${enc(previous.id)}`), mb);
    }
    const existing = await this.raw(mb);
    body.sequence = existing.reduce((m, r) => Math.max(m, r.sequence ?? 0), 0) + 1;
    return toServerRule(await this.graph.json<GRule>(base, { method: 'POST', body }), mb);
  }

  async setEnabled(mb: string, ruleId: string, enabled: boolean): Promise<void> {
    await this.graph.json(`${this.base(mb)}/${enc(ruleId)}`, { method: 'PATCH', body: { isEnabled: enabled } });
  }

  /**
   * Neue Reihenfolge: ab der ersten Abweichung jede Regel nacheinander auf ihren Platz (1, 2, …) setzen. Nacheinander
   * und bis zum Ende, weil Exchange beim Setzen einer Position die übrigen Regeln verschieben kann.
   */
  async reorder(mb: string, ids: string[]): Promise<void> {
    const current = (await this.raw(mb)).sort((a, b) => (a.sequence ?? 0) - (b.sequence ?? 0));
    const known = new Set(current.map((r) => r.id));
    const wanted = [...new Set(ids.filter((id) => known.has(id)))];
    const order = [...wanted, ...current.map((r) => r.id).filter((id) => !wanted.includes(id))];
    const first = order.findIndex((id, i) => current[i]?.id !== id || current[i]?.sequence !== i + 1);
    if (first < 0) return;
    for (let i = first; i < order.length; i++)
      await this.graph.json(`${this.base(mb)}/${enc(order[i]!)}`, { method: 'PATCH', body: { sequence: i + 1 } });
  }

  async remove(mb: string, ruleId: string): Promise<void> {
    await this.graph.raw(`${this.base(mb)}/${enc(ruleId)}`, { method: 'DELETE' });
  }
}
