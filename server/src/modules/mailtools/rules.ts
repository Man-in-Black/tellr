/**
 * Mailregeln je Benutzer: Bedingungen (Absender/Empfänger/Betreff enthält, hat Anhang, Konto; alle bzw. eine)
 * und Aktionen (verschieben, gelesen, markieren, Tellr-Aufgabe, benachrichtigen bzw. nicht). Ausgewertet wird
 * synchron auf den Listendaten (MessageSummary) – die Aktionen laufen danach im Hintergrund.
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { MAIL_RULE_LIMITS, type MailRule, type MailRuleAction, type MailRuleCondition, type MailRuleInput, type MessageSummary } from '@tellr/shared';
import { getDb } from '../../core/db.js';
import type { FolderIdChange } from '../../core/events.js';
import { BadRequestError, NotFoundError } from '../../core/errors.js';
import { userTableSection, type ConfigImportContext, type ConfigSection } from '../../core/config-transfer.js';
import { lower, parseJson } from './store.js';

const conditionSchema = z.object({
  field: z.enum(['from', 'to', 'subject', 'hasAttachment', 'account']),
  value: z.string().trim().max(MAIL_RULE_LIMITS.value).optional(),
});

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('move'), accountId: z.string().min(1).max(200), folderId: z.string().min(1).max(2000), folderName: z.string().max(500).optional() }),
  z.object({ type: z.literal('markRead') }),
  z.object({ type: z.literal('flag') }),
  z.object({ type: z.literal('task') }),
  z.object({ type: z.literal('notify') }),
  z.object({ type: z.literal('silence') }),
]);

export const ruleInputSchema = z
  .object({
    name: z.string().trim().min(1, 'Name fehlt').max(200),
    enabled: z.boolean().default(true),
    matchAll: z.boolean().default(true),
    conditions: z.array(conditionSchema).min(1, 'Mindestens eine Bedingung').max(MAIL_RULE_LIMITS.conditions),
    actions: z.array(actionSchema).min(1, 'Mindestens eine Aktion').max(MAIL_RULE_LIMITS.actions),
    stop: z.boolean().default(false),
    /** Nur für dieses Konto (leer = alle Konten) */
    accountId: z.string().min(1).max(200).nullish(),
  })
  .superRefine((r, ctx) => {
    r.conditions.forEach((c, i) => {
      if (c.field !== 'hasAttachment' && !c.value) ctx.addIssue({ code: 'custom', path: ['conditions', i, 'value'], message: 'Wert fehlt' });
    });
    const types = r.actions.map((a) => a.type);
    if (types.includes('notify') && types.includes('silence'))
      ctx.addIssue({ code: 'custom', path: ['actions'], message: '„Benachrichtigen“ und „Nicht benachrichtigen“ schließen sich aus' });
    if (types.filter((t) => t === 'move').length > 1) ctx.addIssue({ code: 'custom', path: ['actions'], message: 'Nur eine Verschiebe-Aktion je Regel' });
  });

interface Row {
  id: string;
  user_id: string;
  name: string;
  enabled: number;
  sort: number;
  match_all: number;
  conditions_json: string;
  actions_json: string;
  stop: number;
  account_id: string | null;
}

const toRule = (r: Row): MailRule => ({
  id: r.id,
  name: r.name,
  enabled: !!r.enabled,
  matchAll: !!r.match_all,
  conditions: parseJson<MailRuleCondition[]>(r.conditions_json, []),
  actions: parseJson<MailRuleAction[]>(r.actions_json, []),
  stop: !!r.stop,
  sort: r.sort,
  accountId: r.account_id ?? null,
});

/** Aktive Regeln je Benutzer (Cache, bei jeder Änderung geleert) */
const cache = new Map<string, MailRule[]>();

export const rulesStore = {
  list(userId: string): MailRule[] {
    const rows = getDb().prepare('SELECT * FROM mail_rules WHERE user_id = ? ORDER BY sort, created_at').all(userId) as Row[];
    return rows.map(toRule);
  },

  active(userId: string): MailRule[] {
    let list = cache.get(userId);
    if (!list) {
      list = this.list(userId).filter((r) => r.enabled);
      cache.set(userId, list);
    }
    return list;
  },

  get(userId: string, id: string): MailRule {
    const row = getDb().prepare('SELECT * FROM mail_rules WHERE id = ? AND user_id = ?').get(id, userId) as Row | undefined;
    if (!row) throw new NotFoundError('Regel');
    return toRule(row);
  },

  create(userId: string, input: MailRuleInput): MailRule {
    const db = getDb();
    const { n, maxSort } = db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(sort), -1) AS maxSort FROM mail_rules WHERE user_id = ?').get(userId) as {
      n: number;
      maxSort: number;
    };
    if (n >= MAIL_RULE_LIMITS.rules) throw new BadRequestError(`Höchstens ${MAIL_RULE_LIMITS.rules} Regeln möglich`);
    const id = randomUUID();
    db.prepare(
      `INSERT INTO mail_rules (id, user_id, name, enabled, sort, match_all, conditions_json, actions_json, stop, account_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, userId, input.name, input.enabled ? 1 : 0, maxSort + 1, input.matchAll ? 1 : 0, JSON.stringify(input.conditions), JSON.stringify(input.actions), input.stop ? 1 : 0, input.accountId ?? null);
    cache.delete(userId);
    return this.get(userId, id);
  },

  update(userId: string, id: string, input: MailRuleInput): MailRule {
    this.get(userId, id);
    getDb()
      .prepare(`UPDATE mail_rules SET name = ?, enabled = ?, match_all = ?, conditions_json = ?, actions_json = ?, stop = ?, account_id = ? WHERE id = ? AND user_id = ?`)
      .run(input.name, input.enabled ? 1 : 0, input.matchAll ? 1 : 0, JSON.stringify(input.conditions), JSON.stringify(input.actions), input.stop ? 1 : 0, input.accountId ?? null, id, userId);
    cache.delete(userId);
    return this.get(userId, id);
  },

  setEnabled(userId: string, id: string, enabled: boolean): MailRule {
    this.get(userId, id);
    getDb().prepare('UPDATE mail_rules SET enabled = ? WHERE id = ? AND user_id = ?').run(enabled ? 1 : 0, id, userId);
    cache.delete(userId);
    return this.get(userId, id);
  },

  /** Zielordner von „Verschieben“ nach dem Umhängen oder Umbenennen eines Ordners anpassen – sonst liefen die Regeln ins Leere */
  moveFolders({ userId, accountId, moved, renamed }: FolderIdChange) {
    const to = new Map(moved.map((m) => [m.from, m.to]));
    const save = getDb().prepare('UPDATE mail_rules SET actions_json = ? WHERE id = ? AND user_id = ?');
    for (const r of this.list(userId)) {
      let changed = false;
      const actions = r.actions.map((a) => {
        if (a.type !== 'move' || a.accountId !== accountId) return a;
        const folderId = to.get(a.folderId) ?? a.folderId;
        const folderName = renamed?.id === folderId ? renamed.name : a.folderName;
        if (folderId === a.folderId && folderName === a.folderName) return a;
        changed = true;
        return { ...a, folderId, folderName };
      });
      if (changed) save.run(JSON.stringify(actions), r.id, userId);
    }
    cache.delete(userId);
  },

  remove(userId: string, id: string) {
    getDb().prepare('DELETE FROM mail_rules WHERE id = ? AND user_id = ?').run(id, userId);
    cache.delete(userId);
  },

  /** Neue Reihenfolge (nur eigene IDs; fehlende bleiben dahinter) */
  reorder(userId: string, ids: string[]) {
    const db = getDb();
    const own = new Set((db.prepare('SELECT id FROM mail_rules WHERE user_id = ?').all(userId) as { id: string }[]).map((r) => r.id));
    const order = [...ids.filter((id) => own.has(id)), ...[...own].filter((id) => !ids.includes(id))];
    const upd = db.prepare('UPDATE mail_rules SET sort = ? WHERE id = ? AND user_id = ?');
    db.transaction(() => order.forEach((id, i) => upd.run(i, id, userId)))();
    cache.delete(userId);
  },

  /** Konto gelöscht: Bedingungen/Aktionen bleiben, greifen aber nicht mehr – nur Cache leeren */
  invalidate(userId?: string) {
    if (userId) cache.delete(userId);
    else cache.clear();
  },
};

/* ═════════════════════════════ Auswertung ═════════════════════════════ */

const addrText = (a?: { name?: string; address: string }) => (a ? lower(`${a.name ?? ''} <${a.address}>`) : '');

function conditionMatches(c: MailRuleCondition, m: MessageSummary, accountId: string): boolean {
  const v = lower(c.value);
  switch (c.field) {
    case 'from':
      return !!v && addrText(m.from).includes(v);
    case 'to':
      return !!v && [...(m.to ?? []), ...(m.cc ?? [])].some((a) => addrText(a).includes(v));
    case 'subject':
      return !!v && lower(m.subject).includes(v);
    case 'hasAttachment':
      return !!m.hasAttachments;
    case 'account':
      return c.value === accountId;
    default:
      return false;
  }
}

export function ruleMatches(rule: MailRule, m: MessageSummary, accountId: string): boolean {
  if (!rule.conditions.length) return false;
  if (rule.accountId && rule.accountId !== accountId) return false;
  return rule.matchAll ? rule.conditions.every((c) => conditionMatches(c, m, accountId)) : rule.conditions.some((c) => conditionMatches(c, m, accountId));
}

/** Aktionen aller zutreffenden Regeln (Reihenfolge, „Weitere Regeln nicht anwenden“) */
export function evaluate(rules: MailRule[], m: MessageSummary, accountId: string): { actions: MailRuleAction[]; matched: MailRule[] } {
  const actions: MailRuleAction[] = [];
  const matched: MailRule[] = [];
  for (const rule of rules) {
    if (!ruleMatches(rule, m, accountId)) continue;
    matched.push(rule);
    actions.push(...rule.actions);
    if (rule.stop) break;
  }
  return { actions, matched };
}

/* ═════════════════════════════ Export/Import ═════════════════════════════ */

/** Konto-IDs in Bedingungen/Aktionen auf die beim Import vergebenen IDs umstellen */
function remapAccount(id: string, ctx: ConfigImportContext): string {
  return ctx.idMap.get(id) ?? id;
}

export const rulesConfigSection: ConfigSection = userTableSection({
  id: 'mailtools.rules',
  label: 'Mailregeln',
  order: 65,
  table: 'mail_rules',
  conflict: ['id'],
  columns: ['id', 'name', 'enabled', 'sort', 'match_all', 'conditions_json', 'actions_json', 'stop', 'account_id'],
  maxRows: MAIL_RULE_LIMITS.rules,
  naturalKey: ['name'],
  prepare(row, ctx) {
    const parsed = ruleInputSchema.safeParse({
      name: row.name,
      enabled: !!row.enabled,
      matchAll: !!row.match_all,
      conditions: parseJson(typeof row.conditions_json === 'string' ? row.conditions_json : null, []),
      actions: parseJson(typeof row.actions_json === 'string' ? row.actions_json : null, []),
      stop: !!row.stop,
      accountId: typeof row.account_id === 'string' && row.account_id ? row.account_id : null,
    });
    if (!parsed.success) return `Mailregel „${String(row.name ?? '').slice(0, 80)}“ ungültig – übersprungen`;
    const r = parsed.data;
    row.name = r.name;
    row.enabled = r.enabled ? 1 : 0;
    row.match_all = r.matchAll ? 1 : 0;
    row.stop = r.stop ? 1 : 0;
    row.sort = Number.isInteger(row.sort) ? row.sort : 0;
    const ruleAccount = r.accountId ? remapAccount(r.accountId, ctx) : null;
    const conditions = r.conditions.map((c) => (c.field === 'account' && c.value ? { ...c, value: remapAccount(c.value, ctx) } : c));
    const actions = r.actions.map((a) => (a.type === 'move' ? { ...a, accountId: remapAccount(a.accountId, ctx) } : a));
    // Verweise nur auf eigene Konten (wie beim Anlegen über die API)
    const own = (id: string) => ctx.app.accounts.findById(id)?.userId === ctx.userId;
    const foreign = [...(ruleAccount ? [ruleAccount] : []), ...conditions.flatMap((c) => (c.field === 'account' && c.value ? [c.value] : [])), ...actions.flatMap((a) => (a.type === 'move' ? [a.accountId] : []))].some(
      (id) => !own(id),
    );
    if (foreign) return `Mailregel „${r.name.slice(0, 80)}“ verweist auf ein Konto, das hier nicht vorhanden ist – übersprungen`;
    row.account_id = ruleAccount;
    row.conditions_json = JSON.stringify(conditions);
    row.actions_json = JSON.stringify(actions);
  },
  afterImport(userId) {
    rulesStore.invalidate(userId);
  },
});
