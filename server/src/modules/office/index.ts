/**
 * Office-Editor: Word-, Excel-, PowerPoint- und OpenDocument-Dateien aus den Cloud-Speichern (OneDrive, Google Drive,
 * Nextcloud/WebDAV) gemeinsam im Browser bearbeiten – mit Collabora Online als WOPI-Client, Tellr ist der WOPI-Host.
 *
 *  - POST /api/office/open: Datei aus einem eigenen Konto öffnen → Tellr-Kennung des Dokuments
 *  - GET  /api/office/files/:id/session: Zugriffstoken + Editor-Adresse für die Editor-Seite
 *  - PUT  /api/office/files/:id/grants: Besitzer gibt das Dokument Kolleginnen und Kollegen (gleicher Mandant) frei
 *  - DELETE /api/office/files/:id/chat/:conversationId: Freigabe an eine Unterhaltung zurückziehen
 *  - POST /api/office/files/:id/close: Besitzer beendet die Bearbeitung → bei allen anderen schließt das Dokument mit Hinweis
 *  - POST /api/office/view/mail: Mail-Anhang nur ansehen (Lesemodus, ohne Download und ohne Kopie im Cloud-Speicher)
 *  - /api/office/wopi/files/:id[/contents]: WOPI-Aufrufe von Collabora (eigene Token-Prüfung, kein Login)
 *  - /api/office/wopi/views/:id[/contents]: dasselbe für Ansichten (nur lesen)
 *
 * Gelesen und geschrieben wird immer über das Konto des Besitzers. Wer eine Freigabe hat, bearbeitet also die Datei
 * des Besitzers mit – ohne selbst Zugriff auf dessen Speicher zu bekommen. Native Google-Dokumente (Docs/Sheets/Slides)
 * sind keine Dateien und bleiben bei Google.
 *
 * Einrichtung: Admin → Dienste & Anmeldung → „Office-Editor“ oder COLLABORA_URL (+ COLLABORA_INTERNAL_URL,
 * OFFICE_WOPI_URL), siehe docker-compose.office.yml. Abschalten: Admin → Module oder TELLR_DISABLED_MODULES=office.
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ChatMessage, OfficeCapabilities, OfficeChatGrant, OfficeDocument, OfficeOpenResult, OfficeParticipant, OfficeSession, OfficeTestResult, OfficeViewSession } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import type { StorageProvider } from '../../core/providers.js';
import { fetchOwner } from '../../core/safe-fetch.js';
import { sameTenant } from '../../core/tenants.js';
import { users } from '../../core/users.js';
import { requireAdmin } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { isExternalId } from '../chat/bridges/common.js';
import { chatStore } from '../chat/store.js';
import { meetCalls } from '../meet/calls.js';
import { pushStore } from '../notifications/push.js';
import { MAX_GRANTS, migrations, officeStore, type OfficeFile } from './store.js';
import { officeViews, viewTokenId, type OfficeView } from './views.js';
import { discovery, extOf, issueToken, mimeOf, officeAvailable, requireOffice, sameTime, verifyToken } from './wopi.js';

let ctxRef: ModuleContext | null = null;

/**
 * Wer außer dem Besitzer das Dokument seit dessen letztem Beenden geöffnet hat (Sitzung abgeholt). Beendet der
 * Besitzer die Bearbeitung, bekommen genau diese Personen „office.closed“ – deren Editor schließt sich dann ebenfalls.
 * Nur im Speicher: Nach einem Neustart fehlt der Hinweis für vorher geöffnete Dokumente.
 */
const openers = new Map<string, Set<string>>();

const moduleActive = (id: string) => !!ctxRef?.registry.modules.some((m) => m.id === id);

function chatMember(conversationId: string, userId: string): boolean {
  if (!moduleActive('chat')) return false;
  try {
    return !!chatStore.member(conversationId, userId);
  } catch {
    return false;
  }
}

/**
 * Darf der Benutzer das Dokument bearbeiten? Nur aktive Konten ohne Gaststatus, und dann als
 *  - Besitzer bzw. mit persönlicher Freigabe,
 *  - Mitglied einer Unterhaltung, in die das Dokument geteilt wurde (wer die Gruppe verlässt, verliert den Zugriff),
 *  - Teilnehmer eines laufenden Anrufs, in dem es geöffnet wurde (nur während der Teilnahme),
 *  - Person aus dem Mandanten des Besitzers, wenn der Besitzer den Link freigegeben hat.
 *
 * Gilt für jeden Aufruf neu: Persönliche Freigaben und Direktnachrichten zählen nur im selben Mandanten (auch nach einem
 * Umzug), Gruppen für ihre Mitglieder. Ist der Besitzer gesperrt oder Gast, ruht das Dokument für alle – gelesen und
 * geschrieben wird ja mit seinen Zugangsdaten.
 */
function mayEdit(userId: string, file: OfficeFile): boolean {
  const u = users.row(userId);
  if (!u || u.disabled || u.is_guest) return false;
  if (file.owner_id === userId) return true;
  const owner = users.row(file.owner_id);
  if (!owner || owner.disabled || owner.is_guest) return false;
  const same = sameTenant(file.owner_id, userId);
  if (same && (file.link_access || officeStore.hasGrant(file.id, userId))) return true;
  if (officeStore.convGrants(file.id).some((c) => chatMember(c, userId) && (same || chatStore.conversationRow(c).kind === 'group'))) return true;
  if (moduleActive('meet') && officeStore.callGrants(file.id).some((c) => meetCalls.isParticipant(c, userId))) return true;
  return false;
}

/** Nach dem Entzug einer Freigabe: Wer das Dokument noch offen hat, es aber nicht mehr darf, dessen Editor schließt sich */
function closeForRevoked(file: OfficeFile, byName: string) {
  const current = officeStore.get(file.id);
  const set = openers.get(file.id);
  if (!current || !set) return;
  for (const id of [...set]) {
    if (mayEdit(id, current)) continue;
    set.delete(id);
    ctxRef!.bus.publish(id, { type: 'office.closed', fileId: file.id, name: file.name, byName });
  }
}

/** Unterhaltungen, in die der Besitzer das Dokument geteilt hat (gelöschte fallen weg) */
function chatGrants(file: OfficeFile): OfficeChatGrant[] {
  if (!moduleActive('chat')) return [];
  return officeStore.convGrants(file.id).flatMap((id) => {
    try {
      const c = chatStore.conversationRow(id);
      const others = c.kind === 'direct' ? chatStore.memberIds(id).filter((m) => m !== file.owner_id) : [];
      return [{ id, name: c.name || others.map((m) => users.get(m)?.name ?? 'Unbekannt').join(', ') || 'Unterhaltung' }];
    } catch {
      return [];
    }
  });
}

/** Nur wer das Dokument geöffnet hat (Besitzer), darf es weitergeben */
function requireOwner(userId: string, fileId: string): OfficeFile {
  const file = requireFile(userId, fileId);
  if (file.owner_id !== userId) throw new AppError(403, 'forbidden', 'Nur wer das Dokument geöffnet hat, kann es freigeben');
  return file;
}

/** Neue Chat-Nachricht an alle Mitglieder melden (wie das Chat-Modul selbst) */
function publishChatMessage(message: ChatMessage) {
  for (const id of chatStore.memberIds(message.conversationId)) {
    ctxRef!.bus.publish(id, { type: 'chat.message', conversationId: message.conversationId, message: chatStore.messageFor(message, id) });
  }
}

function requireFile(userId: string, fileId: string): OfficeFile {
  const file = officeStore.get(fileId);
  // Unbekannt und nicht freigegeben sehen gleich aus – keine Rückschlüsse auf fremde Dokumente
  if (!file || !mayEdit(userId, file)) throw new NotFoundError('Dokument');
  return file;
}

function participant(id: string): OfficeParticipant {
  const u = users.get(id);
  return { id, name: u?.name ?? 'Unbekannt', avatarUrl: u?.avatarUrl ?? null };
}

/** Speicher des Besitzers; Abrufe zählen für dessen Grenzen im SSRF-Schutz */
function ownerStorage(file: OfficeFile): StorageProvider {
  return ctxRef!.accounts.require(file.owner_id, file.account_id, 'storage');
}
const asOwner = <T>(file: OfficeFile, fn: () => Promise<T>) => fetchOwner.run(file.owner_id, fn);

const isGoogleNative = (contentType: string | undefined) => !!contentType?.startsWith('application/vnd.google-apps.');

type WopiRequest = FastifyRequest<{ Params: { fileId: string }; Querystring: { access_token?: string } }>;

/** Token aus access_token (Query) bzw. Authorization-Header */
function wopiToken(req: WopiRequest): string | undefined {
  const authz = req.headers.authorization;
  return req.query.access_token || (authz?.startsWith('Bearer ') ? authz.slice(7).trim() : undefined);
}

/** WOPI: Token aus access_token (Query) bzw. Authorization-Header prüfen, Recht erneut prüfen */
function wopiAccess(req: WopiRequest): { file: OfficeFile; userId: string } {
  if (!officeAvailable()) throw new NotFoundError('Dokument');
  const userId = verifyToken(wopiToken(req), req.params.fileId);
  if (!userId) throw new AppError(401, 'invalid_token', 'Zugriffstoken ungültig oder abgelaufen');
  const file = officeStore.get(req.params.fileId);
  if (!file || !mayEdit(userId, file)) throw new AppError(401, 'invalid_token', 'Kein Zugriff auf dieses Dokument');
  return { file, userId };
}

/** WOPI für Ansichten: Token gehört zur Ansicht, Ansicht zur Person, Konto weiterhin aktiv */
function viewAccess(req: WopiRequest): { view: OfficeView; userId: string } {
  if (!officeAvailable()) throw new NotFoundError('Dokument');
  const userId = verifyToken(wopiToken(req), viewTokenId(req.params.fileId));
  if (!userId) throw new AppError(401, 'invalid_token', 'Zugriffstoken ungültig oder abgelaufen');
  const view = officeViews.get(req.params.fileId);
  const u = users.row(userId);
  if (!view || view.userId !== userId || !u || u.disabled || u.is_guest) throw new AppError(401, 'invalid_token', 'Kein Zugriff auf dieses Dokument');
  return { view, userId };
}

/** Editor-Adresse: urlsrc aus der Discovery + WOPISrc */
function editorUrl(urlsrc: string, wopiSrc: string, closeButton: boolean): string {
  const sep = /[?&]$/.test(urlsrc) ? '' : urlsrc.includes('?') ? '&' : '?';
  return `${urlsrc}${sep}WOPISrc=${encodeURIComponent(wopiSrc)}&lang=de${closeButton ? '&closebutton=1' : ''}`;
}

/**
 * Entschlüsselte Anhänge (S/MIME, PGP) gehen nicht an Collabora: Der Inhalt läge sonst entschlüsselt in dessen
 * Arbeitsverzeichnis. Die bekannten Präfixe der Anhang-Resolver (siehe Route attachment-to-upload).
 */
const isDecrypted = (attachmentId: string) => attachmentId.startsWith('smime:') || attachmentId.startsWith('pgp:');

export default defineModule({
  id: 'office',
  name: 'Office-Editor',
  description: 'Word-, Excel- und PowerPoint-Dateien aus OneDrive, Google Drive und Nextcloud gemeinsam im Browser bearbeiten (Collabora Online über WOPI)',
  migrations,
  /** Feature-Flag nur bei eingerichtetem Editor */
  get features() {
    try {
      return officeAvailable() ? ['office'] : [];
    } catch {
      return [];
    }
  },

  init(ctx) {
    ctxRef = ctx;
  },

  routes(app, ctx) {
    ctxRef = ctx;
    /** PutFile schickt die Datei roh (application/octet-stream) – nur in diesem Modul als Buffer annehmen */
    const bodyLimit = Math.max(20, config.uploadMaxMb * 2) * 1024 * 1024;
    app.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit }, (_req, body, done) => done(null, body));

    app.get('/capabilities', async (): Promise<OfficeCapabilities> => {
      const d = await discovery();
      return { edit: [...d.edit.keys()].sort() };
    });

    app.post('/open', async (req): Promise<OfficeOpenResult> => {
      requireOffice();
      const body = parse(z.object({ accountId: z.string().min(1).max(200), itemId: z.string().min(1).max(4000) }), req.body);
      const storage = ctx.accounts.require(req.user.id, body.accountId, 'storage');
      if (!storage.update || !storage.stat) throw new BadRequestError('Dieser Speicher unterstützt das Bearbeiten im Browser nicht');
      const item = await storage.stat(body.itemId);
      if (item.isFolder) throw new BadRequestError('Ordner lassen sich nicht bearbeiten');
      if (isGoogleNative(item.contentType)) throw new BadRequestError('Google-Dokumente bitte direkt in Google bearbeiten');
      const d = await discovery();
      if (!d.edit.has(extOf(item.name))) throw new BadRequestError(`Dateien vom Typ „.${extOf(item.name) || '?'}“ kann der Editor nicht bearbeiten`);
      const file = officeStore.ensure(req.user.id, body.accountId, item.id, item.name);
      return { fileId: file.id };
    });

    app.get<{ Params: { fileId: string } }>('/files/:fileId/session', async (req): Promise<OfficeSession> => {
      const s = requireOffice();
      const file = requireFile(req.user.id, req.params.fileId);
      const d = await discovery();
      const urlsrc = d.edit.get(extOf(file.name));
      if (!urlsrc) throw new BadRequestError('Dieser Dateityp lässt sich nicht bearbeiten');
      const wopiSrc = `${s.wopiBase}/api/office/wopi/files/${encodeURIComponent(file.id)}`;
      const { token, expires } = issueToken(file.id, req.user.id);
      if (file.owner_id !== req.user.id) {
        const set = openers.get(file.id) ?? new Set<string>();
        set.add(req.user.id);
        openers.set(file.id, set);
      }
      return {
        fileId: file.id,
        name: file.name,
        actionUrl: editorUrl(urlsrc, wopiSrc, true),
        accessToken: token,
        accessTokenTtl: expires,
        editorOrigin: new URL(s.url).origin,
        owner: participant(file.owner_id),
        isOwner: file.owner_id === req.user.id,
        // Umgezogene, gesperrte … Personen haben keinen Zugriff mehr – nicht als freigegeben anzeigen
        grants: officeStore.grants(file.id).filter((id) => mayEdit(id, file)).map(participant),
        chatGrants: file.owner_id === req.user.id ? chatGrants(file) : [],
        linkAccess: !!file.link_access,
      };
    });

    /**
     * Mail-Anhang nur ansehen: Collabora im Lesemodus, ohne Download und ohne Kopie im Cloud-Speicher. Der Abruf hier
     * prüft über das Postfach, ob die Person den Anhang sehen darf, und liefert Name und Größe für CheckFileInfo.
     */
    app.post('/view/mail', async (req): Promise<OfficeViewSession> => {
      const s = requireOffice();
      const ref = parse(
        z.object({
          accountId: z.string().min(1).max(200),
          folderId: z.string().min(1).max(2048),
          messageId: z.string().min(1).max(2048),
          attachmentId: z.string().min(1).max(4096),
        }),
        req.body,
      );
      if (isDecrypted(ref.attachmentId)) {
        throw new BadRequestError('Entschlüsselte Anhänge zeigt der Office-Editor nicht an – bitte herunterladen');
      }
      const d = await discovery();
      const file = await ctx.mail.getAttachment(req.user.id, ref.accountId, ref.folderId, ref.messageId, ref.attachmentId);
      const urlsrc = d.edit.get(extOf(file.filename));
      if (!urlsrc) throw new BadRequestError(`Dateien vom Typ „.${extOf(file.filename) || '?'}“ kann der Office-Editor nicht anzeigen`);
      const view = officeViews.open(req.user.id, { kind: 'mail', ...ref }, file.filename, file.data.length);
      const { token, expires } = issueToken(viewTokenId(view.id), req.user.id);
      return {
        name: view.name,
        actionUrl: editorUrl(urlsrc, `${s.wopiBase}/api/office/wopi/views/${encodeURIComponent(view.id)}`, false),
        accessToken: token,
        accessTokenTtl: expires,
        editorOrigin: new URL(s.url).origin,
      };
    });

    /**
     * Besitzer beendet die Bearbeitung: Alle anderen, die das Dokument offen haben, bekommen einen Hinweis und ihr
     * Editor schließt sich (Collabora speichert, sobald die letzte Person die Sitzung verlässt). Die Freigaben selbst
     * bleiben bestehen – wer möchte, kann das Dokument später erneut öffnen.
     */
    app.post<{ Params: { fileId: string } }>('/files/:fileId/close', async (req) => {
      requireOffice();
      const file = requireOwner(req.user.id, req.params.fileId);
      const ids = [...(openers.get(file.id) ?? [])].filter((id) => id !== file.owner_id);
      openers.delete(file.id);
      for (const id of ids) ctx.bus.publish(id, { type: 'office.closed', fileId: file.id, name: file.name, byName: req.user.name });
      return { notified: ids.length };
    });

    /** Zuletzt geöffnete eigene und mir freigegebene Dokumente (Auswahl im Anruf) */
    app.get('/files', async (req): Promise<OfficeDocument[]> => {
      requireOffice();
      return officeStore.recent(req.user.id).filter((f) => mayEdit(req.user.id, f)).map((f) => ({ fileId: f.id, name: f.name, isOwner: f.owner_id === req.user.id, updatedAt: f.updated_at }));
    });

    /** Link-Freigabe: alle aus dem eigenen Mandanten dürfen über den Link mitbearbeiten (z. B. für Mattermost/Teams) */
    app.put<{ Params: { fileId: string } }>('/files/:fileId/link-access', async (req) => {
      requireOffice();
      const file = requireOwner(req.user.id, req.params.fileId);
      const { enabled } = parse(z.object({ enabled: z.boolean() }), req.body);
      officeStore.setLinkAccess(file.id, enabled);
      closeForRevoked(file, req.user.name);
      audit.log('office.link_access', { req, details: { fileId: file.id, name: file.name, enabled } });
      return { linkAccess: enabled };
    });

    /**
     * In eine Tellr-Unterhaltung teilen: Alle Mitglieder dürfen mitbearbeiten, im Verlauf erscheint eine Dokument-Karte.
     * Unterhaltungen verbundener Dienste (Mattermost, Talk, Teams) bekommen nur einen Link – das macht der Client über
     * den normalen Versand, Zugriff dort über die Link-Freigabe.
     */
    app.post<{ Params: { fileId: string } }>('/files/:fileId/chat', async (req) => {
      requireOffice();
      if (!moduleActive('chat')) throw new AppError(503, 'chat_disabled', 'Der Team-Chat ist abgeschaltet');
      const file = requireOwner(req.user.id, req.params.fileId);
      const body = parse(z.object({ conversationId: z.string().min(1).max(200), comment: z.string().max(4000).optional() }), req.body);
      if (isExternalId(body.conversationId)) throw new BadRequestError('Für verbundene Dienste bitte den Link senden');
      chatStore.requireMember(body.conversationId, req.user.id);
      chatStore.requireWritable(body.conversationId, req.user.id);
      officeStore.addConvGrant(file.id, body.conversationId, req.user.id);
      const card = chatStore.addSystemMessage(body.conversationId, { action: 'office', actorId: req.user.id, office: { fileId: file.id, name: file.name } });
      publishChatMessage(card);
      if (body.comment?.trim()) publishChatMessage(chatStore.send(body.conversationId, req.user.id, { body: body.comment }));
      audit.log('office.shared_chat', { req, details: { fileId: file.id, name: file.name, conversationId: body.conversationId } });
      return { ok: true };
    });

    /** Teilen in eine Unterhaltung zurückziehen (die Karte im Verlauf bleibt, öffnet aber nichts mehr) */
    app.delete<{ Params: { fileId: string; conversationId: string } }>('/files/:fileId/chat/:conversationId', async (req) => {
      requireOffice();
      const file = requireOwner(req.user.id, req.params.fileId);
      if (!officeStore.removeConvGrant(file.id, req.params.conversationId)) throw new NotFoundError('Freigabe');
      closeForRevoked(file, req.user.name);
      audit.log('office.unshared_chat', { req, details: { fileId: file.id, name: file.name, conversationId: req.params.conversationId } });
      return { chatGrants: chatGrants(file) };
    });

    /** Im laufenden Anruf öffnen: Alle Tellr-Teilnehmenden dürfen mitbearbeiten, solange sie im Anruf sind */
    app.post<{ Params: { fileId: string } }>('/files/:fileId/call', async (req) => {
      requireOffice();
      if (!moduleActive('meet')) throw new AppError(503, 'meet_disabled', 'Anrufe sind abgeschaltet');
      const file = requireOwner(req.user.id, req.params.fileId);
      const { callId } = parse(z.object({ callId: z.string().min(1).max(200) }), req.body);
      if (!meetCalls.isParticipant(callId, req.user.id)) throw new AppError(403, 'not_in_call', 'Du bist nicht in diesem Anruf');
      officeStore.addCallGrant(file.id, callId, req.user.id);
      audit.log('office.shared_call', { req, details: { fileId: file.id, name: file.name, callId } });
      return { ok: true };
    });

    app.put<{ Params: { fileId: string } }>('/files/:fileId/grants', async (req) => {
      requireOffice();
      const file = requireOwner(req.user.id, req.params.fileId);
      const body = parse(z.object({ userIds: z.array(z.string().min(1).max(200)).max(MAX_GRANTS) }), req.body);
      const ids = [...new Set(body.userIds)].filter((id) => id !== file.owner_id);
      for (const id of ids) {
        const u = users.row(id);
        if (!u || u.disabled || u.is_guest || !sameTenant(file.owner_id, id)) throw new BadRequestError('Freigabe nur für aktive Benutzer der eigenen Organisation');
      }
      const added = officeStore.setGrants(file.id, ids, req.user.id);
      closeForRevoked(file, req.user.name);
      audit.log('office.grants_updated', { req, details: { fileId: file.id, name: file.name, count: ids.length } });
      const byName = req.user.name;
      for (const id of added) {
        ctx.bus.publish(id, { type: 'office.shared', fileId: file.id, name: file.name, byName });
        if (ctx.registry.modules.some((m) => m.id === 'notifications') && pushStore.hasSubscriptions(id)) {
          void pushStore
            .send(id, { title: `${byName} hat „${file.name}“ zum Bearbeiten freigegeben`, url: `/office/${file.id}`, tag: `office-${file.id}` })
            .catch((err) => ctx.log.debug({ err }, 'Office: Web Push fehlgeschlagen'));
        }
      }
      return { grants: officeStore.grants(file.id).map(participant) };
    });

    /** Admin: Verbindung zu Collabora prüfen (lädt die Discovery neu) */
    app.post('/admin/test', async (req): Promise<OfficeTestResult> => {
      requireAdmin(req);
      try {
        const d = await discovery(true);
        return { ok: true, editable: d.edit.size, product: 'Collabora Online' };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    });

    /* ───────────── WOPI (Aufrufe von Collabora) ───────────── */

    type WopiReq = { Params: { fileId: string }; Querystring: { access_token?: string } };
    const wopi = { logLevel: 'warn' as const, config: { ownAuth: true, rateLimit: { max: 3000, timeWindow: '1 minute' } } };
    // Token schon vor dem Einlesen prüfen – sonst puffert der Server große Anfragen ohne Anmeldung. Nur PutFile nimmt
    // Dateien an, alle übrigen Aufrufe haben keinen nennenswerten Inhalt. (preParsing: nach dem Rate-Limit, vor dem Lesen)
    const fileRoute = { ...wopi, bodyLimit: 64 * 1024, preParsing: async (req: FastifyRequest) => void wopiAccess(req as WopiRequest) };
    const viewRoute = { ...wopi, bodyLimit: 64 * 1024, preParsing: async (req: FastifyRequest) => void viewAccess(req as WopiRequest) };
    const publicOrigin = () => new URL(config.publicUrl).origin;

    /** CheckFileInfo */
    app.get<WopiReq>('/wopi/files/:fileId', fileRoute, async (req) => {
      const { file, userId } = wopiAccess(req);
      const storage = ownerStorage(file);
      if (!storage.stat) throw new AppError(501, 'not_supported', 'Speicher ohne Dateiinformationen');
      const item = await asOwner(file, () => storage.stat!(file.item_id));
      if (item.name !== file.name) officeStore.rename(file.id, item.name);
      const user = users.get(userId);
      return {
        BaseFileName: item.name,
        Size: item.size ?? 0,
        OwnerId: file.owner_id,
        UserId: userId,
        UserFriendlyName: user?.name ?? 'Unbekannt',
        LastModifiedTime: item.modified,
        Version: item.modified ?? '',
        UserCanWrite: true,
        UserCanNotWriteRelative: true,
        UserCanRename: false,
        SupportsUpdate: true,
        SupportsLocks: false,
        SupportsRename: false,
        PostMessageOrigin: publicOrigin(),
        EnableOwnerTermination: false,
      };
    });

    /** GetFile */
    app.get<WopiReq>('/wopi/files/:fileId/contents', fileRoute, async (req, reply) => {
      const { file } = wopiAccess(req);
      const storage = ownerStorage(file);
      const content = await asOwner(file, () => storage.download(file.item_id));
      return reply.type('application/octet-stream').send(content.data);
    });

    /**
     * PutFile – mit Konfliktprüfung: Hat jemand die Datei außerhalb geändert, fragt Collabora nach (Statuscode 1010).
     * Protokolliert mit „info“ (nicht „warn“ wie die übrigen WOPI-Routen), damit jedes Speichern im Log steht.
     */
    app.post<WopiReq>('/wopi/files/:fileId/contents', { ...fileRoute, logLevel: 'info', bodyLimit }, async (req, reply) => {
      const { file, userId } = wopiAccess(req);
      const override = String(req.headers['x-wopi-override'] ?? 'PUT').toUpperCase();
      if (override !== 'PUT') throw new AppError(501, 'not_supported', `WOPI-Operation ${override} wird nicht unterstützt`);
      const data = req.body;
      if (!Buffer.isBuffer(data)) throw new BadRequestError('Dateiinhalt fehlt');
      const storage = ownerStorage(file);
      if (!storage.update) throw new AppError(501, 'not_supported', 'Speicher kann Dateien nicht überschreiben');
      const seen = (req.headers['x-cool-wopi-timestamp'] ?? req.headers['x-lool-wopi-timestamp']) as string | undefined;
      if (seen && storage.stat) {
        const current = await asOwner(file, () => storage.stat!(file.item_id));
        if (!sameTime(current.modified, seen)) {
          return reply.status(409).send({ COOLStatusCode: 1010, LOOLStatusCode: 1010 });
        }
      }
      const updated = await asOwner(file, () => storage.update!(file.item_id, data, mimeOf(file.name)));
      req.log.info({ fileId: file.id, userId, bytes: data.length }, 'Office: Dokument gespeichert');
      return { LastModifiedTime: updated.modified };
    });

    /** Sperren, Umbenennen, „Speichern unter“ – bewusst nicht angeboten (SupportsLocks/UserCanNotWriteRelative) */
    app.post<WopiReq>('/wopi/files/:fileId', fileRoute, async (req) => {
      wopiAccess(req);
      throw new AppError(501, 'not_supported', 'WOPI-Operation wird nicht unterstützt');
    });

    /* ───────────── Ansichten (nur lesen) ───────────── */

    /** CheckFileInfo: kein Schreibrecht – Collabora öffnet im Lesemodus */
    app.get<WopiReq>('/wopi/views/:fileId', viewRoute, async (req) => {
      const { view, userId } = viewAccess(req);
      return {
        BaseFileName: view.name,
        Size: view.size,
        OwnerId: view.userId,
        UserId: userId,
        UserFriendlyName: users.get(userId)?.name ?? 'Unbekannt',
        Version: view.id,
        ReadOnly: true,
        UserCanWrite: false,
        UserCanNotWriteRelative: true,
        UserCanRename: false,
        SupportsUpdate: false,
        SupportsLocks: false,
        SupportsRename: false,
        PostMessageOrigin: publicOrigin(),
        EnableOwnerTermination: false,
      };
    });

    /** GetFile: frisch aus dem Postfach (Rechte der Person, die die Ansicht geöffnet hat) */
    app.get<WopiReq>('/wopi/views/:fileId/contents', viewRoute, async (req, reply) => {
      const { view } = viewAccess(req);
      const { accountId, folderId, messageId, attachmentId } = view.source;
      const file = await fetchOwner.run(view.userId, () => ctx.mail.getAttachment(view.userId, accountId, folderId, messageId, attachmentId));
      return reply.type('application/octet-stream').send(file.data);
    });

    /** Speichern, Sperren, Umbenennen – eine Ansicht ist nur zum Lesen */
    app.post<WopiReq>('/wopi/views/:fileId/contents', viewRoute, async (req) => {
      viewAccess(req);
      throw new AppError(403, 'read_only', 'Dieses Dokument ist nur zum Ansehen geöffnet');
    });
    app.post<WopiReq>('/wopi/views/:fileId', viewRoute, async (req) => {
      viewAccess(req);
      throw new AppError(501, 'not_supported', 'WOPI-Operation wird nicht unterstützt');
    });
  },
});

