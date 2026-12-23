/**
 * Zammad-Integration (https://zammad.org):
 *  - Bereich „Zammad“: Ansichten wie in Zammad (meine Tickets, offen …), Suche, Ticket mit Verlauf, antworten
 *    (E-Mail über Zammad), Notiz, Status/Priorität/Gruppe/Besitzer ändern, neues Ticket
 *  - Ticket aus einer Mail anlegen bzw. die Mail an ein bestehendes Ticket hängen
 *  - Tickets im Kontakt-Verlauf und auf der Anrufkarte (Quelle „Zammad“), in der Suche und als Wissensquelle der KI
 *
 * Die Administration legt Instanzen an und weist sie Benutzern bzw. Gruppen zu; jeder Benutzer hinterlegt je
 * Instanz seinen persönlichen Zugriffstoken, damit die Berechtigungen aus Zammad gelten (core/service-instances.ts).
 * Routen nehmen die Instanz als ?instance=…, ohne Angabe gilt die erste eingerichtete.
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type {
  ZammadFromMailResult,
  ZammadMeta,
  ZammadStatus,
  ZammadTicket,
  ZammadTicketDetail,
  ZammadTicketList,
  ZammadUserHit,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { BadRequestError, NotFoundError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import { uploads } from '../../core/uploads.js';
import { isEmailAddress, replyPrefixStripper } from '../../core/text.js';
import { parse, sendFile } from '../../routes/util.js';
import { zammadKnowledgeSource } from './knowledge.js';
import { zammad } from './store.js';
import { timelineSource } from './timeline.js';
import {
  type Assets,
  customerTickets,
  forgetMeta,
  loadMeta,
  mapArticle,
  mapMe,
  mapTicket,
  mapUser,
  NOBODY,
  overviews,
  overviewTickets,
  type RawArticle,
  type RawTicket,
  type RawUser,
  searchTickets,
  searchUsers,
  textToHtml,
  ticketsFrom,
} from './tickets.js';

type IdParams = { Params: { id: string } };

const numericId = (v: string, what = 'Ticket-ID') => {
  if (!/^\d{1,12}$/.test(v)) throw new BadRequestError(`Ungültige ${what}`);
  return Number(v);
};

/** Größe aller Anhänge eines Artikels (Base64 im JSON an Zammad) */
const MAX_ATTACHMENT_BYTES = 30 * 1024 * 1024;
/** Eingebettete Bilder einer Mail (als data:-URI im HTML) */
const MAX_INLINE_BYTES = 10 * 1024 * 1024;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const updateSchema = z.object({
  title: z.string().trim().min(1).max(250).optional(),
  stateId: z.number().int().positive().optional(),
  priorityId: z.number().int().positive().optional(),
  groupId: z.number().int().positive().optional(),
  ownerId: z.number().int().positive().nullable().optional(),
  pendingTime: z.string().datetime({ offset: true }).nullable().optional(),
});

/** Felder für Zammad (owner_id 1 = nicht zugewiesen) */
function updateBody(u: z.infer<typeof updateSchema>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (u.title !== undefined) out.title = u.title;
  if (u.stateId !== undefined) out.state_id = u.stateId;
  if (u.priorityId !== undefined) out.priority_id = u.priorityId;
  if (u.groupId !== undefined) out.group_id = u.groupId;
  if (u.ownerId !== undefined) out.owner_id = u.ownerId ?? NOBODY;
  if (u.pendingTime !== undefined) out.pending_time = u.pendingTime;
  return out;
}

const articleSchema = z.object({
  kind: z.enum(['note', 'email', 'phone']),
  html: z.string().min(1, 'Bitte einen Text eingeben').max(2_000_000),
  internal: z.boolean().default(false),
  to: z.string().max(2000).optional(),
  cc: z.string().max(2000).optional(),
  subject: z.string().max(500).optional(),
  uploadIds: z.array(z.string().max(100)).max(30).default([]),
  update: updateSchema.optional(),
});

const createSchema = z.object({
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(250),
  groupId: z.number().int().positive(),
  customer: z.string().trim().email('Bitte die E-Mail-Adresse des Kunden angeben').max(254),
  stateId: z.number().int().positive().optional(),
  priorityId: z.number().int().positive().optional(),
  assignToMe: z.boolean().default(false),
  kind: z.enum(['note', 'phone', 'email']).default('note'),
  html: z.string().min(1, 'Bitte einen Text eingeben').max(2_000_000),
  internal: z.boolean().optional(),
  uploadIds: z.array(z.string().max(100)).max(30).default([]),
});

const fromMailSchema = z.object({
  mail: z.object({ accountId: z.string().max(200), folderId: z.string().max(2000), messageId: z.string().max(2000) }),
  ticketId: z.number().int().positive().optional(),
  title: z.string().trim().max(250).optional(),
  groupId: z.number().int().positive().optional(),
  stateId: z.number().int().positive().optional(),
  priorityId: z.number().int().positive().optional(),
  assignToMe: z.boolean().default(false),
  customer: z.string().trim().email().max(254).optional(),
  attachments: z.boolean().default(true),
  asNote: z.boolean().default(false),
});

const listSchema = z.object({
  view: z.string().max(200).optional(),
  q: z.string().trim().max(500).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Anhänge aus Tellr-Uploads im Format der Zammad-API */
function uploadAttachments(userId: string, ids: string[]) {
  let total = 0;
  return ids.map((id) => {
    const f = uploads.get(userId, id);
    total += f.size;
    if (total > MAX_ATTACHMENT_BYTES) throw new BadRequestError(`Anhänge zusammen höchstens ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`);
    return { filename: f.filename, data: f.data.toString('base64'), 'mime-type': f.contentType || 'application/octet-stream' };
  });
}

const withoutReplyPrefix = replyPrefixStripper(['re', 'aw', 'wg', 'fw', 'fwd', 'antw', 'sv', 'vs']);
const cleanSubject = (s: string) => withoutReplyPrefix(s).trim() || s;
const addressLabel = (a: { name?: string; address: string }) => (a.name && a.name !== a.address ? `${a.name} <${a.address}>` : a.address);

export default defineModule({
  id: 'zammad',
  name: 'Zammad',
  description: 'Tickets aus Zammad bearbeiten, Mails als Ticket übernehmen, Tickets im Kontakt-Verlauf und auf der Anrufkarte',
  permissions: [{ kind: 'config', description: 'Zammad-Instanzen anlegen und Benutzern/Gruppen zuweisen, Modul ein-/ausschalten, Verbindung testen' }],
  configSections: zammad.configSections,
  /** Feature-Flag nur, wenn der Admin die Anbindung aktiviert hat */
  get features() {
    try {
      return zammad.enabled() ? ['zammad'] : [];
    } catch {
      return [];
    }
  },
  /** ZAMMAD_URL als Instanz übernehmen, Quellen für Kontakt-Verlauf/Anrufkarte und KI */
  init(ctx) {
    zammad.migrateLegacy();
    ctx.hooks.timelineSources.push(timelineSource());
    ctx.hooks.knowledgeSources.push(zammadKnowledgeSource);
    // Automationen: Ticket mit den Angaben des Ereignisses als interne Notiz (Rechte des Regel-Besitzers)
    ctx.hooks.automationActions.push({
      kind: 'zammad',
      available: (userId) => zammad.ready(userId),
      async run(userId, action, { event, render }) {
        if (action.kind !== 'zammad') throw new BadRequestError('Falsche Aktion');
        const o = zammad.open(userId, action.instanceId || null);
        const customer = render(action.customer).trim();
        if (!isEmailAddress(customer)) throw new BadRequestError(`Kein gültiger Kunde für das Ticket („${customer.slice(0, 100)}“)`);
        const title = render(action.title).trim().slice(0, 250) || event.subject.slice(0, 250) || 'Automation';
        const lines = Object.entries(event.data)
          .filter(([, v]) => v)
          .map(([k, v]) => `<b>${esc(k)}:</b> ${esc(v.slice(0, 2000))}`);
        const t = await o.client.send<RawTicket>(
          'POST',
          'tickets',
          {
            title,
            group_id: action.groupId,
            customer_id: `guess:${customer}`,
            article: { subject: title, body: `<p>Angelegt von einer Tellr-Automation.</p><p>${lines.join('<br>')}</p>`, content_type: 'text/html', type: 'note', sender: 'Agent', internal: true },
          },
          60_000,
        );
        audit.log('zammad.ticket_created', { userId, details: { instance: o.instance.id, ticket: t.id, automation: true } });
        return `Zammad-Ticket #${t.number} angelegt`;
      },
    });
  },

  routes(app, ctx) {
    // Instanzen (Administration), persönliche Zugangsdaten je Instanz, eigene Instanzen
    zammad.routes(app);

    const open = (req: FastifyRequest) => zammad.open(req.user.id, zammad.instanceParam(req));
    const metaKey = (req: FastifyRequest, o: ReturnType<typeof open>) => `${o.instance.id}:${req.user.id}`;
    /** Stammdaten für die Anzeige von Namen – Fehler machen die Liste nicht kaputt */
    const metaOf = (req: FastifyRequest, o: ReturnType<typeof open>) => loadMeta(metaKey(req, o), o.client).catch(() => null);
    const attachmentUrl = (instanceId: string) => (t: number, ar: number, at: number) =>
      `/api/zammad/tickets/${t}/attachments/${ar}/${at}?inline=1&instance=${encodeURIComponent(instanceId)}`;

    app.get('/me/status', async (req): Promise<ZammadStatus> => {
      const o = open(req);
      const [me, list] = await Promise.all([o.client.json<RawUser>('users/me'), overviews(o.client).catch(() => [])]);
      return { me: mapMe(me), overviews: list };
    });

    app.get('/meta', async (req): Promise<ZammadMeta> => {
      const o = open(req);
      if ((req.query as Record<string, unknown>)?.fresh === '1') forgetMeta(metaKey(req, o));
      return loadMeta(metaKey(req, o), o.client);
    });

    /* ═════════════════════════════ Tickets ═════════════════════════════ */

    /** Ansicht (view = link aus /me/status) oder Suche (q) */
    app.get('/tickets', async (req): Promise<ZammadTicketList> => {
      const q = parse(listSchema, req.query);
      const o = open(req);
      const meta = await metaOf(req, o);
      if (q.q) {
        const r = await searchTickets(o.client, q.q, q.page, q.pageSize);
        return { tickets: ticketsFrom(r.ids, r.assets, meta, o.client), count: r.count, page: q.page, pageSize: q.pageSize };
      }
      const view = q.view ?? (await overviews(o.client))[0]?.link;
      if (!view) return { tickets: [], count: 0, page: 1, pageSize: q.pageSize };
      const r = await overviewTickets(o.client, view);
      const ids = r.ids.slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
      return { tickets: ticketsFrom(ids, r.assets, meta, o.client), count: Math.max(r.count, r.ids.length), page: q.page, pageSize: q.pageSize };
    });

    app.get<IdParams>('/tickets/:id', async (req): Promise<ZammadTicketDetail> => {
      const id = numericId(req.params.id);
      const o = open(req);
      const [full, articles, meta] = await Promise.all([
        o.client.json<(RawTicket & { assets?: never }) | { assets?: Assets; tags?: string[] }>(`tickets/${id}`, { all: true }),
        o.client.json<RawArticle[]>(`ticket_articles/by_ticket/${id}`, { expand: true }),
        metaOf(req, o),
      ]);
      // all=true liefert Assets + Tags; ältere Versionen nur das Ticket selbst
      const assets: Assets = 'assets' in full && full.assets ? full.assets : {};
      const raw = assets.Ticket?.[String(id)] ?? ('number' in full ? (full as RawTicket) : undefined);
      if (!raw) throw new NotFoundError('Ticket');
      let tags = 'tags' in full && Array.isArray(full.tags) ? full.tags : null;
      if (!tags) tags = (await o.client.json<{ tags?: string[] }>('tags', { object: 'Ticket', o_id: id }).catch(() => null))?.tags ?? [];
      const url = attachmentUrl(o.instance.id);
      return {
        ticket: mapTicket(raw, assets, meta, o.client),
        articles: (Array.isArray(articles) ? articles : []).map((a) => mapArticle(a, url, o.client.baseUrl)),
        tags,
      };
    });

    app.put<IdParams>('/tickets/:id', async (req): Promise<ZammadTicket> => {
      const id = numericId(req.params.id);
      const b = parse(updateSchema, req.body);
      const o = open(req);
      const body = updateBody(b);
      if (!Object.keys(body).length) throw new BadRequestError('Keine Änderung angegeben');
      const t = await o.client.send<RawTicket>('PUT', `tickets/${id}`, body);
      audit.log('zammad.ticket_updated', { req, details: { instance: o.instance.id, ticket: id, fields: Object.keys(body) } });
      return mapTicket(t, {}, await metaOf(req, o), o.client);
    });

    /** Antwort per E-Mail (Zammad versendet über den Kanal der Gruppe), Telefonnotiz oder Notiz – optional mit Änderung am Ticket */
    app.post<IdParams>('/tickets/:id/articles', async (req) => {
      const id = numericId(req.params.id);
      const b = parse(articleSchema, req.body);
      const o = open(req);
      if (b.kind === 'email' && !b.to?.trim()) throw new BadRequestError('Bitte einen Empfänger angeben');
      const article: Record<string, unknown> = {
        ticket_id: id,
        body: b.html,
        content_type: 'text/html',
        type: b.kind,
        sender: 'Agent',
        internal: b.kind === 'email' ? false : b.internal,
        ...(b.to?.trim() ? { to: b.to.trim() } : {}),
        ...(b.cc?.trim() ? { cc: b.cc.trim() } : {}),
        ...(b.subject?.trim() ? { subject: b.subject.trim() } : {}),
        ...(b.uploadIds.length ? { attachments: uploadAttachments(req.user.id, b.uploadIds) } : {}),
      };
      const update = b.update ? updateBody(b.update) : {};
      if (Object.keys(update).length) await o.client.send('PUT', `tickets/${id}`, { ...update, article }, 60_000);
      else await o.client.send('POST', 'ticket_articles', article, 60_000);
      uploads.finish(req.user.id, b.uploadIds);
      audit.log('zammad.article_created', { req, details: { instance: o.instance.id, ticket: id, kind: b.kind, internal: article.internal, fields: Object.keys(update) } });
      return { ok: true };
    });

    app.post('/tickets', async (req): Promise<ZammadTicket> => {
      const b = parse(createSchema, req.body);
      const o = open(req);
      const meta = await loadMeta(metaKey(req, o), o.client);
      const t = await o.client.send<RawTicket>(
        'POST',
        'tickets',
        {
          title: b.title,
          group_id: b.groupId,
          // Unbekannte Adressen legt Zammad als neuen Kunden an
          customer_id: `guess:${b.customer}`,
          ...(b.stateId ? { state_id: b.stateId } : {}),
          ...(b.priorityId ? { priority_id: b.priorityId } : {}),
          ...(b.assignToMe ? { owner_id: meta.me.id } : {}),
          article: {
            subject: b.title,
            body: b.html,
            content_type: 'text/html',
            type: b.kind,
            sender: 'Agent',
            internal: b.kind === 'email' ? false : (b.internal ?? b.kind === 'note'),
            ...(b.kind === 'email' ? { to: b.customer } : {}),
            ...(b.uploadIds.length ? { attachments: uploadAttachments(req.user.id, b.uploadIds) } : {}),
          },
        },
        60_000,
      );
      uploads.finish(req.user.id, b.uploadIds);
      audit.log('zammad.ticket_created', { req, details: { instance: o.instance.id, ticket: t.id, kind: b.kind } });
      return mapTicket(t, {}, meta, o.client);
    });

    /** Anhang bzw. eingebettetes Bild eines Artikels */
    app.get<{ Params: { id: string; articleId: string; attId: string }; Querystring: { inline?: string } }>(
      '/tickets/:id/attachments/:articleId/:attId',
      async (req, reply) => {
        const id = numericId(req.params.id);
        const articleId = numericId(req.params.articleId, 'Artikel-ID');
        const attId = numericId(req.params.attId, 'Anhang-ID');
        const file = await open(req).client.binary(`ticket_attachment/${id}/${articleId}/${attId}`);
        return sendFile(reply, { filename: file.filename ?? `anhang-${attId}`, contentType: file.contentType, data: file.data }, req.query.inline === '1');
      },
    );

    /* ═════════════════════════════ Benutzer ═════════════════════════════ */

    /** Kunden bzw. Agenten (agents=1) für Auswahlfelder */
    app.get('/users', async (req): Promise<ZammadUserHit[]> => {
      const q = parse(z.object({ q: z.string().trim().min(2).max(200), agents: z.enum(['0', '1']).optional() }), req.query);
      const o = open(req);
      const agents = q.agents === '1';
      const list = await searchUsers(o.client, q.q, 10, agents);
      return list
        .filter((u) => u.active !== false && u.id !== NOBODY)
        .map((u) => ({ ...mapUser(u, {})!, agent: agents }));
    });

    /** Offene Tickets eines Kunden (Dialog „An Ticket anhängen“) */
    app.get('/customer-tickets', async (req): Promise<ZammadTicket[]> => {
      const q = parse(z.object({ email: z.string().trim().email().max(254) }), req.query);
      const o = open(req);
      const email = q.email.toLowerCase();
      const users = (await searchUsers(o.client, email, 5)).filter((u) => u.email?.toLowerCase() === email);
      if (!users.length) return [];
      const meta = await metaOf(req, o);
      const out: ZammadTicket[] = [];
      for (const u of users.slice(0, 3)) {
        const r = await customerTickets(o.client, u.id);
        out.push(...ticketsFrom(r.open.slice(0, 30), r.assets, meta, o.client));
      }
      return out.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''));
    });

    /* ═════════════════════════════ Ticket aus Mail ═════════════════════════════ */

    app.post('/from-mail', async (req): Promise<ZammadFromMailResult> => {
      const b = parse(fromMailSchema, req.body);
      const o = open(req);
      const msg = await ctx.accounts.require(req.user.id, b.mail.accountId, 'mail').getMessage(b.mail.folderId, b.mail.messageId);
      const from = msg.from;
      const customer = b.customer ?? from?.address;
      if (!b.ticketId && !customer) throw new BadRequestError('Die Mail hat keinen Absender – bitte den Kunden angeben');
      if (!b.ticketId && !b.groupId) throw new BadRequestError('Bitte eine Gruppe wählen');

      // Inhalt: eingebettete Bilder (cid:) als data:-URI – Zammad legt sie als eingebettete Anhänge ab
      const mail = ctx.accounts.require(req.user.id, b.mail.accountId, 'mail');
      let html = msg.html?.trim() ? msg.html : textToHtml(msg.text ?? msg.preview ?? '');
      const inline = msg.attachments.filter((a) => a.contentId && html.includes(`cid:${a.contentId}`));
      let inlineBytes = 0;
      for (const a of inline) {
        let replacement = '';
        if (a.size <= 3 * 1024 * 1024 && inlineBytes + a.size <= MAX_INLINE_BYTES && /^image\//i.test(a.contentType)) {
          const file = await mail.getAttachment(b.mail.folderId, b.mail.messageId, a.id).catch(() => null);
          if (file) {
            inlineBytes += file.data.length;
            replacement = `data:${a.contentType};base64,${file.data.toString('base64')}`;
          }
        }
        html = html.split(`cid:${a.contentId}`).join(replacement);
      }

      // Anhänge der Mail (ohne eingebettete Bilder)
      const attachments: { filename: string; data: string; 'mime-type': string }[] = [];
      const skippedAttachments: string[] = [];
      if (b.attachments) {
        let total = 0;
        for (const a of msg.attachments) {
          if (inline.includes(a) || (a.inline && a.contentId)) continue;
          if (total + a.size > MAX_ATTACHMENT_BYTES) {
            skippedAttachments.push(a.filename);
            continue;
          }
          const file = await mail.getAttachment(b.mail.folderId, b.mail.messageId, a.id);
          total += file.data.length;
          attachments.push({ filename: file.filename || a.filename, data: file.data.toString('base64'), 'mime-type': file.contentType || a.contentType || 'application/octet-stream' });
        }
      }

      const subject = msg.subject?.trim() || '(Kein Betreff)';
      const date = msg.date ? new Date(msg.date).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' }) : '';
      const article: Record<string, unknown> = b.asNote
        ? {
            // Interne Notiz mit Kopfzeilen der Mail
            type: 'note',
            sender: 'Agent',
            internal: true,
            subject,
            body: `<p>${[
              from ? `Von: ${esc(addressLabel(from))}` : '',
              msg.to.length ? `An: ${esc(msg.to.map(addressLabel).join(', '))}` : '',
              date ? `Datum: ${esc(date)}` : '',
              `Betreff: ${esc(subject)}`,
            ]
              .filter(Boolean)
              .join('<br>')}</p><hr>${html}`,
          }
        : {
            // Eingehende Mail des Kunden – Zammad versendet Artikel mit Absender „Customer“ nicht
            type: 'email',
            sender: 'Customer',
            internal: false,
            subject,
            from: from ? addressLabel(from) : customer,
            to: msg.to.map(addressLabel).join(', ') || undefined,
            cc: msg.cc?.length ? msg.cc.map(addressLabel).join(', ') : undefined,
            // Antworten des Kunden auf diese Mail ordnet Zammad dem Ticket zu
            message_id: msg.messageIdHeader,
            body: html,
          };
      article.content_type = 'text/html';
      if (attachments.length) article.attachments = attachments;

      let raw: RawTicket;
      if (b.ticketId) {
        await o.client.send('POST', 'ticket_articles', { ticket_id: b.ticketId, ...article }, 120_000);
        raw = await o.client.json<RawTicket>(`tickets/${b.ticketId}`);
        audit.log('zammad.mail_appended', { req, details: { instance: o.instance.id, ticket: b.ticketId, attachments: attachments.length } });
      } else {
        const meta = await loadMeta(metaKey(req, o), o.client);
        raw = await o.client.send<RawTicket>(
          'POST',
          'tickets',
          {
            title: b.title || cleanSubject(subject),
            group_id: b.groupId,
            customer_id: `guess:${customer}`,
            ...(b.stateId ? { state_id: b.stateId } : {}),
            ...(b.priorityId ? { priority_id: b.priorityId } : {}),
            ...(b.assignToMe ? { owner_id: meta.me.id } : {}),
            article,
          },
          120_000,
        );
        audit.log('zammad.ticket_from_mail', { req, details: { instance: o.instance.id, ticket: raw.id, attachments: attachments.length } });
      }
      return { ticket: mapTicket(raw, {}, await metaOf(req, o), o.client), skippedAttachments };
    });
  },
});
