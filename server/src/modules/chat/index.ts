/**
 * Team-Chat zwischen Tellr-Benutzern: Direktnachrichten und Gruppen,
 * Echtzeit über SSE (Nachrichten, Tippen, Lesestatus, Online-Status),
 * Web Push an alle abonnierten Geräte, Dateien, Reaktionen, Antworten.
 *
 * Zusätzlich lassen sich Mattermost und Nextcloud Talk anbinden (bridges/):
 * deren Unterhaltungen laufen über dieselben Routen und erscheinen in derselben
 * Oberfläche – IDs mit dem Präfix "x~" werden an die jeweilige Brücke weitergereicht.
 *
 * Abschalten: TELLR_DISABLED_MODULES=chat · nur die Anbindungen: CHAT_BRIDGES=false
 */
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import {
  CHAT_POLL_MAX_OPTIONS,
  CHAT_STATUS_MAX_TEXT,
  CHAT_VOICE_WAVEFORM,
  DEFAULT_CHAT_SETTINGS,
  mentionHandle,
  mentionsHandle,
  type ChatConversation,
  type ChatInvite,
  type ChatInviteAccepted,
  type ChatInviteCreated,
  type ChatInvitePublic,
  type ChatMessage,
  type ChatMyStatus,
  type ChatRing,
  type ChatSettings,
  type ChatUser,
  type ChatUserStatus,
  type LoginResult,
  type ServerEvent,
} from '@tellr/shared';
import { config } from '../../config.js';
import { getDb } from '../../core/db.js';
import { passwordLoginAllowed } from '../../core/sso.js';
import { policies } from '../../core/policies.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { userTableSection } from '../../core/config-transfer.js';
import { uploads } from '../../core/uploads.js';
import { sessions, users } from '../../core/users.js';
import { tenantOf } from '../../core/tenants.js';
import { isAdminReq } from '../../routes/admin.js';
import { parse, sendFile } from '../../routes/util.js';
import { pushStore } from '../notifications/push.js';
import { bridgeMigrations, extPrefs, isConnectionSecrets, isExternalId, parseExtId, previewText as extPreview } from './bridges/common.js';
import { gifFile } from './bridges/gif.js';
import { BridgeManager, requireBridgeUser, syncUserBridges } from './bridges/manager.js';
import { callHooks } from './calls.js';
import { MAX_FLAG_EXCERPT, chatMarks, markMigrations } from './marks.js';
import { MAX_OPTION_LABEL, MAX_QUESTION, pollMigrations } from './polls.js';
import { chatStatus, startAutoStatus, statusMigrations, stopAutoStatus } from './status.js';
import { MAX_ATTACHMENTS, MAX_BODY, PAGE_SIZE, chatInvites, chatStore, migrations, type ChatSearchScope } from './store.js';
import { chatKnowledgeSource } from './knowledge.js';
import { mailNotifyConnection, mailNotifyMigrations, startMailNotify, stopMailNotify } from './mail-notify.js';

/**
 * Rate-Limits angemeldeter Routen je Benutzer statt je Netz: Hinter NAT teilen sich sonst viele Benutzer ein Limit,
 * und wer viele Adressen hat, umgeht es. Das Limit greift als Routen-Hook nach der Anmeldung (req.user gesetzt);
 * ohne Benutzer (sollte nicht vorkommen) je Client-Netz.
 */
const byUser = (req: FastifyRequest) => (req.user?.id ? `u:${req.user.id}` : byNet(req));
const userLimit = (max: number) => ({ rateLimit: { max, timeWindow: '1 minute', keyGenerator: byUser } });

let ctxRef: ModuleContext | null = null;
let manager: BridgeManager | null = null;

const bridgesEnabled = () => process.env.CHAT_BRIDGES !== 'false';

/**
 * Brücken-Manager für Anfragen eines Benutzers. Gäste (auch zum Gast herabgestufte Konten) und gesperrte Konten
 * erhalten 403 – vor allem anderen, damit keine externe ID und keine connectionId mehr an eine Brücke gelangt.
 */
function bridges(userId: string): BridgeManager {
  requireBridgeUser(userId);
  if (!manager) throw new AppError(503, 'chat_bridges_disabled', 'Die Anbindung von Mattermost/Nextcloud Talk/Teams ist nicht aktiv');
  return manager;
}

/** Externe Unterhaltung: Brücke + entfernte ID */
function extConv(userId: string, id: string) {
  const bridge = bridges(userId).forId(userId, id);
  return { bridge, remote: parseExtId(id, 1).parts[0]! };
}

/**
 * Vor dem Speichern lokaler Einstellungen/Markierungen zu einer externen Unterhaltung: Gibt es sie beim Dienst?
 * Sonst ließen sich mit erfundenen IDs beliebig viele Zeilen anlegen. Vorhandene Einträge gehen immer; ist der Dienst
 * nur gestört, wird wie bisher lokal gespeichert (mit Obergrenze je Benutzer).
 */
async function ensureRemoteConversation(
  bridge: { getConversation(id: string): Promise<unknown> },
  remote: string,
  userId: string,
  conversationId: string,
  opts: { allowForbidden?: boolean } = {},
) {
  try {
    await bridge.getConversation(remote);
  } catch (err) {
    const status = (err as { status?: unknown }).status;
    // Vorhandene Einträge ändern/aufräumen geht immer (auch wenn der Dienst gerade stört oder die Unterhaltung weg ist)
    const known =
      getDb().prepare('SELECT 1 FROM chat_ext_prefs WHERE user_id = ? AND conversation_id = ?').get(userId, conversationId) ||
      getDb().prepare('SELECT 1 FROM chat_conv_marks WHERE user_id = ? AND conversation_id = ?').get(userId, conversationId);
    if (known) return;
    // Erfundene IDs liefern 404; 403 nur, wo der Dienst echte Unterhaltungen ablehnen kann (Teams fremder Organisationen)
    if (status === 404 || (status === 403 && !opts.allowForbidden)) throw err;
    // Abgelehnt oder Dienst gestört: lokal merken wie bisher, aber mit Obergrenze je Benutzer
    const n =
      (getDb().prepare('SELECT COUNT(*) AS n FROM chat_ext_prefs WHERE user_id = ?').get(userId) as { n: number }).n +
      (getDb().prepare("SELECT COUNT(*) AS n FROM chat_conv_marks WHERE user_id = ? AND conversation_id LIKE 'x~%'").get(userId) as { n: number }).n;
    if (n < 5000) return;
    throw err;
  }
}

/** Externe Nachricht: Brücke + entfernte Unterhaltung/Nachricht */
function extMsg(userId: string, id: string) {
  const bridge = bridges(userId).forId(userId, id);
  const [conv, msg] = parseExtId(id, 2).parts as [string, string];
  return { bridge, conv, msg, conversationId: bridge.convId(conv) };
}
let cleanupTimer: NodeJS.Timeout | null = null;
const offlineTimers = new Map<string, NodeJS.Timeout>();

/* ───────────────────────────── Hilfsfunktionen ───────────────────────────── */

function chatSettings(userId: string): ChatSettings {
  const stored = users.getSettings(userId).modules?.chat as Partial<ChatSettings> | undefined;
  return { ...DEFAULT_CHAT_SETTINGS, ...(stored ?? {}) };
}

function publishTo(userIds: Iterable<string>, event: ServerEvent) {
  // Nachrichten des Tellr-Chats je Empfänger aufbereiten: Anruf-Karten (Gastkonten sehen nicht alle Teilnehmenden),
  // eigene Stimmen in Umfragen, ungelesene Thread-Antworten
  if ((event.type === 'chat.message' || event.type === 'chat.message.updated') && !isExternalId(event.conversationId)) {
    for (const id of userIds) ctxRef!.bus.publish(id, { ...event, message: chatStore.messageFor(event.message, id) });
    return;
  }
  for (const id of userIds) ctxRef!.bus.publish(id, event);
}

function publishToMembers(conversationId: string, event: ServerEvent, except?: string) {
  publishTo(
    chatStore.memberIds(conversationId).filter((id) => id !== except),
    event,
  );
}

function publishMessage(message: ChatMessage) {
  publishToMembers(message.conversationId, { type: 'chat.message', conversationId: message.conversationId, message });
}

/** Geänderte Nachricht an alle Mitglieder; bei Thread-Antworten auch die Ausgangsnachricht (Zähler, zuletzt …) */
function publishUpdated(message: ChatMessage) {
  publishToMembers(message.conversationId, { type: 'chat.message.updated', conversationId: message.conversationId, message });
  if (message.threadRootId) publishThreadRoot(message.threadRootId);
}

function publishThreadRoot(rootId: string) {
  try {
    const root = chatStore.message(rootId);
    publishToMembers(root.conversationId, { type: 'chat.message.updated', conversationId: root.conversationId, message: root });
  } catch {
    /* Ausgangsnachricht nicht mehr vorhanden */
  }
}

/** Status an die Person selbst und alle verbundenen Benutzer, die sie sehen dürfen */
function publishStatus(userId: string, status: ChatUserStatus | null) {
  publishTo([userId, ...presenceRecipients(userId)], { type: 'chat.status', userId, status });
}

function previewText(m: ChatMessage): string {
  const text = m.body
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text;
  if (m.attachments.length === 1 && m.attachments[0]!.voice) return '🎤 Sprachnachricht';
  if (m.attachments.length === 1) return `📎 ${m.attachments[0]!.filename}`;
  if (m.attachments.length > 1) return `📎 ${m.attachments.length} Dateien`;
  return '';
}

/** Web Push an alle Geräte der Mitglieder (sofern das Benachrichtigungsmodul aktiv ist); der Service Worker
 *  unterdrückt die Anzeige, wenn auf dem Gerät ein Tellr-Fenster sichtbar ist */
async function pushNewMessage(message: ChatMessage) {
  const ctx = ctxRef!;
  if (message.kind !== 'text' || !message.senderId) return;
  if (!ctx.registry.modules.some((m) => m.id === 'notifications')) return;
  const conv = chatStore.conversationRow(message.conversationId);
  const sender = users.get(message.senderId);
  // Gäste wählen ihren Namen selbst → im Push-Text (ohne Abzeichen) als „Gast: …“ kennzeichnen
  const senderName = sender ? (sender.isGuest ? `Gast: ${sender.name}` : sender.name) : undefined;
  // Reine Thread-Antworten: nur wer dem Thread folgt oder erwähnt wird
  const threadOnly = !!message.threadRootId && !message.threadBroadcast;
  const followers = threadOnly ? new Set(chatStore.threadFollowerIds(message.threadRootId!)) : null;
  for (const userId of chatStore.memberIds(message.conversationId)) {
    if (userId === message.senderId) continue;
    const member = chatStore.member(message.conversationId, userId);
    if (!member || !chatSettings(userId).notify) continue;
    const mentioned = mentionsHandle(message.body, mentionHandle(users.get(userId)?.email));
    if (followers && !followers.has(userId) && !mentioned) continue;
    // Stummgeschaltet: nur bei Erwähnung (@name, @all …)
    if (member.muted && !mentioned) continue;
    if (!pushStore.hasSubscriptions(userId)) continue;
    try {
      await pushStore.send(userId, {
        title: `${conv.kind === 'group' ? `${senderName ?? 'Jemand'} in ${conv.name ?? 'Gruppe'}` : (senderName ?? 'Neue Chatnachricht')}${threadOnly ? ' (Thread)' : ''}`,
        body: previewText(message),
        url: `/chat/${encodeURIComponent(message.conversationId)}${threadOnly ? `?t=${encodeURIComponent(message.threadRootId!)}` : ''}`,
        tag: `chat-${message.conversationId}`,
      });
    } catch (err) {
      ctx.log.debug({ err }, 'Chat-Push fehlgeschlagen');
    }
  }
}

/** Web Push für eine Nachricht aus Mattermost/Talk (nur der eigene Benutzer der Verbindung) */
async function pushExternal(userId: string, message: ChatMessage, info: { kind: 'direct' | 'group'; title: string; sender: string }) {
  const ctx = ctxRef!;
  if (!ctx.registry.modules.some((m) => m.id === 'notifications')) return;
  if (!chatSettings(userId).notify) return;
  // Stummgeschaltet: nur bei Erwähnung
  if (extPrefs.get(userId, message.conversationId).muted && !message.mention) return;
  // Wie in Mattermost/Talk selbst: in Gruppen und Kanälen nur bei Erwähnung
  if (info.kind === 'group' && !message.mention) return;
  if (!pushStore.hasSubscriptions(userId)) return;
  try {
    await pushStore.send(userId, {
      title: info.kind === 'group' ? `${info.sender} in ${info.title}` : info.sender,
      body: extPreview(message),
      url: `/chat/${encodeURIComponent(message.conversationId)}`,
      tag: `chat-${message.conversationId}`,
    });
  } catch (err) {
    ctx.log.debug({ err }, 'Chat-Push (extern) fehlgeschlagen');
  }
}

/** Web Push bei einem eingehenden oder verpassten Anruf (Mattermost, Talk, Teams) */
async function pushRing(userId: string, conversationId: string, info: ChatRing) {
  const ctx = ctxRef!;
  if (!ctx.registry.modules.some((m) => m.id === 'notifications')) return;
  if (!chatSettings(userId).notify || extPrefs.get(userId, conversationId).muted) return;
  if (!pushStore.hasSubscriptions(userId)) return;
  try {
    await pushStore.send(userId, {
      ...(info.missed
        ? { title: `Verpasster Anruf von ${info.caller}`, body: info.direct ? 'Zum Zurückrufen öffnen' : `In ${info.title}` }
        : {
            title: info.direct ? `📞 ${info.caller} ruft an` : `📞 ${info.caller} startet einen Anruf in ${info.title}`,
            body: 'Zum Beitreten öffnen',
          }),
      url: `/chat/${encodeURIComponent(conversationId)}`,
      // Gleicher Tag: "Verpasst" ersetzt auf dem Gerät die Klingel-Benachrichtigung
      tag: `chat-call-${conversationId}`,
    });
  } catch (err) {
    ctx.log.debug({ err }, 'Chat-Push (Anruf) fehlgeschlagen');
  }
}

/** Verbundene Benutzer, die userId sehen dürfen (Gäste erfahren nur etwas über ihre Kontakte; nur der eigene Mandant) */
function presenceRecipients(userId: string): string[] {
  const guest = (id: string) => !!users.row(id)?.is_guest;
  const tenant = tenantOf(userId);
  // Interne sehen sich immer gegenseitig (schneller Weg); sonst wie im Verzeichnis prüfen
  const internal = !guest(userId);
  return ctxRef!.bus
    .onlineUserIds()
    .filter((id) => id !== userId && tenantOf(id) === tenant && ((internal && !guest(id)) || chatStore.visibleUserIds(id).has(userId)));
}

/** Online-Status an alle verbundenen Benutzer melden, die die Person sehen dürfen (Abmelden leicht verzögert, damit Reloads nicht flackern) */
function onConnection(userId: string, online: boolean) {
  const ctx = ctxRef!;
  mailNotifyConnection(userId, online);
  manager?.presence(userId, online);
  const pending = offlineTimers.get(userId);
  if (online) {
    if (pending) {
      clearTimeout(pending);
      offlineTimers.delete(userId);
      return; // war nie "offline" gemeldet
    }
    publishTo(presenceRecipients(userId), { type: 'chat.presence', userId, online: true });
    return;
  }
  const t = setTimeout(() => {
    offlineTimers.delete(userId);
    if (ctx.bus.hasListeners(userId)) return;
    publishTo(presenceRecipients(userId), { type: 'chat.presence', userId, online: false });
  }, 8_000);
  t.unref();
  offlineTimers.set(userId, t);
}

/* ───────────────────────────── Schemas ───────────────────────────── */

const emojiSchema = z
  .string()
  .min(1)
  .max(16)
  .refine((s) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/\s/.test(s), 'Kein gültiges Emoji');

const createSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('direct'), userId: z.string().min(1), connectionId: z.string().max(64).nullish() }),
  z.object({
    kind: z.literal('group'),
    name: z.string().trim().min(1).max(80),
    description: z.string().max(500).nullish(),
    memberIds: z.array(z.string()).max(500).default([]),
    connectionId: z.string().max(64).nullish(),
  }),
]);

const connectionSchema = z.object({
  type: z.enum(['mattermost', 'talk', 'teams']),
  label: z.string().trim().max(80).optional(),
  baseUrl: z.string().trim().max(500).optional(),
  username: z.string().trim().max(200).optional(),
  password: z.string().max(500).optional(),
  token: z.string().trim().max(500).optional(),
  fromAccountId: z.string().max(100).optional(),
});

/** Mattermost-Reaktionen können auch eigene Emojis (:name:) sein */
const extEmojiSchema = z.string().min(1).max(64).refine((s) => !/\s/.test(s), 'Kein gültiges Emoji');

const sendSchema = z.object({
  body: z.string().max(MAX_BODY).default(''),
  replyToId: z.string().nullish(),
  uploadIds: z.array(z.string()).max(MAX_ATTACHMENTS).optional(),
  /** Antwort im Thread dieser Nachricht (nur Tellr-Chat) */
  threadRootId: z.string().max(100).nullish(),
  /** Thread-Antwort zusätzlich im Verlauf der Unterhaltung zeigen */
  threadBroadcast: z.boolean().optional(),
  /** Sprachnachricht: genau eine Audio-Datei */
  voice: z
    .object({ durationMs: z.number().nonnegative().max(3_600_000), waveform: z.array(z.number().min(0).max(100)).max(CHAT_VOICE_WAVEFORM).optional() })
    .nullish(),
});

const pollSchema = z.object({
  kind: z.enum(['poll', 'schedule']).default('poll'),
  question: z.string().max(MAX_QUESTION * 2),
  options: z
    .array(z.object({ label: z.string().max(MAX_OPTION_LABEL * 2).optional(), start: z.string().max(40).optional() }))
    .min(2)
    .max(CHAT_POLL_MAX_OPTIONS * 2),
  multiple: z.boolean().default(false),
  anonymous: z.boolean().default(false),
  endsAt: z.string().max(40).nullish(),
  durationMin: z.number().int().min(5).max(24 * 60).nullish(),
});

const statusSchema = z.object({
  emoji: z
    .string()
    .max(16)
    .refine((s) => !s || (/\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) && !/\s/.test(s)), 'Kein gültiges Emoji')
    .nullish(),
  text: z.string().max(CHAT_STATUS_MAX_TEXT * 2).default(''),
  expiresAt: z.string().max(40).nullish(),
});

type IdParams = { Params: { id: string } };

function notExternal(id: string) {
  if (isExternalId(id)) throw new BadRequestError('In verbundenen Diensten bitte direkt im Dienst (Mattermost, Nextcloud Talk, Teams) ändern');
}

/* ───────────────────────────── Modul ───────────────────────────── */

export default defineModule({
  id: 'chat',
  name: 'Team-Chat',
  description: 'Direktnachrichten und Gruppen zwischen Tellr-Benutzern mit Echtzeit, Dateien und Reaktionen',
  features: bridgesEnabled() ? ['chat', 'chatBridges'] : ['chat'],
  migrations: [...migrations, ...bridgeMigrations, ...markMigrations, ...pollMigrations, ...statusMigrations, ...mailNotifyMigrations],
  configSections: [
    userTableSection({
      id: 'chat.connections',
      label: 'Chat: verbundene Dienste (Mattermost, Talk, Teams)',
      order: 140,
      table: 'chat_connections',
      conflict: ['id'],
      columns: ['id', 'type', 'label', 'base_url', 'username', 'display_name', 'remote_user_id', 'config_json'],
      secretColumns: ['secrets_enc'],
      naturalKey: ['type', 'base_url', 'username'],
      maxRows: 50,
      checkSecrets(s) {
        try {
          if (s.secrets_enc === null || isConnectionSecrets(JSON.parse(String(s.secrets_enc)))) return;
        } catch {
          /* kein JSON */
        }
        return 'Chat-Verbindung mit unlesbaren Zugangsdaten übersprungen';
      },
      prepare(row, ctx) {
        if (!['mattermost', 'talk', 'teams'].includes(String(row.type))) return 'Unbekannter Chat-Dienst übersprungen';
        let cfg = String(row.config_json ?? '{}');
        try {
          const parsed = JSON.parse(cfg) as unknown;
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('kein Objekt');
          if (row.type !== 'teams') new URL(String(row.base_url));
        } catch {
          return 'Ungültige Chat-Verbindung übersprungen';
        }
        // Verweise auf neu nummerierte Konten (Teams-Brücke) nachziehen
        for (const [from, to] of ctx.idMap) cfg = cfg.split(from).join(to);
        // Teams-Brücke nur über ein eigenes Microsoft-Konto des Importierenden (wie bei POST /api/chat/connections)
        if (row.type === 'teams') {
          const parsed = JSON.parse(cfg) as { accountId?: unknown } | null;
          const acc = ctx.app.accounts.findById(String(parsed?.accountId ?? ''));
          if (!acc || acc.userId !== ctx.userId || acc.type !== 'microsoft') return 'Teams-Verbindung übersprungen: Microsoft-Konto hier nicht vorhanden';
        }
        row.config_json = cfg;
      },
      afterImport: (userId) => syncUserBridges(userId),
    }),
  ],

  init(ctx) {
    ctxRef = ctx;
    // Tellr-eigene Chats als Wissensquelle im KI-Chat
    ctx.hooks.knowledgeSources.push(chatKnowledgeSource);
    ctx.bus.internal.on('user.connection', onConnection);
    // Automationen: Nachricht im Namen des Regel-Besitzers in eine seiner Tellr-Unterhaltungen
    ctx.hooks.automationActions.push({
      kind: 'chat',
      available: () => true,
      async run(userId, action, { render }) {
        if (action.kind !== 'chat') throw new BadRequestError('Falsche Aktion');
        if (isExternalId(action.conversationId)) throw new BadRequestError('Automationen schreiben nur in Tellr-Unterhaltungen');
        const body = render(action.text).slice(0, MAX_BODY);
        const message = chatStore.send(action.conversationId, userId, { body });
        publishMessage(message);
        void pushNewMessage(message).catch((err) => ctx.log.debug({ err }, 'Chat-Push fehlgeschlagen'));
        const conv = chatStore.get(action.conversationId, userId);
        return `Nachricht an ${conv.name || 'Unterhaltung'} gesendet`;
      },
    });
    if (bridgesEnabled()) {
      manager = new BridgeManager(
        ctx,
        (userId, message, info) => void pushExternal(userId, message, info),
        (userId, conversationId, info) => void pushRing(userId, conversationId, info),
      );
      // Etwas verzögert, damit der Start nicht auf entfernte Server wartet
      setTimeout(() => manager?.startAll(), 3_000).unref();
    }
    // Automatischer Status (Kalender, Telefonanlage) – Änderungen sofort an alle, die die Person sehen
    startAutoStatus(ctx, chatSettings, publishStatus);
    // E-Mail bei ungelesenen Nachrichten, solange jemand offline ist (Richtlinie chatMailEnabled)
    startMailNotify(ctx, chatSettings);
    const cleanup = () => {
      try {
        const n = chatStore.cleanupOrphans();
        if (n) ctx.log.info(`Chat: ${n} verwaiste Unterhaltung(en) entfernt`);
        chatInvites.cleanup();
        chatStatus.cleanup();
      } catch (err) {
        ctx.log.warn({ err }, 'Chat-Aufräumen fehlgeschlagen');
      }
    };
    setTimeout(cleanup, 10_000).unref();
    cleanupTimer = setInterval(cleanup, 6 * 3600_000);
    cleanupTimer.unref();
  },

  shutdown() {
    manager?.stopAll();
    stopAutoStatus();
    stopMailNotify();
    if (cleanupTimer) clearInterval(cleanupTimer);
    for (const t of offlineTimers.values()) clearTimeout(t);
    offlineTimers.clear();
  },

  routes(app, ctx) {
    /* ─────────── Benutzer ─────────── */

    /** Sichtbare Benutzer mit Online-Status (Verzeichnis für neue Chats und Namen) – Gäste sehen nur gemeinsame Kontakte */
    app.get('/users', async (req) => chatStore.directory(new Set(ctx.bus.onlineUserIds()), req.user.id));

    /* ─────────── Statusnachricht ─────────── */

    app.get('/status', async (req): Promise<ChatMyStatus> => ({ manual: chatStatus.manual(req.user.id), effective: chatStatus.effective(req.user.id) }));

    app.put('/status', { config: userLimit(30) }, async (req): Promise<ChatMyStatus> => {
      const body = parse(statusSchema, req.body);
      const manual = chatStatus.set(req.user.id, body);
      const effective = chatStatus.effective(req.user.id);
      publishStatus(req.user.id, effective);
      return { manual, effective };
    });

    app.delete('/status', async (req): Promise<ChatMyStatus> => {
      chatStatus.clear(req.user.id);
      const effective = chatStatus.effective(req.user.id);
      publishStatus(req.user.id, effective);
      return { manual: null, effective };
    });

    /* ─────────── Unterhaltungen ─────────── */

    app.get('/conversations', async (req): Promise<ChatConversation[]> => {
      const own = chatStore.list(req.user.id);
      // Gäste: nur eigene interne Unterhaltungen (verbundene Dienste gibt es für sie nicht)
      if (!manager || req.user.isGuest) return own;
      return [...own, ...(await manager.conversations(req.user.id))];
    });

    /** Gruppen, aus denen man entfernt wurde („Zugriff entzogen“) */
    app.get('/conversations/revoked', async (req) => chatStore.revoked(req.user.id));
    app.delete<IdParams>('/conversations/revoked/:id', async (req) => {
      chatStore.dismissRevoked(req.user.id, req.params.id);
      return { ok: true };
    });

    app.post('/conversations', { config: userLimit(30) }, async (req) => {
      const body = parse(createSchema, req.body);
      if (body.connectionId) {
        const bridge = bridges(req.user.id).get(req.user.id, body.connectionId);
        const conv =
          body.kind === 'direct'
            ? await bridge.openDirect(bridge.remoteUid(body.userId))
            : await bridge.createGroup(body.name, body.memberIds.map((id) => bridge.remoteUid(id)));
        publishTo([req.user.id], { type: 'chat.conversation', conversationId: conv.id });
        return bridges(req.user.id).withPrefs(req.user.id, conv);
      }
      if (body.kind === 'direct') {
        const { id, created } = chatStore.openDirect(req.user.id, body.userId);
        if (created) publishTo([req.user.id], { type: 'chat.conversation', conversationId: id });
        return chatStore.get(id, req.user.id);
      }
      const id = chatStore.createGroup(req.user.id, body);
      publishToMembers(id, { type: 'chat.conversation', conversationId: id });
      return chatStore.get(id, req.user.id);
    });

    app.get<IdParams>('/conversations/:id', async (req) => {
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        return bridges(req.user.id).withPrefs(req.user.id, await bridge.getConversation(remote));
      }
      return chatStore.get(req.params.id, req.user.id);
    });

    /** Mitglieder mit Namen (Detailansicht; bei verbundenen Diensten vom Dienst abgefragt) */
    app.get<IdParams>('/conversations/:id/participants', async (req): Promise<ChatUser[]> => {
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        return bridge.members(remote);
      }
      chatStore.requireMember(req.params.id, req.user.id);
      const ids = new Set(chatStore.memberIds(req.params.id));
      // Mitglieder aus anderen Mandanten (nach dem Verschieben) ohne Online-Status/Statusnachricht, als „foreign“
      return chatStore.directory(new Set(ctx.bus.onlineUserIds()), undefined, { viewerTenant: req.user.tenantId }).filter((u) => ids.has(u.id));
    });

    app.patch<IdParams>('/conversations/:id', async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ name: z.string().max(80).optional(), description: z.string().max(500).nullish() }), req.body);
      const sys = chatStore.update(req.params.id, req.user.id, body);
      if (sys) publishMessage(sys);
      publishToMembers(req.params.id, { type: 'chat.conversation', conversationId: req.params.id });
      return chatStore.get(req.params.id, req.user.id);
    });

    /** Persönliche Einstellungen: stummschalten, anheften, als ungelesen/wichtig markieren (letztere nur in Tellr) */
    app.put<IdParams>('/conversations/:id/prefs', async (req) => {
      const { markedUnread, important, ...body } = parse(
        z.object({ muted: z.boolean().optional(), pinned: z.boolean().optional(), markedUnread: z.boolean().optional(), important: z.boolean().optional() }),
        req.body,
      );
      const marks = { markedUnread, important };
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        // Erst beim Dienst prüfen, dass es die Unterhaltung gibt und man sie sehen darf – sonst ließen sich
        // mit erfundenen IDs beliebig viele Zeilen in chat_conv_marks/ext_prefs anlegen
        // 403 zulassen (z. B. Teams-Chats fremder Organisationen) – begrenzt je Benutzer, erfundene IDs liefern 404
        await ensureRemoteConversation(bridge, remote, req.user.id, req.params.id, { allowForbidden: true });
        chatMarks.set(req.user.id, req.params.id, marks);
        // Mattermost: angeheftet = Favorit beim Dienst; stummschalten bleibt in Tellr
        if (body.pinned !== undefined && bridge.setFavorite) {
          await bridge.setFavorite(remote, body.pinned);
          extPrefs.set(req.user.id, req.params.id, { muted: body.muted });
          publishTo([req.user.id], { type: 'chat.categories', connectionId: bridge.conn.id });
        } else extPrefs.set(req.user.id, req.params.id, body);
        publishTo([req.user.id], { type: 'chat.conversation', conversationId: req.params.id });
        return bridges(req.user.id).withPrefs(req.user.id, await bridge.getConversation(remote));
      }
      chatStore.setPrefs(req.params.id, req.user.id, body);
      chatMarks.set(req.user.id, req.params.id, marks);
      publishTo([req.user.id], { type: 'chat.conversation', conversationId: req.params.id });
      return chatStore.get(req.params.id, req.user.id);
    });

    app.post<IdParams>('/conversations/:id/members', async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ userIds: z.array(z.string()).min(1).max(500) }), req.body);
      const { added, message } = chatStore.addMembers(req.params.id, req.user.id, body.userIds);
      if (message) publishMessage(message);
      if (added.length) publishToMembers(req.params.id, { type: 'chat.conversation', conversationId: req.params.id });
      return chatStore.get(req.params.id, req.user.id);
    });

    app.patch<{ Params: { id: string; userId: string } }>('/conversations/:id/members/:userId', async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ role: z.enum(['owner', 'member']) }), req.body);
      chatStore.setRole(req.params.id, req.user.id, req.params.userId, body.role);
      publishToMembers(req.params.id, { type: 'chat.conversation', conversationId: req.params.id });
      return chatStore.get(req.params.id, req.user.id);
    });

    /** Mitglied entfernen; eigene ID = Gruppe verlassen */
    app.delete<{ Params: { id: string; userId: string } }>('/conversations/:id/members/:userId', async (req) => {
      const { id, userId } = req.params;
      notExternal(id);
      const before = chatStore.memberIds(id);
      const { deleted, message } = chatStore.removeMember(id, req.user.id, userId);
      publishTo([userId], { type: 'chat.conversation', conversationId: id, removed: true, revoked: userId !== req.user.id });
      // Laufender Anruf: Entfernte sofort hinauswerfen (ihr LiveKit-Token gilt sonst weiter)
      callHooks.membersChanged?.(id, userId);
      if (deleted) {
        publishTo(before, { type: 'chat.conversation', conversationId: id, removed: true });
      } else {
        if (message) publishMessage(message);
        publishToMembers(id, { type: 'chat.conversation', conversationId: id });
      }
      return { ok: true };
    });

    /* ─────────── Nachrichten ─────────── */

    app.get<IdParams & { Querystring: { before?: string; beforeId?: string; limit?: string } }>('/conversations/:id/messages', async (req) => {
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        let beforeId: string | undefined;
        if (req.query.beforeId) {
          const m = extMsg(req.user.id, req.query.beforeId);
          if (m.conv !== remote) throw new BadRequestError('Nachricht gehört zu einer anderen Unterhaltung');
          beforeId = m.msg;
        }
        const limit = Math.min(Math.max(Number(req.query.limit) || PAGE_SIZE, 1), 200);
        const page = await bridge.messages(remote, { beforeId, limit });
        return { ...page, items: chatMarks.applyToMessages(req.user.id, req.params.id, page.items) };
      }
      chatStore.requireMember(req.params.id, req.user.id);
      const before = req.query.before ? Number(req.query.before) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      const page = chatStore.messages(req.params.id, {
        before: Number.isFinite(before) ? before : undefined,
        limit: Number.isFinite(limit) ? limit : undefined,
      });
      return { ...page, items: chatMarks.applyToMessages(req.user.id, req.params.id, chatStore.messagesFor(page.items, req.user.id)) };
    });

    app.post<IdParams>('/conversations/:id/messages', { config: userLimit(120) }, async (req) => {
      const body = parse(sendSchema, req.body);
      if (isExternalId(req.params.id)) {
        if (body.threadRootId) throw new BadRequestError('Threads gibt es nur im Tellr-Chat');
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        const text = body.body.replace(/(?<!\s)\s+$/, '');
        const uploadIds = [...new Set(body.uploadIds ?? [])];
        if (!text.trim() && !uploadIds.length) throw new BadRequestError('Leere Nachricht');
        let replyTo: string | null = null;
        if (body.replyToId) {
          const m = extMsg(req.user.id, body.replyToId);
          if (m.conv !== remote) throw new BadRequestError('Bezugsnachricht nicht gefunden');
          replyTo = m.msg;
        }
        const files = uploadIds.map((id) => uploads.get(req.user.id, id));
        const message = await bridge.send(remote, { body: text, replyTo, files });
        for (const id of uploadIds) uploads.delete(req.user.id, id);
        publishTo([req.user.id], { type: 'chat.message', conversationId: message.conversationId, message });
        return message;
      }
      const message = chatStore.send(req.params.id, req.user.id, body);
      publishMessage(message);
      if (message.threadRootId) publishThreadRoot(message.threadRootId);
      // Lesestand des Absenders an die anderen melden (Lesebestätigungen) – nur für Nachrichten im Verlauf
      if (!message.threadRootId || message.threadBroadcast) {
        publishToMembers(req.params.id, { type: 'chat.read', conversationId: req.params.id, userId: req.user.id, seq: message.seq });
      }
      void pushNewMessage(message).catch((err) => ctx.log.debug({ err }, 'Chat-Push fehlgeschlagen'));
      return chatStore.messageFor(message, req.user.id);
    });

    /* ─────────── Umfragen ─────────── */

    /** Umfrage bzw. Terminabstimmung in einer Unterhaltung anlegen (nur Tellr-Chat) */
    app.post<IdParams>('/conversations/:id/polls', { config: userLimit(30) }, async (req) => {
      notExternal(req.params.id);
      const body = parse(pollSchema, req.body);
      const message = chatStore.createPoll(req.params.id, req.user.id, body);
      publishMessage(message);
      publishToMembers(req.params.id, { type: 'chat.read', conversationId: req.params.id, userId: req.user.id, seq: message.seq });
      void pushNewMessage(message).catch((err) => ctx.log.debug({ err }, 'Chat-Push fehlgeschlagen'));
      return chatStore.messageFor(message, req.user.id);
    });

    /** Abstimmen bzw. Stimme ändern (leere Liste = zurückziehen) */
    app.put<IdParams>('/messages/:id/poll/vote', { config: userLimit(120) }, async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ optionIds: z.array(z.string().max(100)).max(CHAT_POLL_MAX_OPTIONS) }), req.body);
      const message = chatStore.votePoll(req.params.id, req.user.id, body.optionIds);
      publishUpdated(message);
      return chatStore.messageFor(message, req.user.id);
    });

    /** Umfrage beenden (nur wer sie erstellt hat) */
    app.post<IdParams>('/messages/:id/poll/close', async (req) => {
      notExternal(req.params.id);
      const message = chatStore.closePoll(req.params.id, req.user.id);
      publishUpdated(message);
      return chatStore.messageFor(message, req.user.id);
    });

    /* ─────────── Threads ─────────── */

    /** Thread einer Nachricht: Ausgangsnachricht und Antworten */
    app.get<IdParams>('/messages/:id/thread', async (req) => {
      notExternal(req.params.id);
      const page = chatStore.thread(req.params.id, req.user.id);
      return { ...page, root: chatMarks.applyToMessages(req.user.id, page.root.conversationId, [page.root])[0]!, items: chatMarks.applyToMessages(req.user.id, page.root.conversationId, page.items) };
    });

    /** Thread gelesen (bis seq bzw. ganz) */
    app.post<IdParams>('/messages/:id/thread/read', async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ seq: z.number().int().positive().optional() }), req.body ?? {});
      const rootId = chatStore.threadRootOf(req.params.id);
      if (!rootId) throw new NotFoundError('Nachricht');
      if (chatStore.markThreadRead(rootId, req.user.id, body.seq)) {
        const root = chatStore.message(rootId);
        // Eigene andere Tabs: Zähler an der Ausgangsnachricht und in der Liste aktualisieren
        publishTo([req.user.id], { type: 'chat.message.updated', conversationId: root.conversationId, message: root });
        publishTo([req.user.id], { type: 'chat.conversation', conversationId: root.conversationId });
      }
      return { ok: true };
    });

    /** Thread folgen / nicht mehr folgen */
    app.put<IdParams>('/messages/:id/thread/follow', async (req) => {
      notExternal(req.params.id);
      const body = parse(z.object({ follow: z.boolean() }), req.body);
      chatStore.setThreadFollow(req.params.id, req.user.id, body.follow);
      const root = chatStore.message(req.params.id);
      publishTo([req.user.id], { type: 'chat.message.updated', conversationId: root.conversationId, message: root });
      publishTo([req.user.id], { type: 'chat.conversation', conversationId: root.conversationId });
      return chatStore.messageFor(root, req.user.id);
    });

    /** Gelesen bis seq bzw. ganz; threads = auch alle gefolgten Threads (Rechtsklick „Als gelesen markieren“) */
    app.post<IdParams>('/conversations/:id/read', async (req) => {
      const body = parse(z.object({ seq: z.number().int().positive().optional(), threads: z.boolean().optional() }), req.body ?? {});
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        if (chatMarks.clearUnread(req.user.id, req.params.id)) publishTo([req.user.id], { type: 'chat.conversation', conversationId: req.params.id });
        try {
          await bridge.markRead(remote);
        } catch (err) {
          // Dienst lehnt ab (z. B. Teams-Chat einer fremden Organisation) → Lesestand nur in Tellr merken
          req.log.info({ err, conversation: req.params.id }, 'Gelesen-Markieren beim Dienst fehlgeschlagen – nur in Tellr gemerkt');
          // Nur für Unterhaltungen, die es beim Dienst gibt (keine Zeilen für erfundene IDs)
          await ensureRemoteConversation(bridge, remote, req.user.id, req.params.id, { allowForbidden: true });
          extPrefs.set(req.user.id, req.params.id, { readUntil: new Date().toISOString() });
        }
        // Andere Tabs des Benutzers aktualisieren
        if (body.seq) publishTo([req.user.id], { type: 'chat.read', conversationId: req.params.id, userId: req.user.id, seq: body.seq });
        return { ok: true, seq: body.seq ?? null };
      }
      const seq = chatStore.markRead(req.params.id, req.user.id, body.seq);
      const threads = !!body.threads && chatStore.markAllThreadsRead(req.params.id, req.user.id);
      if (chatMarks.clearUnread(req.user.id, req.params.id) || threads) publishTo([req.user.id], { type: 'chat.conversation', conversationId: req.params.id });
      if (seq !== null) publishToMembers(req.params.id, { type: 'chat.read', conversationId: req.params.id, userId: req.user.id, seq });
      return { ok: true, seq };
    });

    /** "… schreibt" an die anderen Mitglieder (Client drosselt auf ca. alle 3 s) */
    app.post<IdParams>('/conversations/:id/typing', { config: userLimit(60) }, async (req) => {
      if (isExternalId(req.params.id)) {
        const { bridge, remote } = extConv(req.user.id, req.params.id);
        await bridge.typing(remote).catch(() => undefined);
        return { ok: true };
      }
      chatStore.requireMember(req.params.id, req.user.id);
      publishToMembers(req.params.id, { type: 'chat.typing', conversationId: req.params.id, userId: req.user.id }, req.user.id);
      return { ok: true };
    });

    app.patch<IdParams>('/messages/:id', async (req) => {
      const body = parse(z.object({ body: z.string().max(MAX_BODY) }), req.body);
      if (isExternalId(req.params.id)) {
        const { bridge, conv, msg } = extMsg(req.user.id, req.params.id);
        if (!body.body.trim()) throw new BadRequestError('Leere Nachricht – zum Entfernen bitte löschen');
        const message = await bridge.edit(conv, msg, body.body.replace(/(?<!\s)\s+$/, ''));
        publishTo([req.user.id], { type: 'chat.message.updated', conversationId: message.conversationId, message });
        return message;
      }
      const message = chatStore.edit(req.params.id, req.user.id, body.body);
      publishToMembers(message.conversationId, { type: 'chat.message.updated', conversationId: message.conversationId, message });
      return chatStore.messageFor(message, req.user.id);
    });

    app.delete<IdParams>('/messages/:id', async (req) => {
      if (isExternalId(req.params.id)) {
        const { bridge, conv, msg } = extMsg(req.user.id, req.params.id);
        const message = await bridge.delete(conv, msg);
        publishTo([req.user.id], { type: 'chat.message.updated', conversationId: message.conversationId, message });
        return message;
      }
      const message = chatStore.delete(req.params.id, req.user.id);
      // Gelöschte Thread-Antwort: Zähler an der Ausgangsnachricht nachziehen
      publishUpdated(message);
      return chatStore.messageFor(message, req.user.id);
    });

    /** Reaktion umschalten (gleiches Emoji erneut = entfernen) */
    app.post<IdParams>('/messages/:id/reactions', async (req) => {
      if (isExternalId(req.params.id)) {
        const { emoji } = parse(z.object({ emoji: extEmojiSchema }), req.body);
        const { bridge, conv, msg } = extMsg(req.user.id, req.params.id);
        const message = await bridge.react(conv, msg, emoji);
        publishTo([req.user.id], { type: 'chat.message.updated', conversationId: message.conversationId, message });
        return message;
      }
      const body = parse(z.object({ emoji: emojiSchema }), req.body);
      const message = chatStore.toggleReaction(req.params.id, req.user.id, body.emoji);
      publishToMembers(message.conversationId, { type: 'chat.message.updated', conversationId: message.conversationId, message });
      return chatStore.messageFor(message, req.user.id);
    });

    /** Nachricht für mich als wichtig markieren (nur in Tellr; Eckdaten schickt der Client mit) */
    app.put<IdParams>('/messages/:id/flag', async (req) => {
      const body = parse(
        z.object({
          flagged: z.boolean(),
          seq: z.number().int().nonnegative().optional(),
          senderName: z.string().max(200).nullish(),
          excerpt: z.string().max(MAX_BODY).optional(),
          messageAt: z.string().max(40).optional(),
        }),
        req.body,
      );
      let conversationId: string;
      let seq = body.seq ?? 0;
      let messageAt = body.messageAt && !Number.isNaN(Date.parse(body.messageAt)) ? body.messageAt : new Date().toISOString();
      if (isExternalId(req.params.id)) {
        // Prüft, dass die Verbindung dem Benutzer gehört
        conversationId = extMsg(req.user.id, req.params.id).conversationId;
      } else {
        const m = chatStore.message(req.params.id);
        chatStore.requireMember(m.conversationId, req.user.id);
        conversationId = m.conversationId;
        seq = m.seq;
        messageAt = m.createdAt;
      }
      if (body.flagged) {
        chatMarks.flag(req.user.id, {
          messageId: req.params.id,
          conversationId,
          seq,
          senderName: body.senderName?.trim() || null,
          excerpt: (body.excerpt ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_FLAG_EXCERPT),
          messageAt,
        });
      } else chatMarks.unflag(req.user.id, req.params.id);
      publishTo([req.user.id], { type: 'chat.conversation', conversationId });
      return { ok: true, flagged: body.flagged };
    });

    /** Meine als wichtig markierten Nachrichten (neueste zuerst) – nur aus Unterhaltungen, auf die ich noch Zugriff habe */
    app.get('/flagged', async (req) => {
      return chatMarks.flagged(req.user.id).filter((f) => (isExternalId(f.conversationId) ? !req.user.isGuest : !!chatStore.member(f.conversationId, req.user.id)));
    });

    /**
     * Volltextsuche in allen eigenen Unterhaltungen; `in` grenzt auf eine Unterhaltung ein, `with` auf eine Person
     * (ihre Nachrichten in allen Unterhaltungen plus die Direktnachricht mit ihr). Tellr-Unterhaltungen und -Personen
     * gibt es nur im Tellr-Chat, externe (x~…) nur in ihrer Verbindung.
     */
    app.get<{ Querystring: { q?: string; in?: string; with?: string } }>('/search', async (req) => {
      const q = (req.query.q ?? '').trim().slice(0, 200);
      if (q.length < 2) return [];
      const scope: ChatSearchScope = {
        conversationId: req.query.in?.trim().slice(0, 300) || undefined,
        userId: req.query.with?.trim().slice(0, 300) || undefined,
      };
      const scoped = [scope.conversationId, scope.userId].filter((x): x is string => !!x);
      const inTellr = scoped.every((x) => !isExternalId(x));
      const inBridges = scoped.every(isExternalId);
      const limit = scoped.length ? 80 : 40;
      const own = inTellr ? chatStore.search(req.user.id, q, limit, scope) : [];
      if (!manager || req.user.isGuest || !inBridges) return own;
      const ext = await manager.search(req.user.id, q, scope);
      return [...own, ...ext].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 80);
    });

    /* ─────────── Gäste einladen ─────────── */

    /** Einladungslink für eine Person ohne Konto (Gruppen-Chat oder Direktnachricht mit mir) */
    app.post('/invites', { config: userLimit(30) }, async (req): Promise<ChatInviteCreated> => {
      const body = parse(
        z.object({
          conversationId: z.string().max(100).nullish(),
          direct: z.boolean().optional(),
          groupIds: z.array(z.string().max(100)).max(50).optional(),
          note: z.string().trim().max(200).nullish(),
          days: z.number().int().min(1).max(30).default(7),
        }),
        req.body ?? {},
      );
      if (req.user.isGuest) throw new AppError(403, 'forbidden', 'Gäste können keine weiteren Personen einladen');
      if (!isAdminReq(req) && !policies.get().usersCanInviteGuests) throw new AppError(403, 'forbidden', 'Gäste einladen ist in dieser Instanz abgeschaltet');
      let conversationId: string | null = null;
      if (body.conversationId) {
        notExternal(body.conversationId);
        chatStore.requireMember(body.conversationId, req.user.id);
        // Direktnachrichten lassen sich nicht erweitern → Einladung in eine eigene Direktnachricht
        if (chatStore.conversationRow(body.conversationId).kind === 'group') {
          chatStore.requireInviteTo(body.conversationId, req.user.id);
          conversationId = body.conversationId;
        }
      }
      // Sichtbarkeitsgruppen vergibt nur der Admin (per API-Token nur mit Scope "admin")
      const groupIds = isAdminReq(req) ? (body.groupIds ?? []) : [];
      const direct = body.direct ?? !conversationId;
      const { invite, token } = chatInvites.create({ createdBy: req.user.id, conversationId, direct, groupIds, note: body.note, days: body.days });
      audit.log('chat.guest_invited', { req, details: { inviteId: invite.id, conversationId, direct, groupIds: invite.groupIds, note: invite.note } });
      return { invite, url: `${config.linkUrl}/invite/${token}` };
    });

    /** Eigene Einladungen; Admins mit ?all=1 alle */
    app.get<{ Querystring: { all?: string } }>('/invites', async (req): Promise<ChatInvite[]> => {
      if (req.user.isGuest) return [];
      return chatInvites.list(isAdminReq(req) && req.query.all === '1' ? null : req.user.id);
    });

    app.delete<IdParams>('/invites/:id', async (req) => {
      chatInvites.revoke(req.params.id, req.user.id, isAdminReq(req));
      audit.log('chat.guest_invite_revoked', { req, details: { inviteId: req.params.id } });
      return { ok: true };
    });

    /** Öffentlich: Angaben zur Einladung für die Beitrittsseite */
    app.get<{ Params: { token: string } }>(
      '/join/:token',
      { config: { public: true, external: true, rateLimit: { max: 30, timeWindow: '1 minute' } } },
      async (req): Promise<ChatInvitePublic> => {
        const r = chatInvites.validate(req.params.token);
        return { appName: config.appName, ...chatInvites.publicInfo(r), canRegister: passwordLoginAllowed({ is_admin: 0, is_guest: 1 }) };
      },
    );

    /** Einladung einlösen: Mitglieder benachrichtigen */
    const afterAccept = (userId: string, res: ReturnType<typeof chatInvites.accept>) => {
      for (const m of res.messages) {
        publishMessage(m);
        publishToMembers(m.conversationId, { type: 'chat.conversation', conversationId: m.conversationId });
      }
      if (res.directCreated) publishTo([userId], { type: 'chat.conversation', conversationId: res.directCreated });
    };

    /** Öffentlich: als Gast mit neuem Konto beitreten (Name, E-Mail, Passwort) */
    app.post<{ Params: { token: string } }>(
      '/join/:token/register',
      { config: { public: true, external: true, rateLimit: { max: 5, timeWindow: '1 minute' } } },
      async (req, reply): Promise<LoginResult & ChatInviteAccepted> => {
        const body = parse(z.object({ name: z.string().trim().min(1).max(200), email: z.string().trim().email().max(200), password: z.string().min(8).max(500) }), req.body);
        const invite = chatInvites.validate(req.params.token);
        if (users.byEmail(body.email)) {
          throw new AppError(409, 'exists', 'Für diese E-Mail-Adresse gibt es schon ein Konto – bitte anmelden und die Einladung danach annehmen');
        }
        // Selbst gewählte, unbestätigte Adresse → nie automatisch mit einer SSO-Identität verknüpfen (auch nach Hochstufung)
        const user = await users.create({ ...body, isGuest: true, invitedBy: invite.created_by, emailSelfSet: true });
        let res: ReturnType<typeof chatInvites.accept>;
        try {
          res = chatInvites.accept(invite, user.id);
        } catch (err) {
          users.delete(user.id); // Link wurde parallel eingelöst → kein verwaistes Gastkonto
          throw err;
        }
        sessions.create(reply, req, user.id);
        audit.log('chat.guest_joined', { req, actorId: user.id, details: { inviteId: invite.id, invitedBy: invite.created_by, email: user.email } });
        afterAccept(user.id, res);
        return { user: users.get(user.id)!, conversationId: res.conversationId };
      },
    );

    /** Mit bestehendem Konto beitreten (angemeldet) */
    app.post<{ Params: { token: string } }>('/join/:token/accept', async (req): Promise<ChatInviteAccepted> => {
      const invite = chatInvites.validate(req.params.token);
      const res = chatInvites.accept(invite, req.user.id);
      audit.log('chat.guest_invite_accepted', { req, details: { inviteId: invite.id, invitedBy: invite.created_by } });
      afterAccept(req.user.id, res);
      return { conversationId: res.conversationId };
    });

    /* ─────────── Dateien ─────────── */

    app.get<IdParams & { Querystring: { inline?: string } }>('/files/:id', async (req, reply) => {
      const inline = req.query.inline === '1';
      if (isExternalId(req.params.id)) {
        const bridge = bridges(req.user.id).forId(req.user.id, req.params.id);
        const ref = parseExtId(req.params.id, 1).parts[0]!;
        // GIFs aus Giphy/Tenor (Markdown-Bilder in Mattermost/Talk) – gleich für alle Dienste
        return sendFile(reply, (await gifFile(ref)) ?? (await bridge.file(ref, inline)), inline);
      }
      const file = chatStore.file(req.params.id, req.user.id);
      return sendFile(reply, file, inline);
    });

    /* ─────────── Verbundene Dienste (Mattermost, Nextcloud Talk) ─────────── */

    /** Profilbild einer Person eines verbundenen Dienstes */
    app.get<IdParams>('/ext/avatar/:id', async (req, reply) => {
      if (!isExternalId(req.params.id)) throw new NotFoundError('Avatar');
      const bridge = bridges(req.user.id).forId(req.user.id, req.params.id);
      const file = await bridge.avatar(parseExtId(req.params.id, 1).parts[0]!);
      return sendFile(reply, file, true, { cacheSeconds: 3600 });
    });

    app.get('/connections', async (req) => (manager && !req.user.isGuest ? manager.list(req.user.id) : []));

    /** Abschnitte der Seitenleiste verbundener Dienste (Mattermost: Favoriten, Kanäle, Direktnachrichten, eigene) */
    app.get('/categories', async (req) => (manager && !req.user.isGuest ? manager.categories(req.user.id) : []));

    app.post('/connections', { config: userLimit(20) }, async (req) => {
      const body = parse(connectionSchema, req.body);
      const conn = await bridges(req.user.id).add(req.user.id, body);
      audit.log('chat.connection_added', { req, details: { type: conn.type, baseUrl: conn.baseUrl, username: conn.username } });
      publishTo([req.user.id], { type: 'chat.connection', connectionId: conn.id, status: conn.status });
      return conn;
    });

    app.patch<IdParams>('/connections/:id', { config: userLimit(20) }, async (req) => {
      const body = parse(z.object({ label: z.string().trim().min(1).max(80) }), req.body);
      return bridges(req.user.id).rename(req.user.id, req.params.id, body.label);
    });

    /** Verbindung neu aufbauen (z. B. nach einer Störung) */
    app.post<IdParams>('/connections/:id/restart', { config: userLimit(20) }, async (req) =>
      bridges(req.user.id).restart(req.user.id, req.params.id),
    );

    app.delete<IdParams>('/connections/:id', async (req) => {
      bridges(req.user.id).remove(req.user.id, req.params.id);
      audit.log('chat.connection_removed', { req, details: { id: req.params.id } });
      publishTo([req.user.id], { type: 'chat.connection', connectionId: req.params.id, status: 'ok' });
      return { ok: true };
    });

    /** Personen des Dienstes suchen (neue Unterhaltung) */
    app.get<IdParams & { Querystring: { q?: string } }>('/connections/:id/users', async (req): Promise<ChatUser[]> => {
      const q = (req.query.q ?? '').trim();
      if (q.length < 1) return [];
      return bridges(req.user.id).get(req.user.id, req.params.id).searchUsers(q.slice(0, 100));
    });
  },
});
