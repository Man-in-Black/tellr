import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { SERVER_RULE_LIMITS, type FolderRole, type MailFolder, type MessageSummary, type OutgoingMessage, type Paged, type ThreadResult } from '@tellr/shared';
import { AppError, BadRequestError, NotFoundError } from '../core/errors.js';
import type { AccountRecord, ModuleContext } from '../core/module.js';
import type { FolderChangeResult, MailProvider } from '../core/providers.js';
import type { MailMutation } from '../core/events.js';
import { users } from '../core/users.js';
import { buildInviteReply, buildInviteReplyMime, emlFilename, findIcs, parseRawMessage } from '../core/mime.js';
import { uploads } from '../core/uploads.js';
import { byNet } from '../core/ip.js';
import { safeTimeZone } from '../core/knowledge.js';
import { decodeCursor, encodeCursor, parse, sendFile, settleByAccount } from './util.js';

type AccParams = { Params: { accountId: string } };

// trim: eine Adresse nur aus Leerzeichen darf nicht als „vorhanden“ durchgehen (→ 400)
// Anzeigenamen kürzen statt ablehnen (Allen antworten mit sehr langen Namen fremder Empfänger soll gehen)
const addr = z.object({ name: z.string().max(100_000).transform((v) => v.slice(0, 500)).optional(), address: z.string().trim().min(3).max(320) });
const outgoingSchema = z.object({
  identityId: z.string().optional(),
  from: addr,
  // Grenzen: Felder landen auch in Tabellen (geplanter Versand, letzte Adressen)
  to: z.array(addr).max(1000).default([]),
  cc: z.array(addr).max(1000).optional(),
  bcc: z.array(addr).max(1000).optional(),
  replyTo: z.array(addr).max(20).optional(),
  subject: z.string().max(5000).default(''),
  html: z.string().optional(),
  text: z.string().optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string().max(1000),
        contentType: z.string().max(200).optional(),
        uploadId: z.string().optional(),
        contentBase64: z.string().optional(),
        inline: z.boolean().optional(),
        contentId: z.string().optional(),
      }),
    )
    .max(100)
    .optional(),
  inReplyTo: z.string().max(2000).optional(),
  // Lange Ketten (z. B. Entwürfe aus Mailinglisten) auf die letzten 50 kürzen statt abzulehnen
  references: z.array(z.string().max(2000)).max(10_000).transform((a) => a.slice(-50)).optional(),
  reference: z.object({ folderId: z.string(), messageId: z.string(), type: z.enum(['reply', 'replyAll', 'forward']) }).optional(),
  importance: z.enum(['low', 'normal', 'high']).optional(),
  requestReadReceipt: z.boolean().optional(),
  smime: z.object({ sign: z.boolean().optional(), encrypt: z.boolean().optional() }).optional(),
  pgp: z.object({ sign: z.boolean().optional(), encrypt: z.boolean().optional() }).optional(),
  sendAt: z.string().nullable().optional(),
  draftId: z.string().optional(),
  draftFolderId: z.string().optional(),
  // Nur Client-Information (verschlüsselte Herkunft) – wird beim geplanten Versand unverändert mitgespeichert
  encryptedSource: z.boolean().optional(),
  sourceAccountId: z.string().max(500).optional(),
  // Nachfassen (Modul mailtools): erinnern, wenn bis dahin keine Antwort kommt
  followUp: z
    .object({ days: z.number().int().min(1).max(365).optional(), at: z.string().max(40).optional(), task: z.boolean().optional() })
    .nullable()
    .optional(),
});

/** Höchstzahl Nachrichten je Ordner bei „Als gelesen markieren“ ohne anbietereigene Umsetzung */
const READ_ALL_MAX = 10_000;

/** Höchstzahl Nachrichten je Kopier-Aufruf (die Oberfläche teilt größere Mengen auf) */
const COPY_MAX = 50;

const idsSchema = z.object({ folderId: z.string(), ids: z.array(z.string()).min(1) });

/** Query von GET …/attachment (IDs der Anbieter: IMAP-Pfade/UIDs, Graph-/Gmail-IDs, „smime:…“) */
const attachmentQuery = z.object({
  folderId: z.string().min(1).max(2048),
  id: z.string().min(1).max(2048),
  attachmentId: z.string().min(1).max(4096),
  inline: z.string().max(8).optional(),
});

/** Query von GET …/raw */
const rawQuery = z.object({ folderId: z.string().min(1).max(2048), id: z.string().min(1).max(2048) });

/**
 * Senden: höchstens 60 Aufträge je Minute und Benutzer (zusätzlich zu den Grenzen offener Aufträge im MailService).
 * Je Benutzer statt je Netz – die Authentifizierung (globaler onRequest-Hook) läuft vor dem Rate-Limit-Hook der Route.
 */
const sendRateLimit = {
  rateLimit: { max: 60, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => (req.user?.id ? `send:${req.user.id}` : byNet(req)) },
};

interface UnifiedState {
  [accountId: string]: { c?: string; s: number; d?: boolean };
}


/* Posteingangsregeln im Postfach: Werte wie in SERVER_RULE_LIMITS, Adressen grob geprüft */
const ruleText = z.string().trim().min(1).max(SERVER_RULE_LIMITS.value);
const ruleAddress = ruleText.regex(/^[^\s@]+@[^\s@]+$/, 'Ungültige E-Mail-Adresse');
const ruleList = (item: z.ZodType<string>) => z.array(item).max(SERVER_RULE_LIMITS.values).optional();
const ruleImportance = z.enum(['low', 'normal', 'high']).optional();

const serverRulePredicates = z.object({
  fromAddresses: ruleList(ruleAddress),
  senderContains: ruleList(ruleText),
  sentToAddresses: ruleList(ruleAddress),
  recipientContains: ruleList(ruleText),
  subjectContains: ruleList(ruleText),
  bodyContains: ruleList(ruleText),
  bodyOrSubjectContains: ruleList(ruleText),
  headerContains: ruleList(ruleText),
  hasAttachments: z.boolean().optional(),
  sentToMe: z.boolean().optional(),
  sentOnlyToMe: z.boolean().optional(),
  sentCcMe: z.boolean().optional(),
  sentToOrCcMe: z.boolean().optional(),
  notSentToMe: z.boolean().optional(),
  importance: ruleImportance,
});

const serverRuleSchema = z
  .object({
    name: z.string().trim().min(1, 'Name fehlt').max(SERVER_RULE_LIMITS.name),
    enabled: z.boolean().default(true),
    conditions: serverRulePredicates.default({}),
    exceptions: serverRulePredicates.default({}),
    actions: z.object({
      moveToFolder: z.string().min(1).max(2000).optional(),
      copyToFolder: z.string().min(1).max(2000).optional(),
      delete: z.boolean().optional(),
      markAsRead: z.boolean().optional(),
      markImportance: ruleImportance,
      assignCategories: ruleList(ruleText),
      forwardTo: ruleList(ruleAddress),
      forwardAsAttachmentTo: ruleList(ruleAddress),
      redirectTo: ruleList(ruleAddress),
      stopProcessingRules: z.boolean().optional(),
    }),
  })
  .refine(
    (r) => Object.entries(r.actions).some(([k, v]) => k !== 'stopProcessingRules' && v !== undefined && v !== false && !(Array.isArray(v) && !v.length)),
    { path: ['actions'], message: 'Mindestens eine Aktion' },
  );

/** Darf der Ordner dorthin? Prüft an der aktuellen Ordnerliste, bevor beim Anbieter etwas geändert wird. */
function checkFolderMove(folders: MailFolder[], folderId: string, parentId: string | null) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const folder = byId.get(folderId);
  if (!folder) throw new NotFoundError('Ordner');
  if (folder.role !== 'other') throw new BadRequestError('Standardordner wie Posteingang oder Gesendet können nicht verschoben werden');
  const parent = parentId === null ? null : byId.get(parentId);
  if (parent === undefined) throw new NotFoundError('Zielordner');
  if (parent && parent.mailboxId !== folder.mailboxId) throw new BadRequestError('Ordner können nur innerhalb desselben Postfachs verschoben werden');
  if ((folder.parentId ?? null) === parentId) throw new BadRequestError('Der Ordner liegt bereits dort');
  const seen = new Set<string>();
  for (let p: MailFolder | null | undefined = parent; p && !seen.has(p.id); p = p.parentId ? byId.get(p.parentId) : null) {
    if (p.id === folderId) throw new BadRequestError('Ein Ordner kann nicht in sich selbst oder einen seiner Unterordner verschoben werden');
    seen.add(p.id);
  }
  const name = folder.name.toLowerCase();
  if (folders.some((f) => f.id !== folderId && (f.parentId ?? null) === parentId && f.mailboxId === folder.mailboxId && f.name.toLowerCase() === name)) {
    throw new BadRequestError(`Dort gibt es bereits einen Ordner „${folder.name}“`);
  }
}

export async function mailRoutes(app: FastifyInstance, ctx: ModuleContext) {
  const { accounts } = ctx;
  const mail = (userId: string, accountId: string): MailProvider => accounts.require(userId, accountId, 'mail');
  const mutated = (m: MailMutation) => ctx.bus.internal.emit('mail.mutated', m);
  /** Ordner haben neue IDs oder Namen: Favoriten hier mitziehen, Regeln, Wiedervorlagen usw. in ihren Modulen */
  const foldersChanged = (userId: string, accountId: string, { id, name, moved }: FolderChangeResult) => {
    const renamed = name ? { id, name } : undefined;
    if (!moved.length && !renamed) return;
    const to = new Map(moved.map((x) => [x.from, x.to]));
    const { favoriteFolders } = users.getSettings(userId);
    if (favoriteFolders.some((f) => f.accountId === accountId && to.has(f.folderId))) {
      users.saveSettings(userId, {
        favoriteFolders: favoriteFolders.map((f) => (f.accountId === accountId ? { ...f, folderId: to.get(f.folderId) ?? f.folderId } : f)),
      });
    }
    ctx.bus.internal.emit('mail.folders.moved', { userId, accountId, moved, renamed });
  };

  /* ───────────── Ordner & Listen ───────────── */

  app.get<AccParams>('/api/mail/accounts/:accountId/folders', async (req) => mail(req.user.id, req.params.accountId).listFolders());

  app.post<AccParams>('/api/mail/accounts/:accountId/folders', async (req) => {
    const body = parse(z.object({ name: z.string().min(1), parentId: z.string().nullable().optional() }), req.body);
    const m = mail(req.user.id, req.params.accountId);
    if (!m.createFolder) throw new BadRequestError('Ordner anlegen wird nicht unterstützt');
    return m.createFolder(body.name, body.parentId);
  });

  app.patch<AccParams>('/api/mail/accounts/:accountId/folders', async (req) => {
    const body = parse(z.object({ folderId: z.string(), name: z.string().min(1) }), req.body);
    const { accountId } = req.params;
    const m = mail(req.user.id, accountId);
    if (!m.renameFolder) throw new BadRequestError('Umbenennen wird nicht unterstützt');
    const res = await m.renameFolder(body.folderId, body.name);
    foldersChanged(req.user.id, accountId, res);
    ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId });
    return res;
  });

  app.post<AccParams>('/api/mail/accounts/:accountId/folders/move', async (req) => {
    const body = parse(z.object({ folderId: z.string().min(1).max(2000), parentId: z.string().min(1).max(2000).nullable() }), req.body);
    const { accountId } = req.params;
    const m = mail(req.user.id, accountId);
    if (!m.moveFolder) throw new BadRequestError('Ordner verschieben wird nicht unterstützt');
    checkFolderMove((await m.listFolders()).folders, body.folderId, body.parentId);
    const res = await m.moveFolder(body.folderId, body.parentId);
    foldersChanged(req.user.id, accountId, res);
    ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId });
    return res;
  });

  app.delete<AccParams & { Querystring: { folderId: string } }>('/api/mail/accounts/:accountId/folders', async (req) => {
    const m = mail(req.user.id, req.params.accountId);
    if (!m.deleteFolder) throw new BadRequestError('Löschen wird nicht unterstützt');
    await m.deleteFolder(req.query.folderId);
    return { ok: true };
  });

  app.get<AccParams & { Querystring: { folderId: string; cursor?: string; limit?: string; search?: string; unreadOnly?: string; flaggedOnly?: string; tz?: string } }>(
    '/api/mail/accounts/:accountId/messages',
    async (req) => {
      const q = req.query;
      if (!q.folderId) throw new BadRequestError('folderId fehlt');
      const idx = ctx.hooks.searchIndex;
      const limit = Math.min(Number(q.limit ?? 50) || 50, 200);
      const hookCtx = { userId: req.user.id, accountId: req.params.accountId, folderId: q.folderId, kind: q.search ? ('search' as const) : ('folder' as const) };
      if (q.search && idx && (!q.cursor || q.cursor.startsWith('idx:')) && (await idx.readyAccounts(req.user.id)).has(req.params.accountId)) {
        const offset = q.cursor ? Number(q.cursor.slice(4)) || 0 : 0;
        const filters = [q.unreadOnly === 'true' ? 'is:unread' : '', q.flaggedOnly === 'true' ? 'is:flagged' : ''].filter(Boolean).join(' ');
        const res = await idx.search(req.user.id, { q: `${q.search} ${filters}`.trim(), accountIds: [req.params.accountId], folderId: q.folderId, limit, offset, timeZone: safeTimeZone(q.tz) });
        return { items: await ctx.hooks.runMessageList(hookCtx, res.items), nextCursor: offset + limit < res.total ? `idx:${offset + limit}` : null };
      }
      const m = mail(req.user.id, req.params.accountId);
      const load = async (cursor: string | undefined) => {
        const p = await m.listMessages({
          folderId: q.folderId,
          cursor,
          limit,
          search: (q.search && idx ? idx.plainText(q.search) : q.search) || undefined,
          unreadOnly: q.unreadOnly === 'true',
          flaggedOnly: q.flaggedOnly === 'true',
        });
        return q.search && idx ? { ...p, items: idx.filterLive(q.search, p.items, safeTimeZone(q.tz)).items } : p;
      };
      let page = await load(q.cursor || undefined);
      // Suchbefehle ohne Index: ganze Seiten können herausfallen – dann ein Stück weitersuchen
      for (let i = 0; q.search && i < 5 && !page.items.length && page.nextCursor; i++) page = await load(page.nextCursor);
      return { ...page, items: await ctx.hooks.runMessageList(hookCtx, page.items) };
    },
  );

  /**
   * Gemeinsamer Posteingang (bzw. gemeinsamer Ordner einer Rolle) über alle Konten.
   * K-Wege-Merge nach Datum; der Cursor speichert die Position je Quelle (Konto bzw. freigegebenes Postfach).
   */
  app.get<{ Querystring: { role?: FolderRole; cursor?: string; limit?: string; unreadOnly?: string; flaggedOnly?: string } }>(
    '/api/mail/unified',
    async (req) => {
      const role = (req.query.role ?? 'inbox') as FolderRole;
      const limit = Math.min(Number(req.query.limit ?? 50) || 50, 100);
      const state = decodeCursor<UnifiedState>(req.query.cursor) ?? {};
      // Quellen: Hauptpostfach je Konto (abwählbar) plus ausgewählte freigegebene Postfächer.
      // Der Cursor-Schlüssel ist die Konto-ID bzw. "Konto-ID|Postfach".
      const sources = accounts.withCapability(req.user.id, 'mail').flatMap((a) => {
        const list: { id: string; name: string; account: AccountRecord; mailbox?: string }[] = [];
        if (a.settings.includeInUnifiedInbox !== false) list.push({ id: a.id, name: a.name, account: a });
        const shared = new Set((a.settings.sharedMailboxes ?? []).map((x) => String(x).trim().toLowerCase()));
        for (const raw of a.settings.unifiedSharedMailboxes ?? []) {
          const mb = String(raw).trim().toLowerCase();
          if (shared.has(mb)) list.push({ id: `${a.id}|${mb}`, name: `${a.name} – ${mb}`, account: a, mailbox: mb });
        }
        return list;
      });
      const accountOf = new Map(sources.map((s) => [s.id, s.account.id]));

      type PageData = { cursor?: string; items: MessageSummary[]; next?: string | null };
      const settled = await settleByAccount(sources, async (src) => {
        const { account: a, mailbox } = src;
        const st = state[src.id] ?? { s: 0 };
        if (st.d) return { pages: [] as PageData[], skip: 0 };
        const m = accounts.providersFor(a).mail!;
        const folderId = mailbox ? await m.getMailboxFolderId?.(mailbox, role) : await m.getSpecialFolderId(role);
        if (!folderId) return { pages: [] as PageData[], skip: 0 };
        const pages: PageData[] = [];
        let cur = st.c;
        let collected = 0;
        for (let i = 0; i < 5; i++) {
          const page = await m.listMessages({
            folderId,
            cursor: cur,
            limit,
            unreadOnly: req.query.unreadOnly === 'true',
            flaggedOnly: req.query.flaggedOnly === 'true',
          });
          pages.push({ cursor: cur, items: page.items, next: page.nextCursor });
          collected += page.items.length - (i === 0 ? st.s : 0);
          if (collected >= limit || !page.nextCursor) break;
          cur = page.nextCursor;
        }
        return { pages, skip: st.s };
      });

      const { results } = settled;
      // Fehler der Client-Anzeige wegen mit der echten Konto-ID melden
      const errors = settled.errors.map((e) => ({ ...e, accountId: accountOf.get(e.accountId) ?? e.accountId, source: e.accountId }));

      // Sequenzen je Quelle (nach Überspringen bereits gelieferter Einträge)
      const seqs = results.map((r) => ({
        accountId: r.accountId,
        items: r.value.pages.flatMap((p) => p.items).slice(r.value.skip),
        pages: r.value.pages,
        skip: r.value.skip,
      }));
      const ptr = seqs.map(() => 0);
      const items: MessageSummary[] = [];
      while (items.length < limit) {
        let best = -1;
        for (let i = 0; i < seqs.length; i++) {
          const head = seqs[i]!.items[ptr[i]!];
          if (!head) continue;
          if (best < 0 || head.date > seqs[best]!.items[ptr[best]!]!.date) best = i;
        }
        if (best < 0) break;
        items.push(seqs[best]!.items[ptr[best]!]!);
        ptr[best]!++;
      }

      const next: UnifiedState = { ...state };
      seqs.forEach((s, i) => {
        let pos = s.skip + ptr[i]!;
        for (let p = 0; p < s.pages.length; p++) {
          const page = s.pages[p]!;
          if (pos < page.items.length) {
            next[s.accountId] = { c: page.cursor, s: pos };
            return;
          }
          pos -= page.items.length;
        }
        const last = s.pages[s.pages.length - 1];
        next[s.accountId] = last?.next ? { c: last.next, s: 0 } : { s: 0, d: true };
      });
      for (const e of errors) next[e.source] = { ...(state[e.source] ?? { s: 0 }) };

      const hasMore = Object.values(next).some((v) => !v.d);
      return { items: await ctx.hooks.runMessageList({ userId: req.user.id, kind: 'unified' }, items), nextCursor: hasMore && items.length > 0 ? encodeCursor(next) : null, errors } satisfies Paged<MessageSummary> & {
        errors: unknown[];
      };
    },
  );

  /**
   * Kontoübergreifende Suche: Konten mit fertigem Suchindex werden über den Index
   * durchsucht (Millisekunden, Suchbefehle, Hervorhebung), alle anderen live beim Anbieter.
   */
  app.get<{ Querystring: { q: string; accountId?: string; limit?: string; offset?: string; tz?: string } }>('/api/mail/search', async (req) => {
    const q = (req.query.q ?? '').trim();
    if (!q) return { items: [], errors: [], total: 0, indexed: false, liveAccounts: [], processingTimeMs: 0 };
    const started = Date.now();
    const timeZone = safeTimeZone(req.query.tz);
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
    const accs = accounts.withCapability(req.user.id, 'mail').filter((a) => !req.query.accountId || a.id === req.query.accountId);
    const idx = ctx.hooks.searchIndex;
    const ready = idx ? await idx.readyAccounts(req.user.id) : new Set<string>();
    const indexedIds = accs.filter((a) => ready.has(a.id)).map((a) => a.id);
    const live = accs.filter((a) => !ready.has(a.id));

    const indexedPromise = idx && indexedIds.length ? idx.search(req.user.id, { q, accountIds: indexedIds, limit, offset, timeZone }) : null;
    const liveText = idx ? idx.plainText(q) : q;
    const { results, errors } =
      live.length && liveText && offset === 0
        ? await settleByAccount(live, async (a) => {
            const m = accounts.providersFor(a as AccountRecord).mail!;
            if (m.search) return (await m.search(liveText, { limit })).items;
            const inbox = await m.getSpecialFolderId('inbox');
            return inbox ? (await m.listMessages({ folderId: inbox, search: liveText, limit })).items : [];
          })
        : { results: [] as { accountId: string; value: MessageSummary[] }[], errors: [] as { accountId: string; account: string; message: string }[] };
    const indexed = indexedPromise
      ? await indexedPromise.catch((err: unknown) => {
          req.log.warn({ err }, 'Suche im Index fehlgeschlagen');
          errors.push({ accountId: 'index', account: 'Suchindex', message: 'Suche im Index fehlgeschlagen – bitte gleich noch einmal versuchen' });
          return null;
        })
      : null;
    // Konten ohne fertigen Index: Suchbefehle an den Kopfdaten der Treffer prüfen und sagen, was dort nicht geht
    if (idx) {
      for (const res of results) res.value = idx.filterLive(q, res.value, timeZone).items;
      const { ignored } = idx.filterLive(q, [], timeZone);
      if (!liveText || ignored.length)
        for (const a of live)
          errors.push({
            accountId: a.id,
            account: a.name,
            message: liveText ? `Noch nicht im Suchindex – ohne Wirkung: ${ignored.join(' ')}` : 'Noch nicht im Suchindex – bitte zusätzlich einen Suchbegriff eingeben',
          });
    }

    const items = [...(indexed?.items ?? []), ...results.flatMap((r) => r.value)].sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, limit);
    const total = (indexed?.total ?? 0) + results.reduce((n, r) => n + r.value.length, 0);
    return {
      items: await ctx.hooks.runMessageList({ userId: req.user.id, kind: 'search' }, items),
      errors,
      total,
      indexed: !!indexed,
      liveAccounts: live.map((a) => a.id),
      processingTimeMs: indexed && !live.length ? indexed.processingTimeMs : Date.now() - started,
      nextCursor: indexed && offset + limit < indexed.total ? String(offset + limit) : null,
    };
  });

  /**
   * Unterhaltung ordnerübergreifend (Gesendet, Archiv, Papierkorb …). Ohne Unterstützung
   * des Anbieters: leere Liste, der Client zeigt dann nur die Nachrichten der Liste.
   */
  app.post<AccParams>('/api/mail/accounts/:accountId/thread', async (req): Promise<ThreadResult> => {
    const body = parse(
      z.object({
        folderId: z.string(),
        messageId: z.string(),
        threadId: z.string().optional(),
        messageIds: z.array(z.string().max(998)).max(50).optional(),
      }),
      req.body,
    );
    const m = mail(req.user.id, req.params.accountId);
    if (!m.getThread) return { items: [], supported: false };
    const items = await m.getThread(body);
    return { items: await ctx.hooks.runMessageList({ userId: req.user.id, accountId: req.params.accountId, kind: 'thread' }, items), supported: true };
  });

  /* ───────────── Einzelne Nachricht ───────────── */

  app.get<AccParams & { Querystring: { folderId: string; id: string } }>('/api/mail/accounts/:accountId/message', async (req) => {
    const { folderId, id } = req.query;
    if (!folderId || !id) throw new BadRequestError('folderId und id erforderlich');
    const m = mail(req.user.id, req.params.accountId);
    const msg = await m.getMessage(folderId, id);
    return ctx.hooks.runMessageView({ userId: req.user.id, accountId: req.params.accountId, folderId, mail: m }, msg);
  });

  app.get<AccParams>('/api/mail/accounts/:accountId/attachment', async (req, reply) => {
    // Fehlende/überlange Parameter → 400 statt Fehler im Provider (500)
    const { folderId, id, attachmentId, inline } = parse(attachmentQuery, req.query);
    // Module (z. B. S/MIME) können eigene Anhang-IDs auflösen (entschlüsselte Inhalte)
    const file = await ctx.mail.getAttachment(req.user.id, req.params.accountId, folderId, id, attachmentId);
    return sendFile(reply, file, inline === '1');
  });

  app.get<AccParams>('/api/mail/accounts/:accountId/raw', async (req, reply) => {
    // Fehlende/überlange Parameter → 400 statt Fehler im Provider (500)
    const { folderId, id } = parse(rawQuery, req.query);
    const raw = await mail(req.user.id, req.params.accountId).getRawMessage(folderId, id);
    return sendFile(reply, { filename: await emlFilename(raw), contentType: 'message/rfc822', data: raw });
  });

  /**
   * Anhang einer Mail als Upload übernehmen (z. B. für Weiterleitungen; auch „smime:…“ entschlüsselter Nachrichten).
   * Entschlüsselte Anhänge werden als „sensitiv“ abgelegt: verschlüsselt auf dem Datenträger, nach 2 h bzw. nach dem
   * Versand gelöscht (core/uploads.ts) – sonst lägen sie bis zu 2 Tage im Klartext im Upload-Ordner.
   */
  app.post<AccParams>('/api/mail/accounts/:accountId/attachment-to-upload', async (req) => {
    const body = parse(z.object({ folderId: z.string().max(2048), id: z.string().max(2048), attachmentId: z.string().max(4096) }), req.body);
    const file = await ctx.mail.getAttachment(req.user.id, req.params.accountId, body.folderId, body.id, body.attachmentId);
    return uploads.save(req.user.id, file.filename, file.contentType, file.data, { sensitive: body.attachmentId.startsWith('smime:') || body.attachmentId.startsWith('pgp:') });
  });

  /* ───────────── Aktionen ───────────── */

  app.post<AccParams>('/api/mail/accounts/:accountId/flags', async (req) => {
    const body = parse(idsSchema.extend({ seen: z.boolean().optional(), flagged: z.boolean().optional() }), req.body);
    await mail(req.user.id, req.params.accountId).updateFlags(body.folderId, body.ids, { seen: body.seen, flagged: body.flagged });
    mutated({ userId: req.user.id, accountId: req.params.accountId, folderId: body.folderId, ids: body.ids, action: 'flags', flags: { seen: body.seen, flagged: body.flagged } });
    return { ok: true };
  });

  /**
   * Ganze Ordner als gelesen markieren (Rechtsklick auf Ordner bzw. Postfach). Anbieter ohne eigenes
   * markFolderRead: ungelesene IDs über listMessages sammeln (höchstens READ_ALL_MAX je Ordner), dann updateFlags.
   */
  app.post<AccParams>('/api/mail/accounts/:accountId/folders/read', async (req) => {
    const body = parse(z.object({ folderIds: z.array(z.string().min(1).max(2048)).min(1).max(500) }), req.body);
    const accountId = req.params.accountId;
    const m = mail(req.user.id, accountId);
    const folderIds = [...new Set(body.folderIds)];
    let marked = 0;
    const failed: string[] = [];
    let firstError: unknown;
    for (const folderId of folderIds) {
      try {
        let ids: string[];
        if (m.markFolderRead) ids = await m.markFolderRead(folderId);
        else {
          ids = [];
          let cursor: string | undefined;
          do {
            const page = await m.listMessages({ folderId, cursor, limit: 200, unreadOnly: true });
            ids.push(...page.items.filter((x) => !x.seen).map((x) => x.id));
            cursor = page.nextCursor ?? undefined;
          } while (cursor && ids.length < READ_ALL_MAX);
          for (let i = 0; i < ids.length; i += 200) await m.updateFlags(folderId, ids.slice(i, i + 200), { seen: true });
        }
        marked += ids.length;
        // Suchindex in handlichen Stücken nachziehen
        for (let i = 0; i < ids.length; i += 500) mutated({ userId: req.user.id, accountId, folderId, ids: ids.slice(i, i + 500), action: 'flags', flags: { seen: true } });
      } catch (err) {
        req.log.info({ err, accountId, folderId }, 'Ordner als gelesen markieren fehlgeschlagen');
        failed.push(folderId);
        firstError ??= err;
      }
    }
    // Zähler und Listen in allen Tabs neu laden
    if (marked) ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId });
    if (failed.length === folderIds.length) throw firstError;
    return { marked, failed };
  });

  app.post<AccParams>('/api/mail/accounts/:accountId/move', async (req) => {
    const body = parse(idsSchema.extend({ targetFolderId: z.string() }), req.body);
    await mail(req.user.id, req.params.accountId).move(body.folderId, body.ids, body.targetFolderId);
    mutated({ userId: req.user.id, accountId: req.params.accountId, folderId: body.folderId, ids: body.ids, action: 'move', targetFolderId: body.targetFolderId });
    return { ok: true };
  });

  /**
   * Kopieren, auch in ein anderes Konto oder freigegebenes Postfach. Innerhalb eines Postfachs kopiert der Anbieter
   * selbst; sonst wird jede Nachricht als Original (RFC822) geholt und im Ziel abgelegt – nacheinander, damit nie
   * mehrere große Mails gleichzeitig im Speicher liegen. Teilerfolge meldet die Antwort (failed, error).
   */
  app.post<AccParams>('/api/mail/accounts/:accountId/copy', async (req) => {
    const body = parse(
      z.object({
        folderId: z.string().min(1).max(2048),
        ids: z.array(z.string().min(1).max(2048)).min(1).max(COPY_MAX),
        targetAccountId: z.string().min(1).max(500).optional(),
        targetFolderId: z.string().min(1).max(2048),
      }),
      req.body,
    );
    const { accountId } = req.params;
    const targetAccountId = body.targetAccountId ?? accountId;
    const source = mail(req.user.id, accountId);
    const target = mail(req.user.id, targetAccountId);
    if (accountId === targetAccountId && body.folderId === body.targetFolderId) throw new BadRequestError('Die Nachrichten liegen bereits in diesem Ordner');
    let copied = 0;
    let failed = 0;
    let firstError: unknown;
    if (accountId === targetAccountId && source.copy && (await source.copy(body.folderId, body.ids, body.targetFolderId))) {
      copied = body.ids.length;
    } else {
      if (!target.importRaw) throw new BadRequestError('In dieses Konto können keine Nachrichten kopiert werden');
      for (const id of body.ids) {
        try {
          const raw = await source.getRawMessage(body.folderId, id);
          const { date, seen, flagged, answered } = await source.getMessage(body.folderId, id);
          await target.importRaw(body.targetFolderId, raw, { date, seen, flagged, answered });
          copied++;
        } catch (err) {
          req.log.info({ err, accountId, targetAccountId }, 'Nachricht kopieren fehlgeschlagen');
          failed++;
          firstError ??= err;
        }
      }
    }
    if (!copied) throw firstError;
    mutated({ userId: req.user.id, accountId: targetAccountId, folderId: body.targetFolderId, ids: [], action: 'copy' });
    ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId: targetAccountId });
    return { copied, failed, error: firstError instanceof AppError ? firstError.message : undefined };
  });

  /** Verschieben in einen Ordner mit Rolle (archive, junk, inbox …) */
  app.post<AccParams>('/api/mail/accounts/:accountId/move-to-role', async (req) => {
    const body = parse(idsSchema.extend({ role: z.enum(['inbox', 'archive', 'junk', 'trash']) }), req.body);
    const m = mail(req.user.id, req.params.accountId);
    const target = await m.getSpecialFolderId(body.role);
    if (!target) throw new BadRequestError(`Kein Ordner für "${body.role}" gefunden`);
    await m.move(body.folderId, body.ids, target);
    mutated({ userId: req.user.id, accountId: req.params.accountId, folderId: body.folderId, ids: body.ids, action: 'move', targetFolderId: target });
    return { ok: true, targetFolderId: target };
  });

  app.post<AccParams>('/api/mail/accounts/:accountId/delete', async (req) => {
    const body = parse(idsSchema.extend({ permanent: z.boolean().optional() }), req.body);
    await mail(req.user.id, req.params.accountId).delete(body.folderId, body.ids, body.permanent);
    mutated({ userId: req.user.id, accountId: req.params.accountId, folderId: body.folderId, ids: body.ids, action: 'delete' });
    return { ok: true };
  });

  /* ───────────── Einladungen ───────────── */

  /** Einladung aus der Mail heraus beantworten (zusagen, mit Vorbehalt, absagen) */
  app.post<AccParams>('/api/mail/accounts/:accountId/invite/respond', async (req) => {
    const body = parse(
      z.object({ folderId: z.string(), id: z.string(), response: z.enum(['accept', 'tentative', 'decline']), comment: z.string().max(2000).optional() }),
      req.body,
    );
    const { accountId } = req.params;
    const m = mail(req.user.id, accountId);
    if (m.respondToInvite) {
      await m.respondToInvite(body.folderId, body.id, body.response, body.comment);
    } else {
      // Generisch (IMAP, Gmail …): iTIP-Antwort (METHOD:REPLY) an den Organisator schicken
      const parsed = await parseRawMessage(await m.getRawMessage(body.folderId, body.id));
      const ics = findIcs(parsed.attachments);
      if (!ics) throw new BadRequestError('Die Nachricht enthält keine Einladung');
      const identities = await m.listIdentities().catch(() => []);
      const primary = identities.find((i) => !i.shared) ?? identities[0];
      if (!primary) throw new BadRequestError('Keine Absenderadresse für dieses Konto gefunden');
      let reply: ReturnType<typeof buildInviteReply>;
      try {
        reply = buildInviteReply(ics.content.toString('utf8'), identities.map((i) => i.address), primary.address, body.response, body.comment);
      } catch (err) {
        throw new BadRequestError(`Einladung kann nicht beantwortet werden: ${(err as Error).message}`);
      }
      const identity = identities.find((i) => i.address.toLowerCase() === reply.attendee) ?? primary;
      const prefix = { accept: 'Zugesagt', tentative: 'Mit Vorbehalt angenommen', decline: 'Abgesagt' }[body.response];
      const from = { name: identity.name, address: identity.address };
      const text = `${from.name || from.address} hat ${{ accept: 'zugesagt', tentative: 'mit Vorbehalt zugesagt', decline: 'abgesagt' }[body.response]}: ${reply.summary}${body.comment?.trim() ? `\n\n${body.comment.trim()}` : ''}`;
      const raw = await buildInviteReplyMime({
        from,
        to: reply.organizer,
        subject: `${prefix}: ${reply.summary || parsed.detail.subject}`,
        text,
        ics: reply.ics,
        inReplyTo: parsed.detail.messageIdHeader,
        references: parsed.detail.messageIdHeader ? [...(parsed.detail.references ?? []), parsed.detail.messageIdHeader] : undefined,
      });
      await m.sendRaw(raw, { from: identity.address, to: [reply.organizer.address], identity });
    }
    ctx.bus.publish(req.user.id, { type: 'calendar.changed', accountId });
    ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId });
    return { ok: true };
  });

  /* ───────────── Senden & Entwürfe ───────────── */

  app.get<AccParams>('/api/mail/accounts/:accountId/identities', async (req) => mail(req.user.id, req.params.accountId).listIdentities());

  app.post<AccParams>('/api/mail/accounts/:accountId/send', { config: sendRateLimit }, async (req) => {
    const body = parse(z.object({ message: outgoingSchema, undo: z.boolean().optional() }), req.body);
    const settings = users.getSettings(req.user.id);
    const undo = body.undo === false ? 0 : settings.undoSendSeconds;
    return ctx.mail.submit(req.user.id, req.params.accountId, body.message as OutgoingMessage, undo);
  });

  app.post<AccParams>('/api/mail/accounts/:accountId/drafts', async (req) => {
    const body = parse(
      z.object({ message: outgoingSchema.extend({ from: addr.optional() }), existing: z.object({ folderId: z.string(), messageId: z.string() }).optional() }),
      req.body,
    );
    const m = mail(req.user.id, req.params.accountId);
    if (!m.saveDraft) throw new BadRequestError('Entwürfe werden für dieses Konto nicht unterstützt');
    const identities = await m.listIdentities().catch(() => []);
    const msg = body.message as OutgoingMessage;
    // Entwürfe liegen unverschlüsselt im Postfach – eine zum Verschlüsseln bestimmte Nachricht nie so ablegen
    // (der Composer speichert sie ohnehin nicht; hier zur Sicherheit, fail-closed)
    if (msg.smime?.encrypt || msg.pgp?.encrypt || msg.encryptedSource)
      throw new BadRequestError('Verschlüsselte Nachrichten werden nicht als Entwurf gespeichert (sie lägen unverschlüsselt im Postfach)');
    // Absender wie beim Senden prüfen: Entwürfe landen im Postfach (IMAP/Graph/Gmail) mit dieser From-Adresse
    const resolved = await ctx.mail.resolve(req.user.id, { ...msg, to: msg.to?.length ? msg.to : [{ address: 'entwurf@invalid' }] }, identities, {
      strictFrom: true,
    });
    if (!msg.to?.length) resolved.to = [];
    return m.saveDraft(resolved, body.existing);
  });

  app.get('/api/mail/scheduled', async (req) =>
    ctx.mail.listScheduled(req.user.id).filter((j) => {
      const acc = accounts.findById(j.accountId);
      return !acc || accounts.allowed(acc);
    }),
  );

  app.post<{ Params: { id: string } }>('/api/mail/scheduled/:id/cancel', async (req) => ({ message: ctx.mail.cancel(req.user.id, req.params.id) }));

  app.post<{ Params: { id: string } }>('/api/mail/scheduled/:id/retry', async (req) => {
    ctx.mail.retry(req.user.id, req.params.id);
    return { ok: true };
  });

  /** Fehlgeschlagenen Auftrag verwerfen (löscht den gespeicherten Inhalt und gibt die Anhänge frei) */
  app.delete<{ Params: { id: string } }>('/api/mail/scheduled/:id', async (req) => {
    ctx.mail.discard(req.user.id, req.params.id);
    return { ok: true };
  });

  /* ───────────── Abwesenheit ───────────── */

  app.get<AccParams>('/api/mail/accounts/:accountId/out-of-office', async (req) => {
    const m = mail(req.user.id, req.params.accountId);
    if (!m.getOutOfOffice) throw new BadRequestError('Abwesenheitsnotiz wird nicht unterstützt');
    return m.getOutOfOffice();
  });

  app.put<AccParams>('/api/mail/accounts/:accountId/out-of-office', async (req) => {
    const body = parse(
      z.object({
        enabled: z.boolean(),
        internalReply: z.string().optional(),
        externalReply: z.string().optional(),
        start: z.string().nullable().optional(),
        end: z.string().nullable().optional(),
      }),
      req.body,
    );
    const m = mail(req.user.id, req.params.accountId);
    if (!m.setOutOfOffice) throw new BadRequestError('Abwesenheitsnotiz wird nicht unterstützt');
    await m.setOutOfOffice(body);
    return { ok: true };
  });

  /* ───────────── Posteingangsregeln im Postfach (Exchange) ───────────── */

  type RuleBoxParams = { Params: { accountId: string; mailbox: string } };
  type RuleParams = { Params: { accountId: string; mailbox: string; ruleId: string } };

  const rulesOf = (userId: string, accountId: string) => {
    const m = mail(userId, accountId);
    if (!m.listServerRules || !m.saveServerRule || !m.setServerRuleEnabled || !m.reorderServerRules || !m.deleteServerRule)
      throw new BadRequestError('Postfachregeln werden für dieses Konto nicht unterstützt');
    return m as Required<Pick<MailProvider, 'listServerRules' | 'saveServerRule' | 'setServerRuleEnabled' | 'reorderServerRules' | 'deleteServerRule'>>;
  };

  app.get<AccParams>('/api/mail/accounts/:accountId/server-rules', async (req) => rulesOf(req.user.id, req.params.accountId).listServerRules());

  app.post<RuleBoxParams>('/api/mail/accounts/:accountId/server-rules/:mailbox', async (req) =>
    rulesOf(req.user.id, req.params.accountId).saveServerRule(req.params.mailbox, null, parse(serverRuleSchema, req.body)),
  );

  app.put<RuleParams>('/api/mail/accounts/:accountId/server-rules/:mailbox/:ruleId', async (req) =>
    rulesOf(req.user.id, req.params.accountId).saveServerRule(req.params.mailbox, req.params.ruleId, parse(serverRuleSchema, req.body)),
  );

  app.patch<RuleParams>('/api/mail/accounts/:accountId/server-rules/:mailbox/:ruleId', async (req) => {
    const body = parse(z.object({ enabled: z.boolean() }), req.body);
    await rulesOf(req.user.id, req.params.accountId).setServerRuleEnabled(req.params.mailbox, req.params.ruleId, body.enabled);
    return { ok: true };
  });

  app.post<RuleBoxParams>('/api/mail/accounts/:accountId/server-rules/:mailbox/reorder', async (req) => {
    const body = parse(z.object({ ids: z.array(z.string().min(1).max(1000)).max(500) }), req.body);
    await rulesOf(req.user.id, req.params.accountId).reorderServerRules(req.params.mailbox, body.ids);
    return { ok: true };
  });

  app.delete<RuleParams>('/api/mail/accounts/:accountId/server-rules/:mailbox/:ruleId', async (req) => {
    await rulesOf(req.user.id, req.params.accountId).deleteServerRule(req.params.mailbox, req.params.ruleId);
    return { ok: true };
  });
}
