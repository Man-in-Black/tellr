/**
 * Freigabe der KI-Modelle durch die Super-Admins: global (für alle) und als Ausnahme je Benutzer. Der Server lässt
 * nur freigegebene Modelle zu – ein nicht (mehr) freigegebenes Modell aus Anfrage oder Einstellungen wird durch das
 * nächste erlaubte ersetzt (Benutzerwahl → Standardmodell → erstes freigegebenes).
 */
import type { AiUserModelRule } from '@tellr/shared';
import { config } from '../../config.js';
import { getDb, kv } from '../../core/db.js';
import { AppError } from '../../core/errors.js';
import { users } from '../../core/users.js';
import { availableModels, isModelAvailable } from './backends.js';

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
 * Modell für einen KI-Aufruf: das erste freigegebene aus den Wünschen (Anfrage, Modul-Einstellung …), dann die
 * Wahl des Benutzers, dann sein Standardmodell. Übersprungen wird auch, was auf dem KI-Server nicht (mehr) liegt –
 * etwa ein Ollama-Modell aus den Einstellungen nach dem Wechsel zu einem anderen Anbieter. Wirft 403, wenn für
 * den Benutzer gar kein Modell freigegeben ist.
 */
export async function resolveModel(userId: string, ...wanted: (string | null | undefined)[]): Promise<string> {
  const allowed = modelAccess.allowedFor(userId);
  if (allowed?.length === 0) noModels();
  const known = await availableModels();
  for (const m of [...wanted, users.getSettings(userId).ai.model]) {
    if (m && isAllowed(allowed, m) && isModelAvailable(known, m)) return m;
  }
  return defaultModelFor(userId, allowed, known);
}
