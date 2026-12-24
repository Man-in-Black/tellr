/**
 * Anrufe im Team-Chat: Audio, Video, Bildschirmfreigabe und Whiteboard über einen selbst
 * gehosteten LiveKit-Server (SFU). Tellr stellt nur Zugangs-Tokens aus, steuert den
 * Anruf-Ablauf (Klingeln, Verpasst, Anruf-Karte im Verlauf, Einladungen, Wartebereich für Gäste)
 * und reicht die Signalisierung auf Wunsch unter /api/meet/lk an LiveKit durch.
 * Das Whiteboard (Excalidraw) synchronisieren die Browser direkt über den Datenkanal des Anrufs.
 *
 * Anrufe gibt es in Unterhaltungen des Tellr-Chats (nicht Mattermost/Talk/Teams) und als Meetings
 * mit festem Link (z. B. im Kalendertermin). Gäste ohne Konto kommen über /join/<token>.
 * Einrichtung: Admin-Bereich → Anrufe, oder LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET.
 * Abschalten: Admin-Bereich → Module oder TELLR_DISABLED_MODULES=meet
 */
import { delegatedTarget } from '../../core/delegated-target.js';
import { assertDelegatedTarget } from '../../core/safe-fetch.js';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import type { MeetAdminConfig, MeetCallState, MeetJoinResult, MeetKnockResult, MeetLinkInfo, MeetLobbyStatus, MeetMeeting, MeetRecording, MeetTestResult } from '@tellr/shared';
import { cleanDisplayName, DISPLAY_NAME_MAX } from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { linkHost } from '../../core/text.js';
import { AppError, BadRequestError } from '../../core/errors.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { parseSection, tryDecrypt, type ConfigSection } from '../../core/config-transfer.js';
import { kv } from '../../core/db.js';
import { users } from '../../core/users.js';
import { isAdminReq, requirePermission } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { isExternalId } from '../chat/bridges/common.js';
import { meetCalls, memberIdentity, newDeviceId, type CallJoin } from './calls.js';
import { config } from '../../config.js';
import { meetConfig, normalizeUrl, toHttp } from './config.js';
import { createToken, installProxy, ipBucket, livekit, PROXY_PREFIX, proxyHttp, verifyWebhook, WEBHOOK_CONTENT_TYPE, type PublishSource } from './livekit.js';
import { meetings, migrations, toPublicMeeting } from './meetings.js';
import { meetRecordings, recordingMigrations } from './recordings.js';
import { parseEgressInfo, type RawEgressInfo } from './livekit.js';
import fs from 'node:fs';

type ConvParams = { Params: { id: string } };
type CallParams = { Params: { callId: string } };
type TokenParams = { Params: { token: string } };
type RequestParams = { Params: { requestId: string } };

declare module 'fastify' {
  interface FastifyContextConfig {
    /**
     * Öffentliche Route für Server-zu-Server-Aufrufe ohne X-Requested-With (z. B. LiveKit-Webhook); prüft
     * sich selbst (Signatur). Browser können sie mit ihrem Content-Type nicht ohne Preflight aufrufen.
     */
    csrfExempt?: boolean;
  }
}

/**
 * Token-Gültigkeit (Tellr-Benutzer und Gäste): nur zum Verbinden nötig. LiveKit schickt verbundenen
 * Teilnehmenden gleich nach dem Beitritt und danach alle 5 Minuten ein frisches Token (10 min gültig;
 * livekit-server roommanager.go: „send first refresh“, tokenRefreshInterval), und livekit-client nutzt
 * beim Wiederverbinden (resume wie Neuaufbau) immer das zuletzt erhaltene Token. Der Browser baut für
 * jeden Beitritt einen eigenen Raum mit frischem Token auf. Kurz, damit ein abgegriffenes oder nach dem
 * Entfernen aus der Gruppe noch vorhandenes Token kaum zum Wiedereinwählen taugt (der Abgleich in
 * calls.ts wirft Unberechtigte zusätzlich hinaus). 2 min lassen Spielraum für langsame Verbindungen
 * (LiveKit prüft exp mit 1 min Toleranz).
 */
const TOKEN_TTL_SEC = 2 * 60;
const GUEST_TOKEN_TTL_SEC = 2 * 60;

let ctxRef: ModuleContext | null = null;

const chatActive = () => !!ctxRef?.registry.modules.some((m) => m.id === 'chat');

function conversationId(req: FastifyRequest<ConvParams>): string {
  const id = req.params.id;
  if (isExternalId(id)) throw new BadRequestError('Anrufe in Mattermost, Nextcloud Talk und Teams laufen im jeweiligen Dienst');
  return id;
}

function ensureAvailable() {
  if (!chatActive()) throw new AppError(503, 'meet_disabled', 'Anrufe brauchen den Team-Chat');
  meetCalls.ensureReady();
}

/** Erlaubte Zeichen im Host der Anfrage (Name, IPv4, [IPv6], Port) – sonst PUBLIC_URL */
const HOST_RE = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d{1,5})?$/i;

/**
 * WebSocket-Adresse für den Browser: eigene LiveKit-Adresse oder über Tellr selbst. Host aus der
 * Anfrage, damit auch der Zugriff über LAN-IP bzw. weitere Hostnamen klappt (ein gefälschter
 * Host-Header betrifft nur die eigene Antwort). wss, wenn die Anfrage per HTTPS kam oder – hinter
 * einem TLS-Proxy, dem Tellr nicht vertraut (req.protocol wäre http) – der Host der von PUBLIC_URL bzw. PUBLIC_LINK_URL
 * ist und diese mit https beginnt; sonst ws (z. B. http://192.168.…:3000 im LAN). Der Browser hebt
 * ws auf einer HTTPS-Seite zusätzlich selbst auf wss an (CallRoom), Mixed Content gibt es so nicht.
 */
function browserUrl(req: FastifyRequest): string {
  const pub = meetConfig.get().publicUrl;
  if (pub) return pub.replace(/^http(s?):\/\//i, 'ws$1://');
  const fallback = `${config.publicUrl.replace(/^http(s?):\/\//i, 'ws$1://')}${PROXY_PREFIX}`;
  const host = req.host;
  if (!host || !HOST_RE.test(host)) return fallback;
  // Bekannte eigene Adressen (PUBLIC_URL, PUBLIC_LINK_URL) mit https
  const knownHttps = [config.publicUrl, config.linkUrl].some((own) => {
    try {
      const u = new URL(own);
      return u.protocol === 'https:' && u.host.toLowerCase() === host.toLowerCase();
    } catch {
      return false; // ungültig: nur nach Protokoll der Anfrage
    }
  });
  const secure = req.protocol === 'https' || knownHttps;
  return `${secure ? 'wss' : 'ws'}://${host}${PROXY_PREFIX}`;
}

/** Zugang zu LiveKit für Tellr-Benutzer bzw. Gäste */
function joinResult(
  req: FastifyRequest,
  j: CallJoin,
  who: { identity: string; name: string; avatarUrl?: string | null; guest: boolean; guestAccount?: boolean; leavePath: string },
): MeetJoinResult {
  const cfg = meetConfig.get();
  const sources: PublishSource[] = ['camera', 'microphone', ...(cfg.screenShare ? (['screen_share', 'screen_share_audio'] as const) : [])];
  const token = createToken(meetConfig.credentials(), {
    identity: who.identity,
    name: who.name,
    metadata: JSON.stringify({ avatarUrl: who.avatarUrl ?? null, guest: who.guest, guestAccount: !!who.guestAccount }),
    ttlSec: who.guest ? GUEST_TOKEN_TTL_SEC : TOKEN_TTL_SEC,
    video: { room: j.room, roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: sources },
  });
  return {
    callId: j.callId,
    conversationId: who.guest ? null : j.conversationId,
    title: j.title,
    room: j.room,
    url: browserUrl(req),
    token,
    guest: who.guest,
    canInvite: !who.guest,
    canManageGuests: !who.guest && !who.guestAccount,
    canEndForAll: !who.guest && j.host,
    guestsAllowed: cfg.guests,
    allowScreenShare: cfg.screenShare,
    allowWhiteboard: cfg.whiteboard,
    allowRemoteControl: cfg.screenShare && cfg.remoteControl,
    allowRemoteControlGuests: cfg.screenShare && cfg.remoteControl && cfg.remoteControlGuests,
    leavePath: who.leavePath,
    canRecord: !who.guest && !who.guestAccount && !!j.canRecord && meetConfig.recordingReady(),
  };
}

/** Rate-Limits der öffentlichen Gast-Routen je Client-Netz (IPv6 je /64, siehe ipBucket) */
const byNet = (req: FastifyRequest) => ipBucket(req.ip);
/** Rate-Limits angemeldeter Routen je Benutzer (mehrere Benutzer hinter einer Adresse sperren sich nicht gegenseitig aus) */
const byUser = (req: FastifyRequest) => (req.user?.id ? `u:${req.user.id}` : ipBucket(req.ip));

/**
 * Beitreten bzw. Starten je Benutzer: Jeder Start klingelt bei allen Mitgliedern (Push) – zusammen mit der
 * Klingelsperre je Unterhaltung (calls.ts, RING_COOLDOWN_MS) bleibt Dauerklingeln per Starten/Auflegen aus.
 * Großzügig genug für Wiederverbinden und mehrere Geräte.
 */
const JOIN_LIMIT = { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: byUser } };

/** Höchstzahl (nicht abgelaufener) Meetings je Benutzer – Kalendertermine mit Tellr-Anruf legen je eines an */
const MEETINGS_MAX_PER_OWNER = 500;

async function memberJoin(req: FastifyRequest, j: CallJoin): Promise<MeetJoinResult> {
  // Raum vor dem Token anlegen (LiveKit mit room.auto_create: false legt beim Beitritt keinen an) – beim Start schon geschehen
  if (!j.roomReady) await meetCalls.ensureRoom(j.callId);
  const user = users.get(req.user.id);
  const device = newDeviceId();
  // Namen von Gastkonten wählen Externe selbst – wie bei Gästen ohne Konto bereinigen (unsichtbare Zeichen …)
  const name = cleanDisplayName(user?.name ?? req.user.name) || 'Unbekannt';
  return joinResult(req, j, {
    identity: memberIdentity(req.user.id, device),
    // Gastkonten im Anruf kenntlich machen – auch für Clients, die metadata.guestAccount nicht auswerten
    // (der Tellr-Client zeigt dafür ein eigenes „Gast“-Abzeichen vor dem Namen)
    name: user?.isGuest ? `${name} (Gast)` : name,
    avatarUrl: user?.avatarUrl ?? null,
    guest: false,
    guestAccount: !!user?.isGuest,
    leavePath: `/meet/c/${j.callId}/leave?device=${device}`,
  });
}

/**
 * Gastname: nur Buchstaben, Zeichen mit Akzent, Ziffern, Satzzeichen und Leerzeichen (cleanDisplayName) –
 * ohne Steuer-, Format- und unsichtbare Zeichen, mit mindestens einem Buchstaben bzw. einer Ziffer
 */
const guestName = z
  .string()
  .max(500)
  .transform(cleanDisplayName)
  .pipe(
    z
      .string()
      .min(1, 'Bitte einen Namen angeben')
      .max(DISPLAY_NAME_MAX, 'Der Name ist zu lang')
      .refine((v) => /[\p{L}\p{N}]/u.test(v), 'Bitte einen Namen mit Buchstaben angeben'),
  );

const secretQuery = z.object({ secret: z.string().min(10).max(100) });

const configSchema = z.object({
  enabled: z.boolean(),
  url: z.string().max(500).default(''),
  publicUrl: z.string().max(500).default(''),
  apiKey: z.string().max(200).default(''),
  apiSecret: z.string().max(500).optional(),
  screenShare: z.boolean().default(true),
  whiteboard: z.boolean().default(true),
  guests: z.boolean().default(true),
  remoteControl: z.boolean().optional(),
  remoteControlGuests: z.boolean().optional(),
  recordings: z.boolean().optional(),
  recordingRetentionDays: z.number().int().min(0).max(3650).optional(),
});

/** Export/Import der LiveKit-Anbindung; meetConfig.set lehnt ein gespeichertes Secret für eine andere Adresse ab */
const adminSection: ConfigSection = {
  id: 'meet.admin',
  label: 'Anrufe: LiveKit-Anbindung',
  scope: 'system',
  order: 210,
  hasSecrets: true,
  export() {
    const s = kv.get<{ secretEnc?: string | null } & Record<string, unknown>>('meet', 'admin');
    if (!s) return undefined;
    const { secretEnc, ...data } = s;
    const apiSecret = tryDecrypt(secretEnc);
    return { data, secrets: apiSecret ? { apiSecret } : undefined };
  },
  async import(payload) {
    const b = parseSection(configSchema.omit({ apiSecret: true }), payload.data, 'LiveKit');
    const sec = payload.secrets as { apiSecret?: unknown } | undefined;
    const input = {
      enabled: b.enabled,
      url: normalizeUrl(b.url),
      publicUrl: normalizeUrl(b.publicUrl),
      apiKey: b.apiKey.trim(),
      apiSecret: typeof sec?.apiSecret === 'string' && sec.apiSecret.trim() ? sec.apiSecret.trim() : undefined,
      screenShare: b.screenShare,
      whiteboard: b.whiteboard,
      guests: b.guests,
      remoteControl: b.remoteControl,
      remoteControlGuests: b.remoteControlGuests,
      recordings: b.recordings,
      recordingRetentionDays: b.recordingRetentionDays,
    };
    const wasReady = meetConfig.ready();
    const hadGuests = meetConfig.get().guests;
    // Systemimport nur durch Super-Admins: geänderte Adresse gilt als von ihnen gesetzt
    const prevUrl = meetConfig.get().url;
    meetConfig.set(input);
    delegatedTarget.record('meet', { isAdmin: true }, input.url ? toHttp(input.url) : '', prevUrl ? toHttp(prevUrl) : '');
    if (wasReady && !meetConfig.ready()) await meetCalls.endAll();
    else if (hadGuests && !input.guests) meetCalls.closeGuestAccess();
  },
};

export default defineModule({
  id: 'meet',
  configSections: [adminSection],
  name: 'Anrufe (LiveKit)',
  permissions: [{ kind: 'config', description: 'LiveKit-Server, API-Schlüssel und Geheimnis festlegen, Verbindung testen' }],
  description: 'Audio- und Videoanrufe mit Bildschirmfreigabe und Whiteboard im Team-Chat, auch mit Gästen',
  migrations: [...migrations, ...recordingMigrations],
  /** Feature-Flags nur bei vollständiger Einrichtung und aktivem Chat */
  get features() {
    try {
      if (!meetConfig.ready() || (ctxRef && !chatActive())) return [];
      const c = meetConfig.get();
      return [
        'meet',
        ...(c.screenShare ? ['meetScreenShare'] : []),
        ...(c.whiteboard ? ['meetWhiteboard'] : []),
        ...(c.guests ? ['meetGuests'] : []),
        ...(meetConfig.recordingReady() ? ['meetRecording'] : []),
      ];
    } catch {
      return [];
    }
  },

  init(ctx) {
    ctxRef = ctx;
    meetCalls.init(ctx);
    meetRecordings.init(ctx);
  },

  async shutdown() {
    await meetCalls.shutdown();
    meetRecordings.shutdown();
  },

  routes(app, ctx) {
    ctxRef = ctx;
    installProxy(app.server, ctx.log);

    /* ═════════════════════════════ Anrufe ═════════════════════════════ */

    /** Anruf in einer Unterhaltung starten bzw. beitreten → Zugang für LiveKit */
    app.post<ConvParams>('/calls/:id/join', { config: JOIN_LIMIT }, async (req): Promise<MeetJoinResult> => {
      ensureAvailable();
      return memberJoin(req, await meetCalls.joinConversation(conversationId(req), req.user.id));
    });

    /** Austritt über die Unterhaltung (ältere Clients) */
    app.post<ConvParams>('/calls/:id/leave', async (req) => {
      meetCalls.leaveConversation(conversationId(req), req.user.id);
      return { ok: true };
    });

    app.post<ConvParams>('/calls/:id/decline', async (req) => {
      meetCalls.decline(conversationId(req), req.user.id);
      return { ok: true };
    });

    /** Laufendem Anruf beitreten, in den man geholt wurde („Person hinzufügen“) */
    app.post<CallParams>('/c/:callId/join', { config: JOIN_LIMIT }, async (req): Promise<MeetJoinResult> => {
      ensureAvailable();
      return memberJoin(req, meetCalls.joinById(req.params.callId, req.user.id));
    });

    app.post<CallParams & { Querystring: { device?: string } }>('/c/:callId/leave', async (req) => {
      const { device } = parse(z.object({ device: z.string().regex(/^[0-9a-f]{12}$/).optional() }), req.query);
      await meetCalls.leave(req.params.callId, req.user.id, device);
      return { ok: true };
    });

    /** Anruf für alle beenden (wer ihn gestartet hat bzw. das Meeting angelegt hat) */
    app.post<CallParams>('/c/:callId/end', async (req) => {
      await meetCalls.endForAll(req.params.callId, req.user.id);
      return { ok: true };
    });

    app.post<CallParams>('/c/:callId/decline-invite', async (req) => {
      meetCalls.declineInvite(req.params.callId, req.user.id);
      return { ok: true };
    });

    /** Stand für den Einladen-Bereich (Wartebereich, Gäste, Gast-Link) */
    app.get<CallParams>('/c/:callId/state', async (req): Promise<MeetCallState> => meetCalls.state(req.params.callId, req.user.id));

    /** Weitere Tellr-Benutzer dazuholen */
    app.post<CallParams>('/c/:callId/invite', { config: { rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: byUser } } }, async (req) => {
      ensureAvailable();
      const b = parse(z.object({ userIds: z.array(z.string().max(100)).min(1).max(50) }), req.body);
      // notRung: wegen der Klingelsperre nicht angeklingelt (eingeladen sind sie trotzdem)
      return { ok: true, ...meetCalls.invite(req.params.callId, req.user.id, b.userIds) };
    });

    /** Gast-Link des Anrufs anlegen bzw. abrufen */
    app.post<CallParams>('/c/:callId/guest-link', async (req) => {
      ensureAvailable();
      return { url: meetCalls.guestLink(req.params.callId, req.user.id) };
    });

    app.delete<CallParams>('/c/:callId/guest-link', async (req) => {
      meetCalls.revokeGuestLink(req.params.callId, req.user.id);
      return { ok: true };
    });

    app.post<CallParams>('/c/:callId/guests/remove', async (req) => {
      const b = parse(z.object({ identity: z.string().max(100) }), req.body);
      await meetCalls.removeGuest(req.params.callId, req.user.id, b.identity);
      return { ok: true };
    });

    /** Anklopfenden Gast zulassen / abweisen */
    app.post<RequestParams>('/lobby/:requestId/admit', async (req) => {
      meetCalls.answer(req.params.requestId, req.user.id, true);
      return { ok: true };
    });

    app.post<RequestParams>('/lobby/:requestId/deny', async (req) => {
      meetCalls.answer(req.params.requestId, req.user.id, false);
      return { ok: true };
    });

    /* ═════════════════════════════ Meetings (fester Link) ═════════════════════════════ */

    app.get('/meetings', async (req): Promise<MeetMeeting[]> => meetings.listForOwner(req.user.id).map(toPublicMeeting));

    /** Meeting mit festem Link anlegen – für einen Kalendertermin oder spontan (adhoc, verfällt nach einigen Tagen) */
    app.post('/meetings', { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: byUser } } }, async (req): Promise<MeetMeeting> => {
      ensureAvailable();
      const b = parse(z.object({ title: z.string().trim().max(200).default(''), adhoc: z.boolean().default(false) }), req.body ?? {});
      if (meetings.countForOwner(req.user.id) >= MEETINGS_MAX_PER_OWNER) {
        throw new AppError(409, 'too_many_meetings', `Du hast bereits ${MEETINGS_MAX_PER_OWNER} Meetings – bitte nicht mehr benötigte löschen`);
      }
      const name = users.get(req.user.id)?.name ?? req.user.name;
      const title = b.title || (b.adhoc ? `Spontanmeeting von ${name}` : 'Tellr-Anruf');
      const m = meetings.create(req.user.id, title, { adhoc: b.adhoc });
      audit.log('meet.meeting_created', { req, details: { meetingId: m.id, title: m.title, adhoc: b.adhoc } });
      return toPublicMeeting(m);
    });

    app.delete<{ Params: { id: string } }>('/meetings/:id', async (req) => {
      const m = meetings.require(req.params.id);
      if (m.ownerId !== req.user.id && !isAdminReq(req)) throw new AppError(403, 'forbidden', 'Nur wer das Meeting angelegt hat, kann es löschen');
      // Erst den Link ungültig machen (niemand kommt mehr neu hinein), dann den laufenden Anruf für alle beenden
      meetings.delete(m.id);
      await meetCalls.endMeeting(m.id);
      audit.log('meet.meeting_deleted', { req, details: { meetingId: m.id, title: m.title } });
      return { ok: true };
    });

    /** Angemeldet über einen Einladungslink beitreten (direkt, ohne Wartebereich) */
    app.post<TokenParams>('/links/:token/join', { config: JOIN_LIMIT }, async (req): Promise<MeetJoinResult> => {
      ensureAvailable();
      return memberJoin(req, await meetCalls.joinByLink(req.params.token, req.user.id));
    });

    /* ═════════════════════════════ Gäste (ohne Anmeldung) ═════════════════════════════ */

    /** Infos zum Link für die Gastseite */
    app.get<TokenParams>(
      '/links/:token',
      { config: { public: true, external: true, rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: byNet } } },
      async (req): Promise<MeetLinkInfo> => {
        ensureAvailable();
        return meetCalls.linkInfo(req.params.token);
      },
    );

    /** Anklopfen: Gast wartet, bis jemand aus Tellr ihn zulässt */
    app.post<TokenParams>(
      '/links/:token/knock',
      // Je Netz großzügig (geteilte Adressen); die Grenze je Anruf/Meeting setzt knock() selbst
      { config: { public: true, external: true, rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: byNet } } },
      async (req): Promise<MeetKnockResult> => {
        ensureAvailable();
        const b = parse(z.object({ name: guestName }), req.body);
        return meetCalls.knock(req.params.token, b.name, ipBucket(req.ip));
      },
    );

    /** Stand des Anklopfens; nach dem Zulassen mit Zugang zum Anruf */
    app.get<RequestParams & { Querystring: { secret: string } }>(
      '/lobby/:requestId',
      { config: { public: true, external: true, rateLimit: { max: 120, timeWindow: '1 minute', keyGenerator: byNet } } },
      async (req): Promise<MeetLobbyStatus> => {
        ensureAvailable();
        const q = parse(secretQuery, req.query);
        const s = meetCalls.lobbyStatus(req.params.requestId, q.secret);
        if (s.status !== 'admitted') return { status: s.status };
        await meetCalls.ensureRoom(s.callId);
        const leavePath = `/meet/lobby/${req.params.requestId}/leave?secret=${encodeURIComponent(q.secret)}`;
        return {
          status: 'admitted',
          join: joinResult(req, { callId: s.callId, room: s.room, conversationId: null, title: s.title, host: false }, {
            identity: s.identity,
            name: `${s.name} (Gast)`,
            guest: true,
            leavePath,
          }),
        };
      },
    );

    /** Gast geht bzw. bricht das Warten ab */
    app.post<RequestParams & { Querystring: { secret: string } }>(
      '/lobby/:requestId/leave',
      { config: { public: true, external: true, rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: byNet } } },
      async (req) => {
        const q = parse(secretQuery, req.query);
        meetCalls.guestLeave(req.params.requestId, q.secret);
        return { ok: true };
      },
    );

    /** HTTP-Teil der Weiterleitung (der Client prüft nach Verbindungsfehlern /rtc/validate) – auch für Gäste,
     *  LiveKit prüft das Token selbst. Nicht protokollieren: die URL enthält das LiveKit-Token.
     *  Nur Pfade unter /rtc beim LiveKit-Server; die Antwort nie als HTML/Skript ausliefern. Öffentlich, daher je Netz
     *  begrenzt (der Client fragt nur nach Verbindungsfehlern nach). */
    app.get<{ Params: { '*': string } }>(
      '/lk/*',
      { logLevel: 'silent', config: { public: true, external: true, rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: byNet } } },
      async (req, reply) => {
        ensureAvailable();
        const q = req.url.indexOf('?');
        const r = await proxyHttp(`/${req.params['*'] ?? ''}`, q >= 0 ? req.url.slice(q) : '');
        return reply.status(r.status).header('x-content-type-options', 'nosniff').type(r.contentType).send(r.body);
      },
    );

    /* ═════════════════════════════ LiveKit-Webhook ═════════════════════════════ */

    // Roh-Body für die Signaturprüfung (nur in diesem Modul; LiveKit schickt application/webhook+json)
    app.addContentTypeParser(WEBHOOK_CONTENT_TYPE, { parseAs: 'buffer', bodyLimit: 64 * 1024 }, (_req, body, done) => done(null, body));

    /**
     * Optionaler Webhook von LiveKit (livekit.yaml: webhook.api_key + urls). Bei participant_joined wirft
     * Tellr Unberechtigte sofort hinaus – sonst erst beim nächsten Abgleich; bei participant_joined bzw.
     * room_started in einem Tellr-Raum ohne laufenden Anruf schließt Tellr den Raum sofort. Antwortet immer knapp und
     * ohne Details (200 = angenommen, 400 = ungültig); Fehler bei der Auswertung bringen nichts zum Absturz.
     */
    app.post(
      '/livekit/webhook',
      { logLevel: 'warn', config: { public: true, csrfExempt: true, rateLimit: { max: 3000, timeWindow: '1 minute' } } },
      async (req, reply) => {
        try {
          if (!meetConfig.ready() || !Buffer.isBuffer(req.body)) return reply.status(400).send({ ok: false });
          const auth = req.headers.authorization;
          const event = verifyWebhook(meetConfig.credentials(), req.body, typeof auth === 'string' ? auth : undefined);
          if (!event) return reply.status(400).send({ ok: false });
          const room = (event.room as { name?: unknown } | undefined)?.name;
          if (event.event === 'participant_joined') {
            const identity = (event.participant as { identity?: unknown } | undefined)?.identity;
            if (typeof room === 'string' && typeof identity === 'string' && room && identity) meetCalls.participantJoined(room, identity);
          } else if (event.event === 'room_started') {
            // Von LiveKit (auto_create) neu angelegter Raum eines beendeten Anrufs bzw. aus der Zeit vor einem Neustart
            if (typeof room === 'string' && room) meetCalls.roomStarted(room);
          } else if (event.event === 'egress_ended' || event.event === 'egress_updated') {
            // Aufnahme abgeschlossen bzw. gescheitert → Karte sofort aktualisieren (sonst beim nächsten Abgleich)
            const info = (event.egress_info ?? event.egressInfo) as RawEgressInfo | undefined;
            if (info && typeof info === 'object') meetRecordings.egressEvent(parseEgressInfo(info));
          }
          return { ok: true };
        } catch (err) {
          req.log.warn({ err }, 'LiveKit-Webhook nicht auswertbar');
          return reply.status(400).send({ ok: false });
        }
      },
    );

    /* ═════════════════════════════ Aufnahmen ═════════════════════════════ */

    /** Aufnahme starten (wer den Anruf gestartet hat bzw. die Gruppe verwaltet) – alle im Anruf sehen „Aufnahme läuft“ */
    app.post<CallParams>('/c/:callId/recording', { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byUser } } }, async (req) => {
      ensureAvailable();
      const b = parse(z.object({ mode: z.enum(['video', 'audio']).default('video') }), req.body ?? {});
      const r = await meetRecordings.start(req.params.callId, req.user.id, b.mode);
      audit.log('meet.recording_started', { req, details: { callId: req.params.callId, recordingId: r.recordingId, mode: b.mode } });
      return { ok: true, ...r };
    });

    app.delete<CallParams>('/c/:callId/recording', async (req) => {
      await meetRecordings.stop(req.params.callId, req.user.id);
      audit.log('meet.recording_stopped', { req, details: { callId: req.params.callId } });
      return { ok: true };
    });

    app.get<{ Params: { id: string } }>('/recordings/:id', async (req): Promise<MeetRecording> => meetRecordings.get(req.params.id, req.user.id, isAdminReq(req)));

    /** Abspielen (mit Range für das Springen im Player) bzw. Herunterladen (?download=1) – nur Mitglieder der Unterhaltung */
    app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/recordings/:id/file', async (req, reply) => {
      const f = meetRecordings.file(req.params.id, req.user.id);
      const download = req.query.download === '1';
      const encoded = encodeURIComponent(f.filename);
      reply
        .header('Content-Type', f.contentType)
        .header('Accept-Ranges', 'bytes')
        .header('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${f.filename}"; filename*=UTF-8''${encoded}`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Security-Policy', "sandbox; default-src 'none'")
        .header('Cache-Control', 'private, no-store');
      const range = typeof req.headers.range === 'string' ? /^bytes=(\d*)-(\d*)$/.exec(req.headers.range.trim()) : null;
      if (range && (range[1] || range[2]) && f.size > 0) {
        let start: number;
        let end: number;
        if (range[1]) {
          start = Number(range[1]);
          end = range[2] ? Math.min(Number(range[2]), f.size - 1) : f.size - 1;
        } else {
          // bytes=-N: die letzten N Bytes
          start = Math.max(0, f.size - Number(range[2]));
          end = f.size - 1;
        }
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= f.size) {
          return reply.status(416).header('Content-Range', `bytes */${f.size}`).send();
        }
        reply.status(206).header('Content-Range', `bytes ${start}-${end}/${f.size}`).header('Content-Length', String(end - start + 1));
        return reply.send(fs.createReadStream(f.path, { start, end }));
      }
      reply.header('Content-Length', String(f.size));
      return reply.send(fs.createReadStream(f.path));
    });

    app.delete<{ Params: { id: string } }>('/recordings/:id', async (req) => {
      const r = meetRecordings.delete(req.params.id, req.user.id, isAdminReq(req));
      audit.log('meet.recording_deleted', { req, details: { recordingId: r.id, conversationId: r.conversation_id } });
      return { ok: true };
    });

    /** Transkript mit KI-Zusammenfassung erstellen (läuft im Hintergrund; der Client fragt den Stand ab) */
    app.post<{ Params: { id: string } }>(
      '/recordings/:id/transcribe',
      { config: { rateLimit: { max: 10, timeWindow: '1 minute', keyGenerator: byUser } } },
      async (req): Promise<MeetRecording> => {
        const b = parse(z.object({ force: z.boolean().default(false) }), req.body ?? {});
        return meetRecordings.transcribe(req.params.id, req.user.id, isAdminReq(req), b.force);
      },
    );

    /* ═════════════════════════════ Admin ═════════════════════════════ */

    app.get('/admin/config', async (req): Promise<MeetAdminConfig> => {
      requirePermission(req, 'meet.config');
      return meetConfig.get();
    });

    app.put('/admin/config', async (req): Promise<MeetAdminConfig> => {
      requirePermission(req, 'meet.config');
      const b = parse(configSchema, req.body);
      const input = {
        enabled: b.enabled,
        url: normalizeUrl(b.url),
        publicUrl: normalizeUrl(b.publicUrl),
        apiKey: b.apiKey.trim(),
        apiSecret: b.apiSecret?.trim() || undefined,
        screenShare: b.screenShare,
        whiteboard: b.whiteboard,
        guests: b.guests,
        remoteControl: b.remoteControl,
        remoteControlGuests: b.remoteControlGuests,
        recordings: b.recordings,
        recordingRetentionDays: b.recordingRetentionDays,
      };
      const saved = meetConfig.get().url;
      await assertDelegatedTarget(req.user, input.url ? toHttp(input.url) : undefined, saved ? toHttp(saved) : undefined);
      const wasReady = meetConfig.ready();
      const hadGuests = meetConfig.get().guests;
      meetConfig.set(input);
      // Erst nach erfolgreichem Speichern (set wirft z. B. ohne Geheimnis für eine neue Adresse)
      delegatedTarget.record('meet', req.user, input.url ? toHttp(input.url) : '', saved ? toHttp(saved) : '');
      // Abgeschaltet → laufende Anrufe beenden; Gäste abgeschaltet → Links und Wartebereiche schließen
      if (wasReady && !meetConfig.ready()) await meetCalls.endAll();
      else if (hadGuests && !input.guests) meetCalls.closeGuestAccess();
      audit.log('meet.config_updated', {
        req,
        details: {
          enabled: input.enabled,
          url: input.url ? linkHost(input.url) : input.url,
          publicUrl: input.publicUrl ? linkHost(input.publicUrl) : input.publicUrl,
          apiKey: input.apiKey,
          guests: input.guests,
          recordings: input.recordings,
          recordingRetentionDays: input.recordingRetentionDays,
          secretChanged: !!input.apiSecret,
        },
      });
      return meetConfig.get();
    });

    /** Verbindung und Zugangsdaten prüfen (auch mit noch nicht gespeicherten Werten) */
    app.post('/admin/test', async (req): Promise<MeetTestResult> => {
      requirePermission(req, 'meet.config');
      const b = parse(z.object({ url: z.string().max(500).optional(), apiKey: z.string().max(200).optional(), apiSecret: z.string().max(500).optional() }), req.body ?? {});
      const url = b.url?.trim() ? toHttp(normalizeUrl(b.url)) : undefined;
      const savedUrl = meetConfig.get().url ? toHttp(meetConfig.get().url) : '';
      const delegated = delegatedTarget.restricted('meet');
      await assertDelegatedTarget(req.user, url, delegated ? undefined : savedUrl || undefined);
      try {
        const creds = meetConfig.credentials({
          url,
          apiKey: b.apiKey?.trim() || undefined,
          apiSecret: b.apiSecret?.trim() || undefined,
          restricted: delegatedTarget.testRestricted('meet', req.user, url ?? savedUrl, savedUrl),
        });
        const rooms = await livekit.test(creds);
        let message = rooms === 1 ? 'Verbunden – 1 aktiver Raum' : `Verbunden – ${rooms} aktive Räume`;
        // Aufzeichnung: Egress-API über die gespeicherte Anbindung (ob der Egress-Dienst läuft, zeigt erst ein Start)
        if (meetConfig.get().egressConfigured && (!url || url === savedUrl)) {
          try {
            const n = await livekit.testEgress();
            message += ` · Egress-API erreichbar (${n} laufende Aufnahmen)`;
          } catch (err) {
            message += ` · Egress-API nicht erreichbar: ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        return { ok: true, message };
      } catch (err) {
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
      }
    });
  },
});
