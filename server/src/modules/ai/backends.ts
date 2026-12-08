/**
 * LLM-Backends. Neue Anbieter implementieren `LlmBackend` und werden in
 * `createBackend` eingetragen.
 */
import type { AiModelInfo, AiReasoningMode, AiTask } from '@tellr/shared';
import { HttpError } from '../../core/errors.js';
import { recordUsage, type TokenUsage } from './usage.js';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Was ein Aufruf braucht: `light` = kurze Einordnung bzw. Suchanfrage (JSON), für die das Modell nicht
 * nachdenken muss; `maxTokens` = Obergrenze der Ausgabe (inkl. Denken) – nur Schutz vor endlosen Antworten.
 */
const TASK_PROFILE: Record<AiTask, { light: boolean; maxTokens: number }> = {
  triage: { light: true, maxTokens: 4096 },
  search: { light: true, maxTokens: 2048 },
  'knowledge-search': { light: true, maxTokens: 2048 },
  'reply-search': { light: true, maxTokens: 2048 },
  summary: { light: false, maxTokens: 16_384 },
  action: { light: false, maxTokens: 16_384 },
  chat: { light: false, maxTokens: 16_384 },
  briefing: { light: false, maxTokens: 16_384 },
};

/** Gewünschtes Denken für einen Aufruf; null = nichts mitschicken (Verhalten des Servers) */
export function reasoningFor(mode: AiReasoningMode, task: AiTask): 'off' | 'low' | null {
  if (mode === 'server') return null;
  if (mode === 'off') return 'off';
  if (mode === 'low') return 'low';
  return TASK_PROFILE[task].light ? 'off' : 'low';
}

/** Zusatzfelder (Denken, Obergrenze), die nicht jeder Server kennt – mit Rückfall ohne sie */
interface RequestExtras {
  reasoning: 'off' | 'low' | null;
  maxTokens: number;
}

/**
 * Lehnt ein Server die Zusatzfelder ab (HTTP 400/422), wiederholt Tellr den Aufruf einmal ohne sie und merkt sich
 * das je Modell eine Stunde lang – danach wird es erneut versucht (Server-Update, anderes Modell …).
 */
const PLAIN_TTL_MS = 3600_000;
class PlainMemo {
  private until = new Map<string, number>();
  has(model: string) {
    const t = this.until.get(model);
    if (t === undefined) return false;
    if (Date.now() < t) return true;
    this.until.delete(model);
    return false;
  }
  set(model: string) {
    this.until.set(model, Date.now() + PLAIN_TTL_MS);
  }
}

const rejectsExtras = (status: number) => status === 400 || status === 422;

export interface ChatOptions {
  /** Wofür der Aufruf ist – bestimmt Denken und Obergrenze und erscheint in der Verbrauchsstatistik */
  task: AiTask;
  temperature: number;
  signal: AbortSignal;
  /** Antwort als JSON-Objekt erzwingen (sofern das Backend es unterstützt, z. B. Ollama) */
  json?: boolean;
  /** Ollama: wie lange das Modell danach geladen bleibt (0 = sofort entladen, "5m", …) */
  keepAlive?: number | string;
  /** Ollama: Kontextgröße in Tokens (Standard des Servers, wenn nicht gesetzt) */
  numCtx?: number;
  /** Token-Verbrauch des Aufrufs (sofern der Server ihn meldet) */
  onUsage?: (usage: TokenUsage) => void;
}

export interface LlmBackend {
  readonly name: string;
  listModels(): Promise<AiModelInfo[]>;
  /** Liefert die Antwort Stück für Stück */
  chatStream(model: string, messages: ChatMessage[], opts: ChatOptions): AsyncIterable<string>;
  /** Modell aus dem Speicher entladen (falls das Backend das kann, z. B. Ollama) */
  unload?(model: string): Promise<void>;
}

async function* readLines(body: ReadableStream<Uint8Array>): AsyncIterable<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (line) yield line;
    }
  }
  if (buffer.trim()) yield buffer.trim();
}

async function ensureOk(res: Response, what: string) {
  if (res.ok) return;
  const text = await res.text().catch(() => '');
  let msg = text;
  try {
    const j = JSON.parse(text);
    msg = j.error?.message ?? j.error ?? text;
  } catch {
    /* Text */
  }
  throw new HttpError(res.status, `${what}: ${msg || res.statusText}`);
}

/** Ollama (https://ollama.com) – /api/tags und /api/chat (NDJSON-Stream) */
export class OllamaBackend implements LlmBackend {
  readonly name = 'ollama';
  private plain = new PlainMemo();
  constructor(
    private baseUrl: string,
    private reasoning: AiReasoningMode = 'auto',
  ) {}

  async listModels(): Promise<AiModelInfo[]> {
    const res = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(4000) });
    await ensureOk(res, 'Ollama nicht erreichbar');
    const json = (await res.json()) as {
      models?: { name: string; size?: number; details?: { parameter_size?: string; quantization_level?: string; family?: string } }[];
    };
    return (json.models ?? [])
      .map((m) => ({
        name: m.name,
        sizeBytes: m.size,
        parameterSize: m.details?.parameter_size || undefined,
        quantization: m.details?.quantization_level || undefined,
        family: m.details?.family || undefined,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async *chatStream(model: string, messages: ChatMessage[], opts: ChatOptions): AsyncIterable<string> {
    const extras = this.plain.has(model) ? null : this.extras(opts);
    const request = (x: RequestExtras | null) =>
      fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          options: {
            temperature: opts.temperature,
            ...(opts.numCtx ? { num_ctx: opts.numCtx } : {}),
            ...(x ? { num_predict: x.maxTokens } : {}),
          },
          ...(opts.json ? { format: 'json' } : {}),
          ...(opts.keepAlive !== undefined ? { keep_alive: opts.keepAlive } : {}),
          // Ollama kennt nur an/aus (Stufen nur bei einzelnen Modellen) – „wenig“ bleibt beim Standard des Modells
          ...(x?.reasoning === 'off' ? { think: false } : {}),
        }),
        signal: opts.signal,
      });
    let res = await request(extras);
    if (extras && rejectsExtras(res.status)) {
      // z. B. „does not support thinking“ bei älterem Ollama bzw. Modell
      await res.body?.cancel().catch(() => undefined);
      res = await request(null);
      if (res.ok) this.plain.set(model);
    }
    await ensureOk(res, 'Ollama-Fehler');
    if (!res.body) return;
    for await (const line of readLines(res.body)) {
      const chunk = JSON.parse(line) as { message?: { content?: string }; error?: string; done?: boolean; prompt_eval_count?: number; eval_count?: number };
      if (chunk.error) throw new HttpError(502, `Ollama: ${chunk.error}`);
      if (chunk.message?.content) yield chunk.message.content;
      if (chunk.done) {
        if (chunk.prompt_eval_count !== undefined || chunk.eval_count !== undefined) {
          opts.onUsage?.({ promptTokens: chunk.prompt_eval_count ?? 0, cachedTokens: 0, completionTokens: chunk.eval_count ?? 0, reasoningTokens: 0 });
        }
        break;
      }
    }
  }

  private extras(opts: ChatOptions): RequestExtras | null {
    const reasoning = reasoningFor(this.reasoning, opts.task);
    // Bei „server“ bleibt die Anfrage wie früher: keine Obergrenze, die ein mitdenkendes Modell abschneiden könnte
    return reasoning ? { reasoning, maxTokens: TASK_PROFILE[opts.task].maxTokens } : null;
  }

  /** Dokumentierter Weg: leere Anfrage mit keep_alive 0 */
  async unload(model: string): Promise<void> {
    const res = await fetch(`${this.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, keep_alive: 0 }),
      signal: AbortSignal.timeout(10_000),
    });
    await ensureOk(res, 'Ollama: Modell nicht entladen');
  }
}

/** OpenAI-kompatible APIs (LM Studio, vLLM, LocalAI, OpenAI …) – /v1/models und /v1/chat/completions (SSE) */
export class OpenAiCompatibleBackend implements LlmBackend {
  readonly name = 'openai';
  private plain = new PlainMemo();
  constructor(
    private baseUrl: string,
    private apiKey: string,
    private reasoning: AiReasoningMode = 'auto',
  ) {}

  private headers(): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) h.Authorization = `Bearer ${this.apiKey}`;
    return h;
  }

  private url(path: string) {
    return /\/v1$/.test(this.baseUrl) ? `${this.baseUrl}${path}` : `${this.baseUrl}/v1${path}`;
  }

  async listModels(): Promise<AiModelInfo[]> {
    const res = await fetch(this.url('/models'), { headers: this.headers(), signal: AbortSignal.timeout(5000) });
    await ensureOk(res, 'KI-Server nicht erreichbar');
    const json = (await res.json()) as { data?: { id: string }[] };
    return (json.data ?? []).map((m) => ({ name: m.id })).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * opts.json/keepAlive werden bewusst ignoriert: nicht alle kompatiblen Server unterstützen sie.
   * Denken: „aus“ über chat_template_kwargs.enable_thinking (vLLM-Chat-Templates, z. B. Hetzner Inference),
   * „wenig“ über reasoning_effort. Denk-Text (message.reasoning bzw. reasoning_content) wird nicht ausgegeben.
   */
  async *chatStream(model: string, messages: ChatMessage[], opts: ChatOptions): AsyncIterable<string> {
    const reasoning = reasoningFor(this.reasoning, opts.task);
    const extras = this.plain.has(model) ? null : reasoning;
    const request = (x: 'off' | 'low' | null) =>
      fetch(this.url('/chat/completions'), {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          model,
          messages,
          stream: true,
          temperature: opts.temperature,
          ...(x
            ? {
                // Verbrauch im letzten Stück mitschicken lassen
                stream_options: { include_usage: true },
                max_tokens: TASK_PROFILE[opts.task].maxTokens,
                ...(x === 'off' ? { chat_template_kwargs: { enable_thinking: false } } : { reasoning_effort: 'low' }),
              }
            : {}),
        }),
        signal: opts.signal,
      });
    let res = await request(extras);
    if (extras && rejectsExtras(res.status)) {
      // Server kennt eines der Zusatzfelder nicht (z. B. OpenAI ohne chat_template_kwargs) – wie früher ohne sie
      await res.body?.cancel().catch(() => undefined);
      res = await request(null);
      if (res.ok) this.plain.set(model);
    }
    await ensureOk(res, 'KI-Fehler');
    if (!res.body) return;
    for await (const line of readLines(res.body)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') break;
      const chunk = JSON.parse(data) as {
        choices?: { delta?: { content?: string } }[];
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number | null } | null;
          completion_tokens_details?: { reasoning_tokens?: number | null } | null;
        } | null;
      };
      const text = chunk.choices?.[0]?.delta?.content;
      if (text) yield text;
      if (chunk.usage) {
        opts.onUsage?.({
          promptTokens: chunk.usage.prompt_tokens ?? 0,
          cachedTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
          completionTokens: chunk.usage.completion_tokens ?? 0,
          reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens ?? 0,
        });
      }
    }
  }
}

export function createBackend(cfg: { backend: 'ollama' | 'openai'; baseUrl: string; apiKey: string; reasoning?: AiReasoningMode }): LlmBackend {
  return cfg.backend === 'openai' ? new OpenAiCompatibleBackend(cfg.baseUrl, cfg.apiKey, cfg.reasoning) : new OllamaBackend(cfg.baseUrl, cfg.reasoning);
}

/** Ziel eines KI-Aufrufs: Server samt Backend und das Modell darauf */
export interface AiTarget {
  server: { id: string; name: string; key: string; llm: LlmBackend };
  model: string;
}

/** Modelllisten je Server kurz zwischenspeichern, damit nicht jede KI-Anfrage den Server danach fragt */
const MODELS_TTL_MS = 60_000;
const MODELS_FAILED_TTL_MS = 15_000;
const modelCache = new Map<string, { key: string; at: number; ttl: number; names: Promise<Set<string> | null> }>();

/**
 * Namen der Modelle auf dem KI-Server. null, wenn die Liste nicht abrufbar ist – dann wird nichts aussortiert,
 * und der eigentliche Aufruf liefert die aussagekräftigere Fehlermeldung.
 */
export function availableModels(server: AiTarget['server']): Promise<Set<string> | null> {
  const now = Date.now();
  const hit = modelCache.get(server.id);
  if (hit?.key === server.key && now - hit.at < hit.ttl) return hit.names;
  const entry = { key: server.key, at: now, ttl: MODELS_TTL_MS, names: Promise.resolve<Set<string> | null>(null) };
  entry.names = server.llm.listModels().then(
    (list) => new Set(list.map((m) => m.name)),
    () => {
      entry.ttl = MODELS_FAILED_TTL_MS;
      return null;
    },
  );
  modelCache.set(server.id, entry);
  return entry.names;
}

/** Liegt das Modell auf dem Server? Ollama nimmt „name“ auch für „name:latest“. Ohne Liste: ja. */
export function isModelAvailable(known: Set<string> | null, model: string): boolean {
  return !known || known.has(model) || (!model.includes(':') && known.has(`${model}:latest`));
}

/** Verbrauch des Aufrufs in die Statistik (Server, Modell, Funktion) */
function withUsage(target: AiTarget, opts: ChatOptions): ChatOptions {
  return {
    ...opts,
    onUsage: (u) => {
      opts.onUsage?.(u);
      recordUsage({ serverId: target.server.id, model: target.model, task: opts.task }, u);
    },
  };
}

/** Komplette (nicht gestreamte) Antwort */
export async function chatComplete(target: AiTarget, messages: ChatMessage[], opts: ChatOptions): Promise<string> {
  let out = '';
  for await (const chunk of target.server.llm.chatStream(target.model, messages, withUsage(target, opts))) out += chunk;
  return out;
}

/** Antwort Stück für Stück */
export function chatStream(target: AiTarget, messages: ChatMessage[], opts: ChatOptions): AsyncIterable<string> {
  return target.server.llm.chatStream(target.model, messages, withUsage(target, opts));
}
