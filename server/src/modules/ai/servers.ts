/**
 * Mehrere KI-Server: Der Standard-Server kommt wie bisher aus „Dienste & Anmeldung“ bzw. .env (ID 'default'),
 * weitere Server (Ollama oder OpenAI-kompatibel) legt die Administration hier an und weist sie allen, einzelnen
 * Benutzern oder Gruppen zu.
 *
 * Welcher Server gilt: Einstellung des Kontos (Postfach) → Einstellung des Benutzers → Standard-Server.
 * Grundsatz: Inhalte eines Kontos gehen nur an den KI-Server dieses Kontos. Ist der gewählte Server nicht (mehr)
 * nutzbar, schlägt der Aufruf fehl – es wird nie still auf einen anderen Server ausgewichen.
 */
import { AI_DEFAULT_SERVER, type AiReasoningMode, type AiServerAdmin, type AiServerInfo } from '@tellr/shared';
import { aiReasoning, config } from '../../config.js';
import { decrypt, encrypt, uuid } from '../../core/crypto.js';
import { getDb } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { instanceAccess } from '../../core/instance-access.js';
import type { AccountRecord } from '../../core/module.js';
import { users } from '../../core/users.js';
import { createBackend, type LlmBackend } from './backends.js';

export const serverMigrations = [
  {
    id: 'ai-007-servers',
    sql: `
      CREATE TABLE ai_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        backend TEXT NOT NULL,
        base_url TEXT NOT NULL,
        api_key_enc TEXT,
        model TEXT NOT NULL DEFAULT '',
        enabled INTEGER NOT NULL DEFAULT 1,
        all_users INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
      );
      CREATE TABLE ai_server_users (
        instance_id TEXT NOT NULL REFERENCES ai_servers(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (instance_id, user_id)
      );
      CREATE TABLE ai_server_groups (
        instance_id TEXT NOT NULL REFERENCES ai_servers(id) ON DELETE CASCADE,
        group_id TEXT NOT NULL REFERENCES user_groups(id) ON DELETE CASCADE,
        PRIMARY KEY (instance_id, group_id)
      );
      CREATE INDEX idx_ai_server_users_user ON ai_server_users(user_id);
      CREATE INDEX idx_ai_server_groups_group ON ai_server_groups(group_id);
    `,
  },
  {
    id: 'ai-009-server-reasoning',
    sql: `ALTER TABLE ai_servers ADD COLUMN reasoning TEXT NOT NULL DEFAULT 'auto';`,
  },
];

export const MAX_AI_SERVERS = 50;

export interface AiServerRow {
  id: string;
  name: string;
  backend: string;
  base_url: string;
  api_key_enc: string | null;
  model: string;
  reasoning: string;
  enabled: number;
  all_users: number;
  created_at: string;
}

export interface AiServerInputData {
  name: string;
  backend: 'ollama' | 'openai';
  baseUrl: string;
  apiKey?: string;
  model: string;
  reasoning?: AiReasoningMode;
  enabled: boolean;
  allUsers: boolean;
  userIds: string[];
  groupIds: string[];
}

const db = () => getDb();
export const serverAccess = instanceAccess({ users: 'ai_server_users', groups: 'ai_server_groups' });

export const normalizeAiUrl = (url: string) => url.trim().replace(/(?<!\/)\/+$/, '');

/** Gleicher Server (Schema, Host, Port)? Ungültige Adressen gelten als verschieden */
export function sameAiOrigin(a: string, b: string): boolean {
  try {
    return new URL(normalizeAiUrl(a)).origin === new URL(normalizeAiUrl(b)).origin;
  } catch {
    return false;
  }
}

export function assertAiUrl(url: string) {
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new BadRequestError('Bitte eine gültige http(s)-URL angeben');
}

/* ───────────────────────────── Verwaltung ───────────────────────────── */

export const aiServers = {
  rows(): AiServerRow[] {
    return db().prepare('SELECT * FROM ai_servers ORDER BY name COLLATE NOCASE, created_at').all() as AiServerRow[];
  },

  row(id: string): AiServerRow | undefined {
    return db().prepare('SELECT * FROM ai_servers WHERE id = ?').get(id) as AiServerRow | undefined;
  },

  get(id: string): AiServerRow {
    const r = this.row(id);
    if (!r) throw new NotFoundError('KI-Server');
    return r;
  },

  admin(r: AiServerRow): AiServerAdmin {
    return {
      id: r.id,
      name: r.name,
      backend: r.backend === 'openai' ? 'openai' : 'ollama',
      baseUrl: r.base_url,
      apiKeyConfigured: !!r.api_key_enc,
      model: r.model,
      reasoning: aiReasoning(r.reasoning),
      enabled: !!r.enabled,
      allUsers: !!r.all_users,
      ...serverAccess.get(r.id),
      createdAt: r.created_at,
    };
  },

  create(input: AiServerInputData, scope: string | null, id = uuid()): AiServerRow {
    if (this.rows().length >= MAX_AI_SERVERS) throw new BadRequestError(`Höchstens ${MAX_AI_SERVERS} KI-Server`);
    const baseUrl = normalizeAiUrl(input.baseUrl);
    assertAiUrl(baseUrl);
    const key = input.apiKey?.trim();
    db().transaction(() => {
      db()
        .prepare('INSERT INTO ai_servers (id, name, backend, base_url, api_key_enc, model, reasoning, enabled, all_users) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(
          id,
          input.name.trim() || hostOf(baseUrl),
          input.backend,
          baseUrl,
          key ? encrypt(key) : null,
          input.model.trim(),
          aiReasoning(input.reasoning),
          input.enabled ? 1 : 0,
          input.allUsers ? 1 : 0,
        );
      serverAccess.set(id, input.userIds, input.groupIds, scope);
    })();
    invalidate();
    return this.get(id);
  },

  /**
   * apiKey leer = unverändert – aber nur für dieselbe Adresse: Der gespeicherte Schlüssel wird nie an einen anderen
   * Server gebunden (sonst ginge er beim nächsten Aufruf an einen fremden Host).
   */
  update(id: string, input: AiServerInputData, scope: string | null): AiServerRow {
    const prev = this.get(id);
    const baseUrl = normalizeAiUrl(input.baseUrl);
    assertAiUrl(baseUrl);
    const key = input.apiKey?.trim();
    if (!key && prev.api_key_enc && !sameAiOrigin(baseUrl, prev.base_url)) {
      throw new AppError(400, 'secret_required', 'Die Adresse wurde geändert – bitte den API-Schlüssel erneut eingeben oder „Schlüssel entfernen“ wählen');
    }
    db().transaction(() => {
      db()
        .prepare('UPDATE ai_servers SET name = ?, backend = ?, base_url = ?, api_key_enc = ?, model = ?, reasoning = ?, enabled = ?, all_users = ? WHERE id = ?')
        .run(
          input.name.trim() || prev.name,
          input.backend,
          baseUrl,
          key ? encrypt(key) : prev.api_key_enc,
          input.model.trim(),
          // Fehlt das Feld (ältere Clients, Import ohne Denkmodus), bleibt die bisherige Einstellung
          input.reasoning ? aiReasoning(input.reasoning) : prev.reasoning,
          input.enabled ? 1 : 0,
          input.allUsers ? 1 : 0,
          id,
        );
      serverAccess.set(id, input.userIds, input.groupIds, scope);
    })();
    invalidate();
    return this.get(id);
  },

  /** Schlüssel entfernen (z. B. Ollama ohne Authentifizierung nach einer Adressänderung) */
  clearKey(id: string) {
    db().prepare('UPDATE ai_servers SET api_key_enc = NULL WHERE id = ?').run(id);
    invalidate();
  },

  remove(id: string) {
    db().prepare('DELETE FROM ai_servers WHERE id = ?').run(id);
    invalidate();
  },
};

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/* ───────────────────────────── Nutzung ───────────────────────────── */

/** Ein nutzbarer KI-Server mit Backend */
export interface ResolvedServer {
  id: string;
  name: string;
  backend: 'ollama' | 'openai';
  /** Standardmodell des Servers (beim Standard-Server: aus den Einstellungen) */
  model: string;
  llm: LlmBackend;
  /** Schlüssel für Caches (ändert sich mit Adresse/Zugang) */
  key: string;
}

let backendCache = new Map<string, { key: string; llm: LlmBackend }>();
/** Nach Änderungen an den Servern: Backends und Modelllisten neu aufbauen */
function invalidate() {
  backendCache = new Map();
  onInvalidate.forEach((fn) => fn());
}
const onInvalidate: (() => void)[] = [];
export function onServersChanged(fn: () => void) {
  onInvalidate.push(fn);
}

function llmFor(id: string, cfg: { backend: 'ollama' | 'openai'; baseUrl: string; apiKey: string; reasoning: AiReasoningMode }): { key: string; llm: LlmBackend } {
  const key = `${id}|${cfg.backend}|${cfg.baseUrl}|${cfg.apiKey}|${cfg.reasoning}`;
  const hit = backendCache.get(id);
  if (hit?.key === key) return hit;
  const entry = { key, llm: createBackend(cfg) };
  backendCache.set(id, entry);
  return entry;
}

function standardServer(): ResolvedServer {
  const ai = config.ai;
  const { key, llm } = llmFor(AI_DEFAULT_SERVER, { ...ai, reasoning: aiReasoning(ai.reasoning) });
  return { id: AI_DEFAULT_SERVER, name: 'Standard', backend: ai.backend, model: ai.model, llm, key };
}

function fromRow(r: AiServerRow): ResolvedServer {
  const backend = r.backend === 'openai' ? 'openai' : 'ollama';
  const { key, llm } = llmFor(r.id, { backend, baseUrl: r.base_url, apiKey: r.api_key_enc ? decrypt(r.api_key_enc) : '', reasoning: aiReasoning(r.reasoning) });
  return { id: r.id, name: r.name, backend, model: r.model, llm, key };
}

/** Server unabhängig von der Zuweisung (Admin-Test, Modelllisten) */
export function serverById(id: string): ResolvedServer | null {
  if (id === AI_DEFAULT_SERVER) return standardServer();
  const r = aiServers.row(id);
  return r ? fromRow(r) : null;
}

/** Darf der Benutzer den Server nutzen? Der Standard-Server steht allen offen (Modelle regelt die Freigabe). */
export function canUseServer(userId: string, id: string): boolean {
  if (id === AI_DEFAULT_SERVER) return true;
  const r = aiServers.row(id);
  return !!r && !!r.enabled && serverAccess.canUse(r.id, !!r.all_users, userId);
}

/** Für den Benutzer wählbare Server (Standard zuerst) */
export function serversFor(userId: string): AiServerInfo[] {
  const extra = aiServers
    .rows()
    .filter((r) => r.enabled && serverAccess.canUse(r.id, !!r.all_users, userId))
    .map((r): AiServerInfo => ({ id: r.id, name: r.name, backend: r.backend === 'openai' ? 'openai' : 'ollama', ...(r.model ? { model: r.model } : {}) }));
  return [{ id: AI_DEFAULT_SERVER, name: 'Standard', backend: config.ai.backend, model: config.ai.model }, ...extra];
}

/** Gibt es überhaupt zusätzliche Server? (Sonst entfällt die Filterung nach Konten.) */
export function hasExtraServers(): boolean {
  return !!(db().prepare('SELECT 1 FROM ai_servers LIMIT 1').get() as unknown);
}

const validId = (v: unknown): string | null => (typeof v === 'string' && v.trim() && v.length <= 100 ? v.trim() : null);

/** Eigener Server des Benutzers (Einstellung), 'default' wenn keiner gewählt */
export function userServerId(userId: string): string {
  return validId(users.getSettings(userId).ai.server) ?? AI_DEFAULT_SERVER;
}

/** Wirksamer Server eines Kontos: eigene Wahl des Kontos, sonst der des Benutzers */
export function accountServerId(userId: string, account: Pick<AccountRecord, 'settings'> | null | undefined): string {
  return validId(account?.settings.aiServer) ?? userServerId(userId);
}

export function accountModel(account: Pick<AccountRecord, 'settings'> | null | undefined): string | null {
  return validId(account?.settings.aiModel);
}

export class AiServerUnavailableError extends AppError {
  constructor(where: string) {
    super(
      409,
      'ai_server_unavailable',
      `Der für ${where} gewählte KI-Server ist nicht (mehr) verfügbar. Bitte in den Einstellungen unter „KI-Assistent“ einen anderen wählen – ` +
        'die Inhalte werden nicht an einen anderen Server geschickt.',
    );
  }
}

/** Das Postfach bzw. Briefing, aus dem ein Inhalt stammt, gibt es nicht mehr: Sein KI-Server ist unbekannt, also ablehnen */
export class AiSourceUnknownError extends AppError {
  constructor(what: string) {
    super(
      409,
      'ai_server_unavailable',
      `${what} gibt es nicht mehr – damit ist nicht feststellbar, an welchen KI-Server die Inhalte gehen dürfen. Sie werden deshalb nicht verschickt.`,
    );
  }
}

/** Server zur ID, nur wenn der Benutzer ihn nutzen darf – sonst Fehler (kein Ausweichen) */
export function usableServer(userId: string, id: string, where: string): ResolvedServer {
  if (!canUseServer(userId, id)) throw new AiServerUnavailableError(where);
  const s = serverById(id);
  if (!s) throw new AiServerUnavailableError(where);
  return s;
}

/**
 * Konten des Benutzers, deren Inhalte an diesen KI-Server gehen dürfen (wirksamer Server = serverId).
 * Für Funktionen, die Daten mehrerer Postfächer zusammenführen (Chat-Suche, Rückblick, Briefing …).
 */
export function accountsOnServer(userId: string, accounts: Pick<AccountRecord, 'id' | 'settings'>[], serverId: string): Set<string> {
  return new Set(accounts.filter((a) => accountServerId(userId, a) === serverId).map((a) => a.id));
}
