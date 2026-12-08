/**
 * Freigabe der KI-Modelle durch die Super-Admins: global (für alle) und als Ausnahme je Benutzer. Der Server lässt
 * nur freigegebene Modelle zu – ein nicht (mehr) freigegebenes Modell aus Anfrage oder Einstellungen wird durch das
 * nächste erlaubte ersetzt (Benutzerwahl → Standardmodell → erstes freigegebenes).
 */
import { AI_DEFAULT_SERVER, type AiUserModelRule } from '@tellr/shared';
import { config } from '../../config.js';
import { getDb, kv } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import type { AccountRecord } from '../../core/module.js';
import { users } from '../../core/users.js';
import { availableModels, isModelAvailable, type AiTarget } from './backends.js';
import { accountModel, accountServerId, userServerId, usableServer, type ResolvedServer } from './servers.js';

const KV_SCOPE = 'ai';
const KV_GLOBAL = 'allowed-models';

export const accessMigrations = [
  {
    id: 'ai-005-model-access',
    sql: `
      CREATE TABLE ai_model_access (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        rule_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `,
  },
];

/** Gespeicherte Regel lesen; Unlesbares gilt als „wie global“ */
export function parseRule(json: string | null | undefined): AiUserModelRule {
  if (!json) return 'inherit';
  try {
    const v = JSON.parse(json) as unknown;
    if (v === 'all') return 'all';
    if (Array.isArray(v)) return v.filter((m): m is string => typeof m === 'string');
  } catch {
    /* unlesbar */
  }
  return 'inherit';
}

const unique = (models: string[]) => [...new Set(models.map((m) => m.trim()).filter(Boolean))];

export const modelAccess = {
  /** Globale Freigabe: null = alle Modelle */
  global(): string[] | null {
    const v = kv.get<unknown>(KV_SCOPE, KV_GLOBAL);
    return Array.isArray(v) ? v.filter((m): m is string => typeof m === 'string') : null;
  },

  setGlobal(models: string[] | null) {
    if (models === null) kv.delete(KV_SCOPE, KV_GLOBAL);
    else kv.set(KV_SCOPE, KV_GLOBAL, unique(models));
  },

  userRule(userId: string): AiUserModelRule {
    const row = getDb().prepare('SELECT rule_json FROM ai_model_access WHERE user_id = ?').get(userId) as { rule_json: string } | undefined;
    return parseRule(row?.rule_json);
  },

  /** Regeln aller Benutzer mit Ausnahme (ohne Eintrag = „wie global“) */
  allRules(): Map<string, AiUserModelRule> {
    const rows = getDb().prepare('SELECT user_id, rule_json FROM ai_model_access').all() as { user_id: string; rule_json: string }[];
    return new Map(rows.map((r) => [r.user_id, parseRule(r.rule_json)]));
  },

  setUserRule(userId: string, rule: AiUserModelRule) {
    const db = getDb();
    if (rule === 'inherit') {
      db.prepare('DELETE FROM ai_model_access WHERE user_id = ?').run(userId);
      return;
    }
    const json = JSON.stringify(rule === 'all' ? 'all' : unique(rule));
    db.prepare(
      `INSERT INTO ai_model_access (user_id, rule_json, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET rule_json = excluded.rule_json, updated_at = excluded.updated_at`,
    ).run(userId, json, new Date().toISOString());
  },

  /** Für den Benutzer freigegebene Modelle: null = alle */
  allowedFor(userId: string): string[] | null {
    const rule = this.userRule(userId);
    if (rule === 'all') return null;
    if (Array.isArray(rule)) return rule;
    return this.global();
  },
};

const isAllowed = (allowed: string[] | null, model: string) => !allowed || allowed.includes(model);

function noModels(): never {
  throw new AppError(403, 'ai_no_models', 'Für dich ist kein KI-Modell freigegeben – bitte an die Administration wenden');
}

/**
 * Standardmodell für diesen Benutzer (ohne seine eigene Wahl): Server-Standard, sonst das erste freigegebene,
 * das auf dem KI-Server liegt (`known`, null = unbekannt).
 */
export function defaultModelFor(userId: string, allowed = modelAccess.allowedFor(userId), known: Set<string> | null = null): string {
  if (isAllowed(allowed, config.ai.model)) return config.ai.model;
  if (!allowed?.length) return noModels();
  return allowed.find((m) => isModelAvailable(known, m)) ?? allowed[0];
}

/**
 * Ziel eines KI-Aufrufs: KI-Server und Modell.
 *
 * Server: der des Kontos (`account`, z. B. das Postfach der Mail), sonst der des Benutzers, sonst der Standard-Server.
 * Ist dieser Server für den Benutzer nicht nutzbar, kommt ein Fehler – Inhalte gehen nie an einen anderen Server.
 *
 * Modell: das erste passende aus den Wünschen (Anfrage, Modul-Einstellung …), dann das des Kontos, dann die Wahl des
 * Benutzers (nur auf seinem eigenen Server), dann das Standardmodell des Servers. Übersprungen wird, was auf dem
 * Server nicht liegt bzw. (Standard-Server) nicht freigegeben ist. Wirft 403, wenn kein Modell freigegeben ist.
 */
export async function resolveTarget(
  userId: string,
  opts: { account?: Pick<AccountRecord, 'name' | 'settings'> | null; serverId?: string; wanted?: (string | null | undefined)[] } = {},
): Promise<AiTarget & { server: ResolvedServer }> {
  const serverId = opts.serverId ?? accountServerId(userId, opts.account);
  const server = usableServer(userId, serverId, opts.account ? `das Postfach „${opts.account.name}“` : 'dich');
  const own = serverId === userServerId(userId);
  const wanted = [...(opts.wanted ?? []), accountModel(opts.account), own ? users.getSettings(userId).ai.model : null];
  const known = await availableModels(server);

  if (serverId === AI_DEFAULT_SERVER) {
    // Standard-Server: Freigabe der Administration (Admin → KI-Modelle)
    const allowed = modelAccess.allowedFor(userId);
    if (allowed?.length === 0) noModels();
    for (const m of wanted) if (m && isAllowed(allowed, m) && isModelAvailable(known, m)) return { server, model: m };
    return { server, model: defaultModelFor(userId, allowed, known) };
  }

  // Zusätzlicher Server: Wer ihn nutzen darf, regelt die Zuweisung – alle Modelle darauf sind wählbar
  for (const m of [...wanted, server.model]) if (m && isModelAvailable(known, m)) return { server, model: m };
  const first = known ? [...known].sort((a, b) => a.localeCompare(b))[0] : undefined;
  const model = first ?? server.model;
  if (!model) throw new AppError(503, 'ai_no_model', `Auf dem KI-Server „${server.name}“ ist kein Modell verfügbar`);
  return { server, model };
}
