/**
 * KI-Modul: Umschreiben, Formulieren, Zusammenfassen, Übersetzen … über ein
 * lokales LLM (Ollama) oder eine OpenAI-kompatible API. Alles bleibt auf eigener
 * Infrastruktur – es werden keine Mails an Dritte geschickt.
 */
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AI_DEFAULT_SERVER, type AiChatEvent, type AiChatRequest, type AiKnowledgeSourceInfo, type AiReviewSourceInfo, type AiReplyContextRequest, type AiReplyContextResult, type AiRequest, type AiServerChoice, type AiStatus } from '@tellr/shared';
import { config } from '../../config.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type AccountRecord, type ModuleContext } from '../../core/module.js';
import { users } from '../../core/users.js';
import { parse } from '../../routes/util.js';
import { isAdminReq } from '../../routes/admin.js';
import { AppError, NotFoundError, publicErrorMessage } from '../../core/errors.js';
import { chatStream } from './backends.js';
import { buildMessages, createFenceFilter } from './prompts.js';
import { safeTimeZone } from '../../core/knowledge.js';
import { buildChatSystem, formatSources, planSearch, searchMailbox, trimHistory } from './chat.js';
import { collectReview, formatKnowledge, formatReview, pickSources, planKnowledgeSearch, registerCoreSources, reviewLabel, reviewSourceInfos, searchSources, sourceInfos, toKnowledgeItems } from './knowledge.js';
import { BACKGROUND_MAX, buildReplyContext } from './reply-context.js';
import { chatStore, migrations as chatMigrations } from './store.js';
import { accessMigrations, defaultModelFor, modelAccess, resolveTarget } from './access.js';
import { modelAccessRoutes, modelAccessConfigSections } from './access-routes.js';
import { aiServerRoutes, aiServerConfigSections } from './server-routes.js';
import { usageMigrations } from './usage.js';
import { AiSourceUnknownError, accountServerId, accountsOnServer, aiServers, canUseServer, serverById, serversFor, serverMigrations, userServerId } from './servers.js';
import { briefingDetail, briefingInfo, briefingMigrations, briefingStore, chatContextOf, generateBriefing, registerBriefingWatcher } from './briefing.js';

let pruneTimer: NodeJS.Timeout | null = null;

function requireEnabled() {
  if (!config.ai.enabled) throw new AppError(503, 'ai_disabled', 'Der KI-Assistent ist deaktiviert');
}

const requestSchema = z.object({
  action: z.enum(['rewrite', 'formal', 'friendly', 'shorter', 'longer', 'fix', 'translate', 'summarize', 'reply', 'compose', 'subject', 'extract_tasks', 'custom']),
  text: z.string().max(100_000).default(''),
  instruction: z.string().max(4000).optional(),
  language: z.string().max(60).optional(),
  context: z.string().max(100_000).optional(),
  model: z.string().max(200).optional(),
  html: z.boolean().optional(),
  background: z.string().max(BACKGROUND_MAX + 100).optional(),
  accountId: z.string().max(500).optional(),
  sourceAccountId: z.string().max(500).optional(),
});

const sourceIds = z.array(z.string().max(64)).max(30);
const timeZoneSchema = z.string().max(64).optional();

/** Wochenrückblick: Zeitraum vom Browser (lokale Woche), höchstens 31 Tage */
const reviewSchema = z
  .object({
    start: z.string().datetime({ offset: true }),
    end: z.string().datetime({ offset: true }),
    sources: sourceIds.optional(),
    sourceAccounts: z
      .record(z.string().max(64), z.array(z.string().max(200)).max(50))
      .refine((r) => Object.keys(r).length <= 30, 'Zu viele Quellen')
      .optional(),
  })
  .refine((r) => Date.parse(r.end) > Date.parse(r.start) && Date.parse(r.end) - Date.parse(r.start) <= 31 * 86_400_000, 'Ungültiger Zeitraum');

const replyContextSchema = z.object({
  text: z.string().max(100_000).default(''),
  from: z.string().max(500).optional(),
  subject: z.string().max(2000).optional(),
  pastReplies: z.boolean().default(false),
  sources: sourceIds.default([]),
  timeZone: timeZoneSchema,
  model: z.string().max(200).optional(),
  accountId: z.string().max(500).optional(),
});

const chatSchema = z.object({
  messages: z
    .array(z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(50_000) }))
    .min(1)
    .max(100)
    .refine((m) => m[m.length - 1]!.role === 'user', 'Die letzte Nachricht muss vom Benutzer sein'),
  context: z.object({ kind: z.enum(['message', 'conversation', 'meeting', 'briefing']), title: z.string().max(500), text: z.string().max(100_000) }).optional(),
  searchMailbox: z.boolean().optional(),
  searchKnowledge: z.boolean().optional(),
  knowledgeSources: sourceIds.optional(),
  review: reviewSchema.optional(),
  timeZone: timeZoneSchema,
  model: z.string().max(200).optional(),
  contextKey: z.string().max(4000).optional(),
  serverId: z.string().min(1).max(100).optional(),
});

const knowledgeSchema = z.object({
  n: z.number().int().min(1).max(1000),
  title: z.string().max(2000),
  url: z.string().max(4000),
  location: z.string().max(2000).optional(),
  source: z.string().max(200),
  sourceId: z.string().max(64).optional(),
  icon: z.string().max(64).optional(),
  date: z.string().max(60).optional(),
});

const sourceSchema = z.object({
  accountId: z.string().max(500),
  folderId: z.string().max(2000),
  id: z.string().max(2000),
  subject: z.string().max(2000),
  from: z.object({ name: z.string().max(500).optional(), address: z.string().max(500) }).optional(),
  date: z.string().max(60),
});

const storedChatSchema = z.object({
  title: z.string().trim().min(1).max(200),
  titleManual: z.boolean().optional(),
  contextKey: z.string().max(4000).nullish(),
  context: z.object({ kind: z.enum(['message', 'conversation', 'meeting', 'briefing']), title: z.string().max(500), text: z.string().max(100_000) }).nullish(),
  replyRef: z.object({ accountId: z.string().max(500), folderId: z.string().max(2000), id: z.string().max(2000) }).nullish(),
  searchMailbox: z.boolean(),
  searchKnowledge: z.boolean().optional(),
  knowledgeSources: sourceIds.optional(),
  model: z.string().max(200).nullish(),
  serverId: z.string().min(1).max(100).nullish(),
  messages: z
    .array(
      z.object({
        id: z.string().max(100),
        role: z.enum(['user', 'assistant']),
        content: z.string().max(100_000),
        sources: z.array(sourceSchema).max(50).optional(),
        searchQuery: z.string().max(1000).optional(),
        knowledge: z.array(knowledgeSchema).max(80).optional(),
        knowledgeQuery: z.string().max(1000).optional(),
        error: z.string().max(2000).optional(),
      }),
    )
    .max(500),
});

const CHAT_ID = /^[A-Za-z0-9_-]{8,64}$/;

const briefingRefSchema = z.object({
  accountId: z.string().min(1).max(500),
  calendarId: z.string().min(1).max(2000),
  eventId: z.string().min(1).max(2000),
  start: z.string().min(1).max(60),
});

const briefingEventSchema = briefingRefSchema.extend({
  title: z.string().max(500).default(''),
  end: z.string().max(60),
  location: z.string().max(1000).nullish(),
  description: z.string().max(20_000).nullish(),
  organizer: z.object({ name: z.string().max(300).optional(), address: z.string().max(320) }).nullish(),
  attendees: z.array(z.object({ name: z.string().max(300).optional(), address: z.string().max(320), type: z.enum(['required', 'optional', 'resource']).optional() })).max(300).default([]),
});

/**
 * KI-Aufrufe binden das (gemeinsame) Modell für Sekunden bis Minuten: höchstens 30 je Minute und Benutzer.
 * Je Benutzer statt je Netz – die Authentifizierung (globaler onRequest-Hook) läuft vor dem Rate-Limit-Hook der Route.
 */
const aiRateLimit = (name: string) => ({
  rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => (req.user?.id ? `ai-${name}:${req.user.id}` : byNet(req)) },
});

/**
 * Eigenes Konto zur ID (ohne ID = null). Unbekannte und fremde Konten lehnt es ab, statt sie wie „kein Postfach“ zu
 * behandeln – sonst ginge der Inhalt still an den Server des Benutzers.
 */
function ownAccount(ctx: ModuleContext, userId: string, id: string | null | undefined): AccountRecord | null {
  if (!id) return null;
  const acc = ctx.accounts.findById(id);
  if (!acc || acc.userId !== userId) throw new AiSourceUnknownError('Das Postfach dieses Inhalts');
  return acc;
}

/** Konto zum Chat-Kontext ("message|konto|…", "conversation|konto|…", "briefing|id") */
function accountOfContext(ctx: ModuleContext, userId: string, key: string | undefined): AccountRecord | null {
  if (!key) return null;
  const [kind, id] = key.split('|');
  if (kind === 'message' || kind === 'conversation') return ownAccount(ctx, userId, id);
  if (kind === 'briefing' && id) {
    const row = briefingStore.get(userId, id);
    if (!row) throw new AiSourceUnknownError('Das Briefing');
    return ownAccount(ctx, userId, row.account_id);
  }
  return null;
}

/**
 * Konto und KI-Server eines Chats. Ein begonnener Chat (serverId) bleibt bei dem Server, an den sein Verlauf ging –
 * auch wenn der Kontext entfernt wurde, das Briefing schon aufgeräumt ist oder der Benutzer inzwischen einen anderen
 * Server gewählt hat. Hat das Postfach des Kontexts jetzt einen anderen Server, passt beides nicht mehr zusammen.
 */
function chatServer(ctx: ModuleContext, userId: string, contextKey: string | undefined, serverId: string | undefined): { account: AccountRecord | null; serverId?: string } {
  let account: AccountRecord | null = null;
  try {
    account = accountOfContext(ctx, userId, contextKey);
  } catch (err) {
    if (!serverId || !(err instanceof AiSourceUnknownError)) throw err;
  }
  if (serverId && account && accountServerId(userId, account) !== serverId) {
    throw new AppError(409, 'ai_server_changed', 'Das Postfach dieses Chats nutzt inzwischen einen anderen KI-Server. Der bisherige Verlauf wird nicht dorthin geschickt – bitte einen neuen Chat beginnen.');
  }
  if (serverId && !canUseServer(userId, serverId)) {
    throw new AppError(409, 'ai_server_unavailable', 'Der KI-Server dieses Chats ist nicht (mehr) verfügbar. Der bisherige Verlauf wird nicht an einen anderen geschickt – bitte einen neuen Chat beginnen.');
  }
  return serverId ? { account, serverId } : { account };
}

/** Gespeicherte Chats nach der Aufbewahrungsfrist des jeweiligen Benutzers löschen */
function pruneChats(log: FastifyBaseLogger) {
  try {
    let removed = 0;
    for (const userId of chatStore.usersWithChats()) {
      const days = users.getSettings(userId).ai.chatRetentionDays ?? 90;
      if (days > 0) removed += chatStore.pruneUser(userId, days);
    }
    if (removed) log.info({ removed }, 'Alte KI-Chats entfernt');
    const briefings = briefingStore.prune();
    if (briefings) log.info({ removed: briefings }, 'Alte Besprechungs-Briefings entfernt');
  } catch (err) {
    log.warn({ err }, 'KI-Chats aufräumen fehlgeschlagen');
  }
}

export default defineModule({
  id: 'ai',
  name: 'KI-Assistent',
  get description() {
    return `Schreibhilfe über ${config.ai.backend === 'openai' ? 'OpenAI-kompatible API' : 'Ollama'}`;
  },
  /** Feature-Flag folgt der Einstellung "KI aktiviert" (Admin-Bereich oder .env) */
  get features() {
    return config.ai.enabled ? ['ai'] : [];
  },
  migrations: [...chatMigrations, ...accessMigrations, ...briefingMigrations, ...serverMigrations, ...usageMigrations],
  configSections: [...modelAccessConfigSections, ...aiServerConfigSections],

  init(ctx) {
    const log = ctx.log.child({ module: 'ai' });
    // Kalender und Aufgaben aller Konten als Wissensquellen, dazu Beiträge zum Wochenrückblick
    registerCoreSources(ctx);
    // Briefings vor Terminen im Vorfeld erstellen und daran erinnern (Termine aus den Terminerinnerungen)
    registerBriefingWatcher(ctx);
    setTimeout(() => pruneChats(log), 90_000).unref();
    pruneTimer = setInterval(() => pruneChats(log), 24 * 3600_000);
    pruneTimer.unref();
  },

  shutdown() {
    if (pruneTimer) clearInterval(pruneTimer);
  },

  routes(app, ctx) {
    /**
     * Status des KI-Servers für ein Konto (?accountId=), einen gewählten Server (?server=) oder den eigenen Server
     * des Benutzers. Modelle: auf dem Standard-Server nur die freigegebenen.
     */
    app.get<{ Querystring: { accountId?: string; server?: string; contextKey?: string } }>('/status', async (req): Promise<AiStatus> => {
      // Interne Adresse des KI-Servers und rohe Fehlermeldungen (Hostnamen, IPs, Ports) nur für Admins
      const admin = isAdminReq(req);
      const userId = req.user.id;
      const q = req.query;
      let account: AccountRecord | null = null;
      try {
        account =
          typeof q.accountId === 'string' && q.accountId
            ? ownAccount(ctx, userId, q.accountId)
            : accountOfContext(ctx, userId, typeof q.contextKey === 'string' ? q.contextKey.slice(0, 4000) : undefined);
      } catch (err) {
        // Mit ausdrücklichem Server (begonnener Chat) gilt dieser, sonst ist keiner feststellbar
        if (!(err instanceof AiSourceUnknownError)) throw err;
        if (!q.server) return { enabled: config.ai.enabled, reachable: false, models: [], restricted: false, serverUnavailable: true, error: err.message };
      }
      const serverId = typeof req.query.server === 'string' && req.query.server ? req.query.server.slice(0, 100) : accountServerId(userId, account);
      const isStandard = serverId === AI_DEFAULT_SERVER;
      const info = serversFor(userId).find((x) => x.id === serverId);
      const server = canUseServer(userId, serverId) ? serverById(serverId) : null;
      const allowed = isStandard ? modelAccess.allowedFor(userId) : null;
      const restricted = allowed !== null;
      if (!server || !info) {
        return { enabled: config.ai.enabled, reachable: false, models: [], restricted, serverUnavailable: true, error: 'Der gewählte KI-Server ist nicht (mehr) verfügbar' };
      }
      const baseUrl = admin ? (isStandard ? config.ai.baseUrl : aiServers.row(serverId)?.base_url) || undefined : undefined;
      // Wirksames Standardmodell (Postfach → Benutzer → Server), ohne Wahl im Chat
      let model: string | undefined;
      try {
        model = config.ai.enabled ? (await resolveTarget(userId, { account, serverId })).model : isStandard ? defaultModelFor(userId, allowed) || undefined : server.model || undefined;
      } catch {
        model = undefined;
      }
      let serverModel: string | undefined;
      try {
        serverModel = isStandard ? defaultModelFor(userId, allowed) || undefined : server.model || undefined;
      } catch {
        serverModel = undefined;
      }
      if (!config.ai.enabled) return { enabled: false, reachable: false, baseUrl, model, serverModel, models: [], restricted, server: info };
      try {
        const details = (await server.llm.listModels()).filter((m) => !allowed || allowed.includes(m.name));
        if (!model && details[0]) model = details[0].name;
        return { enabled: true, reachable: true, baseUrl, model, serverModel: serverModel ?? details[0]?.name, models: details.map((m) => m.name), modelDetails: details, restricted, server: info };
      } catch (err) {
        const error = admin ? (err as Error).message : 'Der KI-Server ist derzeit nicht erreichbar';
        return { enabled: true, reachable: false, baseUrl, model, serverModel, models: [], restricted, error, server: info };
      }
    });

    /** Wählbare KI-Server und die Zuordnung der Postfächer (Einstellungen → KI-Assistent) */
    app.get('/servers', async (req): Promise<AiServerChoice> => {
      const userId = req.user.id;
      const seen = new Set<string>();
      const accounts = (['mail', 'calendar', 'tasks'] as const)
        .flatMap((cap) => ctx.accounts.withCapability(userId, cap))
        .filter((a) => !seen.has(a.id) && seen.add(a.id))
        .map((a) => ({
          id: a.id,
          name: a.name,
          email: a.email,
          server: typeof a.settings.aiServer === 'string' && a.settings.aiServer ? a.settings.aiServer : null,
          model: typeof a.settings.aiModel === 'string' && a.settings.aiModel ? a.settings.aiModel : null,
          effective: accountServerId(userId, a),
        }));
      return { servers: serversFor(userId), userServer: userServerId(userId), accounts };
    });

    modelAccessRoutes(app);
    aiServerRoutes(app);

    /** Führt eine KI-Aktion aus und streamt das Ergebnis als text/plain */
    app.post('/run', { config: aiRateLimit('run') }, async (req, reply) => {
      requireEnabled();
      const body = parse(requestSchema, req.body) as AiRequest;
      const settings = users.getSettings(req.user.id);
      // KI-Server des Postfachs, aus dem der Text stammt (sonst der des Benutzers)
      const target = await resolveTarget(req.user.id, { account: ownAccount(ctx, req.user.id, body.accountId), wanted: [body.model] });
      // Antwort mit einem anderen Absenderkonto: Die Originalmail darf nur an den KI-Server ihres Postfachs
      const source = ownAccount(ctx, req.user.id, body.sourceAccountId);
      if (source && accountServerId(req.user.id, source) !== target.server.id) {
        throw new AppError(
          409,
          'ai_server_mismatch',
          `Die ursprüngliche E-Mail stammt aus dem Postfach „${source.name}“, das einen anderen KI-Server nutzt als der gewählte Absender. Damit sie nicht an den falschen Server geht, bitte einen Absender aus „${source.name}“ wählen – oder die KI hier nicht verwenden.`,
        );
      }
      const messages = buildMessages(body, settings.ai.defaultLanguage || 'Deutsch');

      const controller = new AbortController();
      // Abbruch, wenn der Client die Verbindung schließt (nicht req 'close' – das feuert nach dem Body)
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) controller.abort();
      });

      // Erstes Stück vorab holen, damit Fehler noch als JSON-Fehler zurückgehen können
      const iterator = chatStream(target, messages, { task: 'action', temperature: config.ai.temperature, signal: controller.signal })[Symbol.asyncIterator]();
      const first = await iterator.next();

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      });
      const filter = createFenceFilter();
      try {
        if (!first.done) res.write(filter.push(first.value));
        for (;;) {
          const next = await iterator.next();
          if (next.done) break;
          const out = filter.push(next.value);
          if (out) res.write(out);
        }
        res.write(filter.end());
      } catch (err) {
        if (!controller.signal.aborted) {
          req.log.warn({ err }, 'KI-Stream abgebrochen');
          res.write(`\n\n[Fehler: ${publicErrorMessage((err as Error).message)}]`);
        }
      } finally {
        res.end();
      }
    });

    /* ───────────── Besprechungs-Briefings ───────────── */

    /** Briefing zu einem Termin (null = noch keins) */
    app.get('/briefings/by-event', async (req) => {
      const q = parse(briefingRefSchema, req.query);
      const row = briefingStore.byEvent(req.user.id, q);
      return row ? briefingDetail(row) : null;
    });

    /** Briefing samt Material für den KI-Chat („Fragen stellen“) */
    app.get<{ Params: { id: string } }>('/briefings/:id/chat-context', async (req) => {
      const row = briefingStore.get(req.user.id, req.params.id);
      if (!row) throw new NotFoundError('Briefing');
      return { title: row.title, text: chatContextOf(row) };
    });

    /** Briefing erstellen bzw. aktualisieren (läuft im Hintergrund, Fortschritt per Ereignis „ai.briefing“) */
    app.post('/briefings', { config: aiRateLimit('briefing') }, async (req) => {
      requireEnabled();
      const body = parse(z.object({ event: briefingEventSchema, timeZone: timeZoneSchema }), req.body);
      // Server und Modell vorab prüfen, damit „kein Modell freigegeben“ bzw. „Server nicht verfügbar“ sofort zurückkommt
      await resolveTarget(req.user.id, { account: ownAccount(ctx, req.user.id, body.event.accountId) });
      const info = generateBriefing(ctx, req.user.id, { ...body.event, title: body.event.title || '(Ohne Titel)' }, { auto: false, timeZone: body.timeZone });
      return info;
    });

    app.delete<{ Params: { id: string } }>('/briefings/:id', async (req) => {
      const row = briefingStore.get(req.user.id, req.params.id);
      if (row) briefingStore.remove(req.user.id, row.id);
      return { ok: true, info: row ? briefingInfo(row) : null };
    });

    /* ───────────── Gespeicherte Chats ───────────── */

    app.get('/chats', async (req) => chatStore.list(req.user.id));

    /** Für den Benutzer verfügbare Wissensquellen (Schalter im Chat und im Dialog „Antwort vorschlagen“) */
    app.get('/knowledge-sources', async (req): Promise<AiKnowledgeSourceInfo[]> => sourceInfos(ctx, req.user.id));
    app.get('/review-sources', async (req): Promise<AiReviewSourceInfo[]> => reviewSourceInfos(ctx, req.user.id));

    /**
     * Hintergrund für „Antwort vorschlagen“: frühere eigene Antworten auf ähnliche Mails und Treffer aus den
     * gewählten Wissensquellen. Der Client gibt das Ergebnis als `background` an POST /run weiter.
     */
    app.post('/reply-context', { config: aiRateLimit('reply-context') }, async (req, reply): Promise<AiReplyContextResult> => {
      requireEnabled();
      const body = parse(replyContextSchema, req.body) as AiReplyContextRequest;
      const account = ownAccount(ctx, req.user.id, body.accountId);
      const target = await resolveTarget(req.user.id, { account, wanted: [body.model] });
      // Frühere Antworten und Kalender/Aufgaben nur aus Postfächern desselben KI-Servers
      const allowed = accountsOnServer(req.user.id, ctx.accounts.list(req.user.id), target.server.id);
      const controller = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) controller.abort();
      });
      return buildReplyContext(ctx, req.user.id, body, target, safeTimeZone(body.timeZone), controller.signal, allowed);
    });

    /** Neuester Chat zu einem Kontext (z. B. derselben Mail) – null, wenn keiner existiert */
    app.get<{ Querystring: { key?: string } }>('/chats/by-key', async (req) => (req.query.key ? chatStore.byKey(req.user.id, req.query.key) : null));

    app.get<{ Params: { id: string } }>('/chats/:id', async (req) => {
      const chat = chatStore.get(req.user.id, req.params.id);
      if (!chat) throw new NotFoundError('Chat');
      return chat;
    });

    /** Anlegen oder ersetzen (die ID vergibt der Client) */
    app.put<{ Params: { id: string } }>('/chats/:id', async (req) => {
      if (!CHAT_ID.test(req.params.id)) throw new AppError(400, 'invalid_id', 'Ungültige Chat-ID');
      const body = parse(storedChatSchema, req.body);
      const saved = chatStore.upsert(req.user.id, req.params.id, body);
      if (!saved) throw new NotFoundError('Chat');
      return saved;
    });

    app.patch<{ Params: { id: string } }>('/chats/:id', async (req) => {
      const { title } = parse(z.object({ title: z.string().trim().min(1).max(200) }), req.body);
      if (!chatStore.rename(req.user.id, req.params.id, title)) throw new NotFoundError('Chat');
      return { ok: true };
    });

    app.delete<{ Params: { id: string } }>('/chats/:id', async (req) => {
      chatStore.remove(req.user.id, req.params.id);
      return { ok: true };
    });

    app.delete('/chats', async (req) => ({ removed: chatStore.removeAll(req.user.id) }));

    /**
     * KI-Chat: freie Fragen (global, zu einer Mail oder zu einem Verlauf), optional mit Postfach-Suche und
     * Wissensquellen („Frag Tellr“) oder als Wochenrückblick. Antwort als NDJSON-Stream (AiChatEvent je Zeile).
     */
    app.post('/chat', { config: aiRateLimit('chat') }, async (req, reply) => {
      requireEnabled();
      const body = parse(chatSchema, req.body) as AiChatRequest;
      const settings = users.getSettings(req.user.id);
      // KI-Server des Kontexts (Mail, Verlauf, Briefing) bzw. des Benutzers. Gesucht wird nur in Postfächern, deren
      // Inhalte an diesen Server gehen dürfen.
      const target = await resolveTarget(req.user.id, { ...chatServer(ctx, req.user.id, body.contextKey, body.serverId), wanted: [body.model] });
      const allowed = accountsOnServer(req.user.id, ctx.accounts.list(req.user.id), target.server.id);
      const language = settings.ai.defaultLanguage || 'Deutsch';
      const history = trimHistory(body.messages);

      const controller = new AbortController();
      reply.raw.on('close', () => {
        if (!reply.raw.writableFinished) controller.abort();
      });

      reply.hijack();
      const res = reply.raw;
      res.writeHead(200, {
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      });
      const send = (e: AiChatEvent) => {
        if (!res.writableEnded) res.write(`${JSON.stringify(e)}\n`);
      };

      try {
        send({ t: 'server', id: target.server.id });
        const timeZone = safeTimeZone(body.timeZone);
        let sources: string | undefined;
        let searchQuery: string | undefined;
        let searched = false;
        let sourceCount = 0;
        let knowledge: string | undefined;
        let knowledgeQuery: string | undefined;
        let knowledgeSearched = false;
        let knowledgeNames: string | undefined;
        let review: string | undefined;
        let reviewTitle: string | undefined;

        if (body.review) {
          // Wochenrückblick: Daten der Woche statt Suche
          send({ t: 'status', text: 'Sammle die Daten der Woche …' });
          const range = { start: new Date(body.review.start).toISOString(), end: new Date(body.review.end).toISOString() };
          const collected = await collectReview(ctx, req.user.id, range, timeZone, controller.signal, { sources: body.review.sources, sourceAccounts: body.review.sourceAccounts, allowedAccounts: allowed });
          const formatted = formatReview(collected.sections, timeZone);
          review = formatted.text;
          reviewTitle = reviewLabel(range, timeZone);
          send({ t: 'knowledge', query: reviewTitle, items: formatted.items, ...(collected.failed.length ? { failed: collected.failed } : {}) });
        } else {
          if (body.searchMailbox) {
            send({ t: 'status', text: 'Überlege, wonach gesucht werden soll …' });
            const planned = await planSearch(target, history, !!body.context, controller.signal, timeZone);
            if (planned) {
              send({ t: 'status', text: `Durchsuche Postfach: ${planned}` });
              const found = await searchMailbox(ctx, req.user.id, planned, allowed);
              searched = true;
              searchQuery = found.query;
              if (found.items.length) {
                send({ t: 'status', text: `${found.items.length} Mails gefunden, lese die relevantesten …` });
                const formatted = await formatSources(ctx, req.user.id, found.items);
                sources = formatted.text;
                sourceCount = formatted.sources.length;
                send({ t: 'sources', items: formatted.sources, query: found.query });
              } else {
                send({ t: 'sources', items: [], query: found.query });
              }
            }
          }
          if (controller.signal.aborted) return;

          // Wissensquellen (Wiki, Notizen, Team-Chat, Aufgaben, Kalender …); Nummern schließen an die Mails an.
          // Ältere Clients schicken nur searchKnowledge (= Wiki).
          const wanted = body.knowledgeSources ?? (body.searchKnowledge ? ['bookstack'] : []);
          const chosen = pickSources(ctx, req.user.id, wanted);
          if (chosen.length) {
            knowledgeNames = chosen.map((k) => k.name).join(', ');
            send({ t: 'status', text: `Überlege, wonach in ${knowledgeNames} gesucht werden soll …` });
            const plan = await planKnowledgeSearch(target, history, chosen, timeZone, controller.signal);
            if (plan) {
              send({ t: 'status', text: `Durchsuche ${knowledgeNames}: ${plan.label}` });
              const found = await searchSources(req.user.id, chosen, plan, timeZone, controller.signal, allowed);
              knowledgeSearched = true;
              knowledgeQuery = plan.label;
              const offset = sources ? sourceCount : 0;
              if (found.hits.length) knowledge = formatKnowledge(found.hits, offset, timeZone);
              send({ t: 'knowledge', query: plan.label, items: toKnowledgeItems(found.hits, offset), ...(found.failed.length ? { failed: found.failed } : {}) });
            }
          }
        }
        if (controller.signal.aborted) return;

        const messages = [
          {
            role: 'system' as const,
            content: buildChatSystem({
              user: req.user,
              language,
              context: body.context,
              sources,
              searchQuery,
              searched,
              knowledge,
              knowledgeQuery,
              knowledgeSearched,
              knowledgeNames,
              review,
              reviewLabel: reviewTitle,
              timeZone,
            }),
          },
          ...history,
        ];
        send({ t: 'status', text: 'Die KI denkt nach …' });
        for await (const chunk of chatStream(target, messages, { task: 'chat', temperature: config.ai.temperature, signal: controller.signal })) {
          send({ t: 'delta', v: chunk });
        }
        send({ t: 'done' });
      } catch (err) {
        if (!controller.signal.aborted) {
          req.log.warn({ err }, 'KI-Chat fehlgeschlagen');
          send({ t: 'error', message: publicErrorMessage((err as Error).message) });
        }
      } finally {
        res.end();
      }
    });
  },
});
