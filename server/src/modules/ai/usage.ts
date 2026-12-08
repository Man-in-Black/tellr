/**
 * Token-Verbrauch der KI-Aufrufe, je Tag, Server, Modell und Funktion zusammengezählt. Nur Zahlen – keine Inhalte.
 * Die Server melden den Verbrauch unterschiedlich: OpenAI-kompatible nur, wenn Tellr ihn anfordert (stream_options,
 * nicht im Denkmodus „server“), Ollama immer (ohne Cache- und Denk-Anteil).
 */
import type { AiTask, AiUsageRow } from '@tellr/shared';
import { getDb } from '../../core/db.js';

export interface TokenUsage {
  promptTokens: number;
  cachedTokens: number;
  completionTokens: number;
  /** In completionTokens enthalten */
  reasoningTokens: number;
}

export const usageMigrations = [
  {
    id: 'ai-008-usage',
    sql: `
      CREATE TABLE ai_usage (
        day TEXT NOT NULL,
        server_id TEXT NOT NULL,
        model TEXT NOT NULL,
        task TEXT NOT NULL,
        calls INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        cached_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        reasoning_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, server_id, model, task)
      );
    `,
  },
];

const RETENTION_DAYS = 400;
let lastPrune = '';

const count = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** Fehler beim Zählen dürfen den KI-Aufruf nie stören */
export function recordUsage(key: { serverId: string; model: string; task: AiTask }, u: TokenUsage): void {
  try {
    const day = new Date().toISOString().slice(0, 10);
    getDb()
      .prepare(
        `INSERT INTO ai_usage (day, server_id, model, task, calls, prompt_tokens, cached_tokens, completion_tokens, reasoning_tokens)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)
         ON CONFLICT (day, server_id, model, task) DO UPDATE SET
           calls = calls + 1,
           prompt_tokens = prompt_tokens + excluded.prompt_tokens,
           cached_tokens = cached_tokens + excluded.cached_tokens,
           completion_tokens = completion_tokens + excluded.completion_tokens,
           reasoning_tokens = reasoning_tokens + excluded.reasoning_tokens`,
      )
      .run(day, key.serverId, key.model.slice(0, 200), key.task, count(u.promptTokens), count(u.cachedTokens), count(u.completionTokens), count(u.reasoningTokens));
    if (lastPrune !== day) {
      lastPrune = day;
      const cutoff = new Date(Date.now() - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
      getDb().prepare('DELETE FROM ai_usage WHERE day < ?').run(cutoff);
    }
  } catch {
    /* Statistik ist Nebensache */
  }
}

/** Summen der letzten `days` Tage (inkl. heute, UTC), größter Ausgabe-Verbrauch zuerst */
export function usageSince(days: number, serverName: (id: string) => string): AiUsageRow[] {
  const from = new Date(Date.now() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const rows = getDb()
    .prepare(
      `SELECT task, server_id, model, SUM(calls) calls, SUM(prompt_tokens) prompt, SUM(cached_tokens) cached,
              SUM(completion_tokens) completion, SUM(reasoning_tokens) reasoning
       FROM ai_usage WHERE day >= ? GROUP BY task, server_id, model ORDER BY completion DESC, calls DESC`,
    )
    .all(from) as { task: AiTask; server_id: string; model: string; calls: number; prompt: number; cached: number; completion: number; reasoning: number }[];
  return rows.map((r) => ({
    task: r.task,
    serverId: r.server_id,
    serverName: serverName(r.server_id),
    model: r.model,
    calls: r.calls,
    promptTokens: r.prompt,
    cachedTokens: r.cached,
    completionTokens: r.completion,
    reasoningTokens: r.reasoning,
  }));
}
