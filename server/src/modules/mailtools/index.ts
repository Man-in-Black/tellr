/**
 * Mail-Werkzeuge – anbieterunabhängig (Microsoft, Gmail, IMAP), Zustand in der Tellr-Datenbank:
 *
 *  - Wiedervorlage: Nachrichten/Unterhaltungen bis zu einem Zeitpunkt ausblenden (Hook `messageList`),
 *    bei Fälligkeit als ungelesen markieren, Ereignis `mail.snooze` + Web Push
 *  - Nachfassen: nach dem Versand (Hook `afterSend`, Option `followUp`) bzw. nachträglich an einer gesendeten
 *    Mail; Antworten erkennt der Hook `newMail`, sonst Ereignis `mail.followup` + Web Push (+ Tellr-Aufgabe)
 *  - Mailregeln: Bedingungen/Aktionen je Benutzer, ausgeführt im Hook `newMail` (nur einreihen, nicht blockieren)
 *  - Newsletter-Aufräumer: Absender mit List-Unsubscribe gruppieren, abbestellen (RFC 8058 One-Click über
 *    safe-fetch, sonst mailto über das Konto, sonst Link)
 *
 * Abschalten: TELLR_DISABLED_MODULES=mailtools
 */
import { z } from 'zod';
import type {
  EmailAddress,
  FlagUpdate,
  FollowUp,
  MailRuleAction,
  MailRuleApplyResult,
  MessageSummary,
  NewsletterScan,
  NewsletterSender,
  SnoozedItem,
  TaskInput,
  TaskList,
  UnsubscribeResult,
} from '@tellr/shared';
import type { FastifyRequest } from 'fastify';
import { audit } from '../../core/audit.js';
import { runInBackground } from '../../core/background.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { moveFolderRefs } from '../../core/folder-refs.js';
import { byNet } from '../../core/ip.js';
import { defineModule, type AccountRecord, type ModuleContext } from '../../core/module.js';
import type { MailProvider, TasksProvider } from '../../core/providers.js';
import { fetchOwner, safeFetch } from '../../core/safe-fetch.js';
import { parse } from '../../routes/util.js';
import { LOCAL_TASKS_SOURCE_ID } from '../localtasks/index.js';
import { pushStore } from '../notifications/push.js';
import { followupStore, isReply, LOCATE_DELAYS_MS, toFollowUp, type FollowUpRow, type TaskLink } from './followup.js';
import { newsletterStore, parseListUnsubscribe, parseMailto, PROBE_MAX_AGE_MS, unsubscribeMail, unsubscribeTarget } from './newsletter.js';
import { evaluate, ruleInputSchema, rulesConfigSection, rulesStore } from './rules.js';
import { snoozeStore } from './snooze.js';
import { lower, messageUrl, migrations, normSubject, parseJson } from './store.js';

let ctxRef: ModuleContext | null = null;
let timer: NodeJS.Timeout | null = null;
let pruneTimer: NodeJS.Timeout | null = null;
let ticking = false;

const MAX_FUTURE_MS = 366 * 86_400_000;
/** Newsletter-Suche: höchstens so viele Nachrichten je Konto bzw. Header-Prüfungen je Durchlauf */
const SCAN_MAX_MESSAGES = 1500;
const SCAN_MAX_PROBES = 40;
const scanning = new Set<string>();

/** Je Benutzer begrenzt (Abbestellen sendet Mails bzw. ruft fremde Server auf) */
const unsubscribeRateLimit = {
  rateLimit: { max: 30, timeWindow: '1 minute', keyGenerator: (req: FastifyRequest) => (req.user?.id ? `unsub:${req.user.id}` : byNet(req)) },
};

const log = () => ctxRef!.log.child({ module: 'mailtools' });

/** Konto aus dem Netz der Anfrage erreichbar? (Admin → Module) */
const reachable = (ctx: ModuleContext, accountId: string) => {
  const acc = ctx.accounts.findById(accountId);
  return !acc || ctx.accounts.allowed(acc);
};

/** Konto des Benutzers mit Mail – sonst null (gelöscht, deaktiviert, fremd) */
function mailOf(userId: string, accountId: string): { acc: AccountRecord; mail: MailProvider } | null {
  const ctx = ctxRef!;
  const acc = ctx.accounts.findById(accountId);
  if (!acc || acc.userId !== userId || !acc.enabled) return null;
  try {
    const mail = ctx.accounts.providersFor(acc).mail;
    return mail ? { acc, mail } : null;
  } catch {
    return null;
  }
}

function mutated(userId: string, accountId: string, folderId: string, ids: string[], action: 'flags' | 'move', extra: { flags?: FlagUpdate; targetFolderId?: string }) {
  ctxRef!.bus.internal.emit('mail.mutated', { userId, accountId, folderId, ids, action, ...extra });
}

async function push(userId: string, payload: Parameters<typeof pushStore.send>[1]) {
  try {
    if (pushStore.hasSubscriptions(userId)) await pushStore.send(userId, payload);
  } catch (err) {
    log().debug({ err }, 'Web Push fehlgeschlagen');
  }
}

/** Zeitpunkt prüfen: gültig, nicht (deutlich) in der Vergangenheit, höchstens ein Jahr voraus */
function futureIso(value: string, what: string): string {
  const t = new Date(value).getTime();
  if (Number.isNaN(t)) throw new BadRequestError(`${what}: ungültiger Zeitpunkt`);
  if (t < Date.now() - 60_000) throw new BadRequestError(`${what}: Zeitpunkt liegt in der Vergangenheit`);
  if (t > Date.now() + MAX_FUTURE_MS) throw new BadRequestError(`${what}: höchstens ein Jahr im Voraus`);
  return new Date(t).toISOString();
}

/* ═════════════════════════════ Tellr-Aufgaben ═════════════════════════════ */

type LocalTasksProvider = TasksProvider & { specialList?: (kind: 'mail') => TaskList };

function localTasks(userId: string): LocalTasksProvider | null {
  const src = ctxRef!.hooks.taskSources.find((s) => s.id === LOCAL_TASKS_SOURCE_ID);
  if (!src || !src.available(userId)) return null;
  return src.provider(userId) as LocalTasksProvider;
}

/** Aufgabe in der Spezial-Liste „E-Mail“ (wird bei Bedarf angelegt) */
async function createMailTask(userId: string, input: TaskInput): Promise<TaskLink | null> {
  const p = localTasks(userId);
  if (!p) return null;
  const list = p.specialList ? p.specialList('mail') : (await p.listTaskLists())[0];
  if (!list) return null;
  const task = await p.createTask(list.id, input);
  return { listId: list.id, taskId: task.id };
}

async function completeTask(userId: string, link: TaskLink | null) {
  if (!link) return;
  try {
    await localTasks(userId)?.updateTask(link.listId, link.taskId, { completed: true });
  } catch {
    /* Aufgabe inzwischen gelöscht */
  }
}

/* ═════════════════════════════ Wiedervorlage ═════════════════════════════ */

/** Gruppe fällig stellen: neueste Nachricht als ungelesen markieren (falls möglich) */
async function wakeGroup(userId: string, groupId: string): Promise<SnoozedItem | null> {
  const rows = snoozeStore.groupRows(userId, groupId);
  if (!rows.length || !snoozeStore.claim(groupId)) return null;
  const now = new Date().toISOString();
  const item = snoozeStore.toItems(rows.map((r) => ({ ...r, status: 'woken' as const, woken_at: now })))[0]!;
  const target = mailOf(userId, item.accountId);
  if (target) {
    try {
      await runInBackground(() => target.mail.updateFlags(item.folderId, [item.id], { seen: false }));
      mutated(userId, item.accountId, item.folderId, [item.id], 'flags', { flags: { seen: false } });
    } catch (err) {
      // Nachricht verschoben/gelöscht oder Anbieter kann es nicht – die Wiedervorlage gilt trotzdem
      log().debug({ err, accountId: item.accountId }, 'Wiedervorlage: als ungelesen markieren nicht möglich');
    }
  }
  ctxRef!.bus.publish(userId, { type: 'mail.changed', accountId: item.accountId });
  return item;
}

async function announceWoken(userId: string, items: SnoozedItem[]) {
  if (!items.length) return;
  ctxRef!.bus.publish(userId, { type: 'mail.snooze', woken: items });
  const first = items[0]!;
  await push(userId, {
    title: items.length > 1 ? `${items.length} Wiedervorlagen` : `Wiedervorlage: ${first.from?.name || first.from?.address || 'E-Mail'}`,
    body: items.length > 1 ? items.slice(0, 3).map((i) => `• ${i.subject || '(ohne Betreff)'}`).join('\n') : first.subject || '(ohne Betreff)',
    url: items.length > 1 ? '/mail/snoozed' : messageUrl(first.accountId, first.folderId, first.id),
    tag: `snooze-${first.groupId}`,
  });
}

async function wakeDueSnoozes() {
  const due = snoozeStore.dueGroups(new Date().toISOString(), 100);
  const byUser = new Map<string, SnoozedItem[]>();
  for (const g of due) {
    try {
      const item = await wakeGroup(g.user_id, g.group_id);
      if (item) byUser.set(g.user_id, [...(byUser.get(g.user_id) ?? []), item]);
    } catch (err) {
      log().warn({ err }, 'Wiedervorlage fehlgeschlagen');
    }
  }
  for (const [userId, items] of byUser) await announceWoken(userId, items);
}

/* ═════════════════════════════ Nachfassen ═════════════════════════════ */

function resolveFollowUpDue(fu: { days?: number; at?: string }): string | null {
  if (fu.at) {
    const t = new Date(fu.at).getTime();
    if (!Number.isNaN(t) && t > Date.now() && t < Date.now() + MAX_FUTURE_MS) return new Date(t).toISOString();
  }
  if (fu.days && Number.isInteger(fu.days) && fu.days >= 1 && fu.days <= 365) return new Date(Date.now() + fu.days * 86_400_000).toISOString();
  return null;
}

/** Gesendete Nachricht im Ordner „Gesendet“ finden (Thread-ID, Message-ID für die Antworterkennung) */
async function locateSent(f: FollowUpRow) {
  const target = mailOf(f.user_id, f.account_id);
  if (!target) return followupStore.locateFailed(f.id);
  const { mail } = target;
  const sent = await mail.getSpecialFolderId('sent');
  if (!sent) return followupStore.locateFailed(f.id);
  const page = await mail.listMessages({ folderId: sent, limit: 30 });
  const recipients = new Set(parseJson<EmailAddress[]>(f.recipients_json, []).map((a) => lower(a.address)));
  const subject = normSubject(f.subject);
  const since = Date.parse(f.sent_at) - 10 * 60_000;
  const hit = page.items
    .filter(
      (m) =>
        normSubject(m.subject) === subject &&
        Date.parse(m.date) >= since &&
        [...(m.to ?? []), ...(m.cc ?? [])].some((a) => recipients.has(lower(a.address))),
    )
    .sort((a, b) => a.date.localeCompare(b.date))[0];
  if (!hit) return followupStore.locateFailed(f.id);
  const folderId = hit.folderId || sent;
  let header = hit.messageIdHeader;
  if (!header) header = await mail.getMessage(folderId, hit.id).then((d) => d.messageIdHeader, () => undefined);
  followupStore.located(f.id, { folderId, messageId: hit.id, messageIdHeader: header, threadId: hit.threadId });
}

/** Vor dem Fälligstellen: Antwort in der Unterhaltung (falls der Anbieter Unterhaltungen laden kann)? */
async function replyInThread(f: FollowUpRow): Promise<boolean> {
  if (!f.message_id || !f.folder_id) return false;
  const target = mailOf(f.user_id, f.account_id);
  if (!target?.mail.getThread) return false;
  const items = await target.mail.getThread({
    folderId: f.folder_id,
    messageId: f.message_id,
    threadId: f.thread_id ?? undefined,
    messageIds: f.message_id_header ? [f.message_id_header] : undefined,
  });
  const own = new Set((await target.mail.listIdentities().catch(() => [])).map((i) => lower(i.address)));
  own.add(lower(target.acc.email));
  return items.some((m) => !!m.from?.address && !own.has(lower(m.from.address)) && m.date > f.sent_at);
}

async function processFollowUps() {
  // 1. Gesendete Nachrichten zuordnen
  const now = Date.now();
  for (const f of followupStore.toLocate(30)) {
    const wait = LOCATE_DELAYS_MS[f.locate_attempts] ?? Infinity;
    if (now - Date.parse(f.created_at.endsWith('Z') ? f.created_at : `${f.created_at}Z`) < wait) continue;
    try {
      await fetchOwner.run(f.user_id, () => runInBackground(() => locateSent(f)));
    } catch (err) {
      followupStore.locateFailed(f.id);
      log().debug({ err }, 'Nachfassen: gesendete Nachricht nicht gefunden');
    }
  }

  // 2. Fällige ohne Antwort melden
  const byUser = new Map<string, FollowUp[]>();
  for (const f of followupStore.due(new Date().toISOString(), 50)) {
    try {
      if (await fetchOwner.run(f.user_id, () => runInBackground(() => replyInThread(f))).catch(() => false)) {
        followupStore.markDone(f.id, 'reply');
        ctxRef!.bus.publish(f.user_id, { type: 'mail.followup' });
        continue;
      }
      if (!followupStore.markDue(f.id)) continue;
      if (f.create_task) {
        const to = parseJson<EmailAddress[]>(f.recipients_json, []);
        const link = await createMailTask(f.user_id, {
          title: `Nachfassen: ${f.subject || '(ohne Betreff)'}`,
          notes: `Keine Antwort von ${to.map((a) => a.name || a.address).join(', ') || 'den Empfängern'} seit ${new Date(f.sent_at).toLocaleString('de-DE')}.`,
          due: new Date().toISOString().slice(0, 10),
          ...(f.folder_id && f.message_id ? { mailRef: { accountId: f.account_id, folderId: f.folder_id, messageId: f.message_id, subject: f.subject } } : {}),
        }).catch((err) => {
          log().warn({ err }, 'Nachfassen: Aufgabe konnte nicht angelegt werden');
          return null;
        });
        if (link) followupStore.setTask(f.id, link);
      }
      const fresh = followupStore.get(f.user_id, f.id);
      if (fresh) byUser.set(f.user_id, [...(byUser.get(f.user_id) ?? []), toFollowUp(fresh)]);
    } catch (err) {
      log().warn({ err }, 'Nachfassen fehlgeschlagen');
    }
  }
  for (const [userId, items] of byUser) {
    ctxRef!.bus.publish(userId, { type: 'mail.followup', due: items });
    const first = items[0]!;
    await push(userId, {
      title: items.length > 1 ? `${items.length} Mails ohne Antwort` : 'Keine Antwort erhalten',
      body:
        items.length > 1
          ? items.slice(0, 3).map((i) => `• ${i.subject || '(ohne Betreff)'}`).join('\n')
          : `${first.subject || '(ohne Betreff)'} – an ${first.to.map((a) => a.name || a.address).join(', ')}`,
      url: '/mail/snoozed',
      tag: `followup-${first.id}`,
    });
  }
}

/** Neue Mails: Antworten auf gemerkte Nachrichten erledigen die Erinnerung */
function matchFollowUpReplies(userId: string, accountId: string, messages: MessageSummary[]) {
  const open = followupStore.open(userId, accountId);
  if (!open.length) return;
  const own = ctxRef!.accounts.findById(accountId)?.email;
  let changed = false;
  for (const f of open) {
    if (!messages.some((m) => isReply(f, m, own))) continue;
    if (!followupStore.markDone(f.id, 'reply')) continue;
    changed = true;
    void completeTask(userId, parseJson<TaskLink | null>(f.task_json, null));
  }
  if (changed) ctxRef!.bus.publish(userId, { type: 'mail.followup' });
}

/* ═════════════════════════════ Regeln ═════════════════════════════ */

interface RuleJob {
  userId: string;
  accountId: string;
  folderId: string;
  message: MessageSummary;
  actions: MailRuleAction[];
}

const MAX_RULE_QUEUE = 5000;
const ruleQueue: RuleJob[] = [];
let ruleRunning = false;

/** Aktionen einer Regel an einer Nachricht ausführen (gelesen/markieren vor dem Verschieben – danach ändert sich die ID) */
async function executeActions(job: RuleJob): Promise<void> {
  const target = mailOf(job.userId, job.accountId);
  if (!target) return;
  const { mail } = target;
  const m = job.message;
  const folderId = m.folderId || job.folderId;
  const has = (t: MailRuleAction['type']) => job.actions.some((a) => a.type === t);
  let changed = false;

  const flags: FlagUpdate = {};
  if (has('markRead') && !m.seen) flags.seen = true;
  if (has('flag') && !m.flagged) flags.flagged = true;
  if (Object.keys(flags).length) {
    await mail.updateFlags(folderId, [m.id], flags);
    mutated(job.userId, job.accountId, folderId, [m.id], 'flags', { flags });
    changed = true;
  }
  if (has('task')) {
    const from = m.from ? (m.from.name ? `${m.from.name} <${m.from.address}>` : m.from.address) : undefined;
    await createMailTask(job.userId, {
      title: m.subject || '(ohne Betreff)',
      notes: from ? `Von: ${from}` : undefined,
      mailRef: { accountId: job.accountId, folderId, messageId: m.id, subject: m.subject, from: m.from?.address },
    });
  }
  const move = job.actions.find((a): a is Extract<MailRuleAction, { type: 'move' }> => a.type === 'move' && a.accountId === job.accountId);
  if (move && move.folderId !== folderId) {
    await mail.move(folderId, [m.id], move.folderId);
    mutated(job.userId, job.accountId, folderId, [m.id], 'move', { targetFolderId: move.folderId });
    changed = true;
  }
  if (changed) ctxRef!.bus.publish(job.userId, { type: 'mail.changed', accountId: job.accountId });
}

async function drainRules() {
  if (ruleRunning) return;
  ruleRunning = true;
  try {
    for (let job = ruleQueue.shift(); job; job = ruleQueue.shift()) {
      const j = job;
      try {
        await fetchOwner.run(j.userId, () => runInBackground(() => executeActions(j)));
      } catch (err) {
        log().warn({ err, accountId: j.accountId }, 'Mailregel: Aktion fehlgeschlagen');
      }
    }
  } finally {
    ruleRunning = false;
  }
}

/** Nur Aktionen, die an der Nachricht etwas tun (Benachrichtigung steuert der Hook selbst) */
const workActions = (actions: MailRuleAction[]) => actions.filter((a) => a.type !== 'notify' && a.type !== 'silence');

/* ═════════════════════════════ Schemas ═════════════════════════════ */

const addrSchema = z.object({ name: z.string().max(500).optional(), address: z.string().trim().min(1).max(320) });

const snoozeTargetSchema = z.object({
  accountId: z.string().min(1).max(200),
  folderId: z.string().min(1).max(2000),
  id: z.string().min(1).max(2000),
  messageIdHeader: z.string().max(1000).optional(),
  threadId: z.string().max(1000).optional(),
  subject: z.string().max(5000).optional(),
  from: addrSchema.optional(),
  date: z.string().max(40).optional(),
});

const followUpForMessageSchema = z.object({
  accountId: z.string().min(1).max(200),
  folderId: z.string().min(1).max(2000),
  id: z.string().min(1).max(2000),
  messageIdHeader: z.string().max(1000).optional(),
  threadId: z.string().max(1000).optional(),
  subject: z.string().max(5000).optional(),
  to: z.array(addrSchema).max(500).optional(),
  cc: z.array(addrSchema).max(500).optional(),
  date: z.string().max(40).optional(),
  dueAt: z.string().max(40),
  task: z.boolean().optional(),
});

/* ═════════════════════════════ Modul ═════════════════════════════ */

export default defineModule({
  id: 'mailtools',
  name: 'Mail-Werkzeuge',
  description: 'Wiedervorlage, Nachfassen bei ausbleibender Antwort, Mailregeln und Newsletter-Aufräumer',
  features: ['mailtools'],
  migrations,
  configSections: [rulesConfigSection],

  init(ctx) {
    ctxRef = ctx;

    ctx.hooks.messageList.push((c, items) => {
      const infos = snoozeStore.lookup(c.userId, items, c);
      if (!infos.some(Boolean)) return items;
      // In Ordnerlisten und im gemeinsamen Posteingang bis zur Fälligkeit ausblenden; Suche/Unterhaltung zeigen sie gekennzeichnet
      const hide = c.kind === 'folder' || c.kind === 'unified';
      const out: MessageSummary[] = [];
      items.forEach((m, i) => {
        const s = infos[i];
        if (!s) out.push(m);
        else if (!(hide && s.state === 'pending')) out.push({ ...m, snooze: s });
      });
      return out;
    });

    ctx.hooks.newMail.push(({ userId, accountId, folderId, messages, notify }) => {
      try {
        matchFollowUpReplies(userId, accountId, messages);
      } catch (err) {
        log().warn({ err }, 'Nachfassen: Antworterkennung fehlgeschlagen');
      }
      try {
        // Neue Nachricht in einer wiedervorgelegten Unterhaltung weckt sie vorzeitig (wie bei Gmail)
        const threads = [...new Set(messages.map((m) => m.threadId).filter((t): t is string => !!t))];
        const groups = snoozeStore.pendingGroupsForThreads(userId, accountId, threads);
        if (groups.length)
          void Promise.all(groups.map((g) => wakeGroup(userId, g))).then((items) => announceWoken(userId, items.filter((i): i is SnoozedItem => !!i)));
      } catch (err) {
        log().warn({ err }, 'Wiedervorlage: Prüfung neuer Mails fehlgeschlagen');
      }
      const rules = rulesStore.active(userId);
      if (!rules.length) return;
      for (const m of messages) {
        const { actions } = evaluate(rules, m, accountId);
        if (!actions.length) continue;
        if (actions.some((a) => a.type === 'notify')) notify?.force(m.id);
        else if (actions.some((a) => a.type === 'silence')) notify?.suppress(m.id);
        const work = workActions(actions);
        if (!work.length) continue;
        if (ruleQueue.length >= MAX_RULE_QUEUE) {
          log().warn('Mailregeln: Warteschlange voll – Aktionen verworfen');
          break;
        }
        ruleQueue.push({ userId, accountId, folderId, message: m, actions: work });
      }
      // Nur einreihen – der newMail-Hook darf die Benachrichtigung nicht aufhalten
      void drainRules();
    });

    ctx.hooks.afterSend.push(({ userId, accountId, message }) => {
      const fu = message.followUp;
      if (!fu) return;
      const dueAt = resolveFollowUpDue(fu);
      if (!dueAt) return;
      followupStore.create(userId, {
        accountId,
        subject: message.subject ?? '',
        recipients: [...(message.to ?? []), ...(message.cc ?? []), ...(message.bcc ?? [])],
        sentAt: new Date().toISOString(),
        dueAt,
        task: !!fu.task,
        refHeader: message.inReplyTo,
      });
      ctx.bus.publish(userId, { type: 'mail.followup' });
    });

    ctx.bus.internal.on('mail.mutated', (m) => {
      if (m.action === 'delete') snoozeStore.removeMessages(m.userId, m.accountId, m.folderId, m.ids);
    });

    ctx.bus.internal.on('mail.folders.moved', (m) => {
      try {
        moveFolderRefs(['mail_snoozes', 'mail_followups'], m);
        rulesStore.moveFolders(m);
      } catch (err) {
        log().warn({ err }, 'Mail-Werkzeuge: Verweise auf verschobenen Ordner nicht angepasst');
      }
    });

    ctx.bus.internal.on('account.deleted', (acc) => {
      snoozeStore.removeAccount(acc.id);
      followupStore.removeAccount(acc.id);
      newsletterStore.removeAccount(acc.id);
      rulesStore.invalidate(acc.userId);
    });

    const tick = async () => {
      if (ticking) return;
      ticking = true;
      try {
        await wakeDueSnoozes();
        await processFollowUps();
      } catch (err) {
        log().warn({ err }, 'Mail-Werkzeuge: Hintergrundlauf fehlgeschlagen');
      } finally {
        ticking = false;
      }
    };
    setTimeout(() => void tick(), 10_000).unref();
    timer = setInterval(() => void tick(), 30_000);
    timer.unref();

    const prune = () => {
      try {
        snoozeStore.prune();
        followupStore.prune();
      } catch (err) {
        log().warn({ err }, 'Mail-Werkzeuge: Aufräumen fehlgeschlagen');
      }
    };
    pruneTimer = setInterval(prune, 6 * 3600_000);
    pruneTimer.unref();
  },

  shutdown() {
    if (timer) clearInterval(timer);
    if (pruneTimer) clearInterval(pruneTimer);
  },

  routes(app, ctx) {
    const ownAccount = (userId: string, accountId: string) => ctx.accounts.require(userId, accountId, 'mail');

    /* ───────────── Wiedervorlage ───────────── */

    app.get('/snoozes', async (req): Promise<SnoozedItem[]> => snoozeStore.list(req.user.id).filter((x) => reachable(ctx, x.accountId)));

    app.post('/snoozes', async (req) => {
      const body = parse(z.object({ targets: z.array(snoozeTargetSchema).min(1).max(200), until: z.string().max(40) }), req.body);
      const until = futureIso(body.until, 'Wiedervorlage');
      const accounts = [...new Set(body.targets.map((t) => t.accountId))];
      for (const a of accounts) ownAccount(req.user.id, a);
      const groupId = snoozeStore.add(req.user.id, body.targets, until);
      ctx.bus.publish(req.user.id, { type: 'mail.snooze' });
      for (const a of accounts) ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId: a });
      return { groupId, until };
    });

    app.patch<{ Params: { groupId: string } }>('/snoozes/:groupId', async (req) => {
      const body = parse(z.object({ until: z.string().max(40) }), req.body);
      const until = futureIso(body.until, 'Wiedervorlage');
      const rows = snoozeStore.groupRows(req.user.id, req.params.groupId);
      if (!rows.length || !snoozeStore.reschedule(req.user.id, req.params.groupId, until)) throw new NotFoundError('Wiedervorlage');
      ctx.bus.publish(req.user.id, { type: 'mail.snooze' });
      for (const a of new Set(rows.map((r) => r.account_id))) ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId: a });
      return { ok: true, until };
    });

    /** Aufheben: Nachricht erscheint sofort wieder in der Liste */
    app.delete<{ Params: { groupId: string } }>('/snoozes/:groupId', async (req) => {
      const rows = snoozeStore.groupRows(req.user.id, req.params.groupId);
      if (!rows.length) throw new NotFoundError('Wiedervorlage');
      snoozeStore.remove(req.user.id, req.params.groupId);
      ctx.bus.publish(req.user.id, { type: 'mail.snooze' });
      for (const a of new Set(rows.map((r) => r.account_id))) ctx.bus.publish(req.user.id, { type: 'mail.changed', accountId: a });
      return { ok: true };
    });

    /* ───────────── Nachfassen ───────────── */

    app.get('/followups', async (req): Promise<FollowUp[]> => followupStore.list(req.user.id).filter((x) => reachable(ctx, x.accountId)));

    /** Nachträglich an einer gesendeten Nachricht setzen */
    app.post('/followups', async (req): Promise<FollowUp> => {
      const body = parse(followUpForMessageSchema, req.body);
      const acc = ctx.accounts.get(req.user.id, body.accountId);
      ownAccount(req.user.id, body.accountId);
      const dueAt = futureIso(body.dueAt, 'Erinnerung');
      const own = lower(acc.email);
      const recipients = [...(body.to ?? []), ...(body.cc ?? [])].filter((a) => lower(a.address) !== own);
      if (!recipients.length) throw new BadRequestError('Die Nachricht hat keine Empfänger, von denen eine Antwort kommen könnte');
      const fu = followupStore.create(req.user.id, {
        accountId: body.accountId,
        subject: body.subject ?? '',
        recipients,
        sentAt: body.date && !Number.isNaN(Date.parse(body.date)) ? new Date(body.date).toISOString() : new Date().toISOString(),
        dueAt,
        task: !!body.task,
        folderId: body.folderId,
        messageId: body.id,
        messageIdHeader: body.messageIdHeader,
        threadId: body.threadId,
      });
      ctx.bus.publish(req.user.id, { type: 'mail.followup' });
      return fu;
    });

    app.patch<{ Params: { id: string } }>('/followups/:id', async (req) => {
      const body = parse(z.object({ dueAt: z.string().max(40).optional(), task: z.boolean().optional() }), req.body);
      const fu = followupStore.update(req.user.id, req.params.id, { dueAt: body.dueAt ? futureIso(body.dueAt, 'Erinnerung') : undefined, task: body.task });
      if (!fu) throw new NotFoundError('Erinnerung');
      ctx.bus.publish(req.user.id, { type: 'mail.followup' });
      return fu;
    });

    /** Erledigt (z. B. Antwort kam auf anderem Weg); eine angelegte Aufgabe wird mit abgehakt */
    app.post<{ Params: { id: string } }>('/followups/:id/done', async (req) => {
      const row = followupStore.get(req.user.id, req.params.id);
      if (!row) throw new NotFoundError('Erinnerung');
      followupStore.markDone(row.id, 'manual');
      await completeTask(req.user.id, parseJson<TaskLink | null>(row.task_json, null));
      ctx.bus.publish(req.user.id, { type: 'mail.followup' });
      return { ok: true };
    });

    app.delete<{ Params: { id: string } }>('/followups/:id', async (req) => {
      if (!followupStore.remove(req.user.id, req.params.id)) throw new NotFoundError('Erinnerung');
      ctx.bus.publish(req.user.id, { type: 'mail.followup' });
      return { ok: true };
    });

    /* ───────────── Regeln ───────────── */

    /** Konten in Bedingungen und Verschiebe-Aktionen müssen dem Benutzer gehören */
    const checkRuleAccounts = (userId: string, input: z.infer<typeof ruleInputSchema>) => {
      if (input.accountId) ownAccount(userId, input.accountId);
      for (const c of input.conditions) if (c.field === 'account' && c.value) ctx.accounts.get(userId, c.value);
      for (const a of input.actions) if (a.type === 'move') ownAccount(userId, a.accountId);
    };

    app.get('/rules', async (req) => rulesStore.list(req.user.id));

    app.post('/rules', async (req) => {
      const input = parse(ruleInputSchema, req.body);
      checkRuleAccounts(req.user.id, input);
      return rulesStore.create(req.user.id, input);
    });

    app.put<{ Params: { id: string } }>('/rules/:id', async (req) => {
      const input = parse(ruleInputSchema, req.body);
      checkRuleAccounts(req.user.id, input);
      return rulesStore.update(req.user.id, req.params.id, input);
    });

    app.patch<{ Params: { id: string } }>('/rules/:id', async (req) => {
      const body = parse(z.object({ enabled: z.boolean() }), req.body);
      return rulesStore.setEnabled(req.user.id, req.params.id, body.enabled);
    });

    app.delete<{ Params: { id: string } }>('/rules/:id', async (req) => {
      rulesStore.get(req.user.id, req.params.id);
      rulesStore.remove(req.user.id, req.params.id);
      return { ok: true };
    });

    app.post('/rules/reorder', async (req) => {
      const body = parse(z.object({ ids: z.array(z.string().max(100)).max(500) }), req.body);
      rulesStore.reorder(req.user.id, body.ids);
      return rulesStore.list(req.user.id);
    });

    /** Regeln (alle aktiven bzw. eine) jetzt auf die neuesten Nachrichten im Posteingang anwenden */
    app.post('/rules/apply', async (req): Promise<MailRuleApplyResult> => {
      const body = parse(z.object({ ruleId: z.string().max(100).optional(), limit: z.number().int().min(1).max(500).default(100) }), req.body ?? {});
      const rules = body.ruleId ? [rulesStore.get(req.user.id, body.ruleId)] : rulesStore.active(req.user.id);
      const result: MailRuleApplyResult = { checked: 0, matched: 0, errors: 0 };
      if (!rules.length) return result;
      for (const acc of ctx.accounts.withCapability(req.user.id, 'mail')) {
        try {
          const mail = ctx.accounts.providersFor(acc).mail!;
          const inbox = await mail.getSpecialFolderId('inbox');
          if (!inbox) continue;
          const page = await mail.listMessages({ folderId: inbox, limit: body.limit });
          for (const m of page.items) {
            result.checked++;
            const work = workActions(evaluate(rules, m, acc.id).actions);
            if (!work.length) continue;
            result.matched++;
            try {
              await executeActions({ userId: req.user.id, accountId: acc.id, folderId: inbox, message: { ...m, accountId: acc.id }, actions: work });
            } catch (err) {
              result.errors++;
              req.log.warn({ err, accountId: acc.id }, 'Mailregel: Aktion fehlgeschlagen');
            }
          }
        } catch (err) {
          result.errors++;
          req.log.warn({ err, accountId: acc.id }, 'Mailregeln: Posteingang nicht lesbar');
        }
      }
      return result;
    });

    /* ───────────── Newsletter ───────────── */

    app.get<{ Querystring: { weeks?: string; accountId?: string; accounts?: string } }>('/newsletter', async (req): Promise<NewsletterScan> => {
      const weeks = Math.min(26, Math.max(1, Number(req.query.weeks) || 6));
      const userId = req.user.id;
      if (scanning.has(userId)) throw new AppError(429, 'scan_running', 'Die Suche läuft bereits – bitte einen Moment warten');
      scanning.add(userId);
      try {
        const since = new Date(Date.now() - weeks * 7 * 86_400_000).toISOString();
        // Auswahl: accounts=id1,id2 (bzw. älter accountId=id); leer = alle Mail-Konten
        const wanted = new Set([...String(req.query.accounts ?? '').split(','), String(req.query.accountId ?? '')].map((s) => s.trim()).filter(Boolean).slice(0, 50));
        const accs = ctx.accounts.withCapability(userId, 'mail').filter((a) => !wanted.size || wanted.has(a.id));
        const known = newsletterStore.all(userId);
        const errors: NewsletterScan['errors'] = [];
        type Group = { accountId: string; address: string; name?: string; count: number; lastDate: string; refs: { folderId: string; id: string }[]; mail: MailProvider };
        const groups = new Map<string, Group>();
        let scanned = 0;
        for (const acc of accs) {
          try {
            const mail = ctx.accounts.providersFor(acc).mail!;
            const inbox = await mail.getSpecialFolderId('inbox');
            if (!inbox) continue;
            const own = new Set((await mail.listIdentities().catch(() => [])).map((i) => lower(i.address)));
            own.add(lower(acc.email));
            let cursor: string | undefined;
            let n = 0;
            outer: for (let page = 0; page < 30 && n < SCAN_MAX_MESSAGES; page++) {
              const res = await mail.listMessages({ folderId: inbox, cursor, limit: 100 });
              for (const m of res.items) {
                if (m.date < since) break outer;
                n++;
                const address = lower(m.from?.address);
                if (!address || own.has(address)) continue;
                const key = `${acc.id}\u0000${address}`;
                const g = groups.get(key) ?? { accountId: acc.id, address, name: m.from?.name, count: 0, lastDate: m.date, refs: [], mail };
                g.count++;
                if (m.date > g.lastDate) g.lastDate = m.date;
                if (g.refs.length < 500) g.refs.push({ folderId: m.folderId || inbox, id: m.id });
                groups.set(key, g);
              }
              if (!res.nextCursor) break;
              cursor = res.nextCursor;
            }
            scanned += n;
          } catch (err) {
            errors.push({ accountId: acc.id, message: (err as Error).message });
          }
        }

        // Header je Absender prüfen (neueste Nachricht) – zwischengespeicherte Ergebnisse wiederverwenden
        const fresh = (key: string) => {
          const k = known.get(key);
          return !!k?.checked_at && Date.now() - Date.parse(k.checked_at) < PROBE_MAX_AGE_MS;
        };
        const toProbe = [...groups.entries()]
          .filter(([key]) => !fresh(key))
          .sort((a, b) => b[1].count - a[1].count)
          .slice(0, SCAN_MAX_PROBES);
        const queue = [...toProbe];
        const worker = async () => {
          for (let next = queue.shift(); next; next = queue.shift()) {
            const [key, g] = next;
            const ref = g.refs[0]!;
            try {
              const d = await g.mail.getMessage(ref.folderId, ref.id);
              const header = d.listUnsubscribe ?? d.headers?.['list-unsubscribe'] ?? null;
              const parsed = parseListUnsubscribe(header, d.headers?.['list-unsubscribe-post']);
              newsletterStore.saveProbe(userId, g.accountId, g.address, g.name, parsed ? header : null, !!parsed?.oneClick);
              known.set(key, newsletterStore.get(userId, g.accountId, g.address)!);
            } catch {
              /* Nachricht nicht lesbar – beim nächsten Mal erneut */
            }
          }
        };
        await Promise.all(Array.from({ length: 4 }, worker));
        newsletterStore.trim(userId);

        const senders: NewsletterSender[] = [];
        for (const [key, g] of groups) {
          const k = known.get(key);
          const parsedUnsub = k?.list_unsubscribe ? parseListUnsubscribe(k.list_unsubscribe, k.one_click ? 'List-Unsubscribe=One-Click' : null) : null;
          const unsubscribe = parsedUnsub ? { ...parsedUnsub, ...unsubscribeTarget(parsedUnsub, g.address) } : null;
          // Newsletter (Abmeldelink) oder Massenmail (viele Mails desselben Absenders)
          if (!unsubscribe && g.count < 5 && !k?.unsubscribed_at) continue;
          senders.push({
            accountId: g.accountId,
            address: g.address,
            name: g.name || k?.name || undefined,
            count: g.count,
            lastDate: g.lastDate,
            refs: g.refs,
            unsubscribe,
            unsubscribedAt: k?.unsubscribed_at ?? null,
          });
        }
        senders.sort((a, b) => b.count - a.count || b.lastDate.localeCompare(a.lastDate));
        return { senders: senders.slice(0, 300), scanned, weeks, errors };
      } finally {
        scanning.delete(userId);
      }
    });

    app.post('/newsletter/unsubscribe', { config: unsubscribeRateLimit }, async (req): Promise<UnsubscribeResult> => {
      const body = parse(
        z.object({ accountId: z.string().min(1).max(200), address: z.string().trim().min(3).max(320), confirmTarget: z.string().max(400).optional(), confirmText: z.string().max(3000).optional() }),
        req.body,
      );
      const userId = req.user.id;
      const mail = ownAccount(userId, body.accountId);
      const row = newsletterStore.get(userId, body.accountId, body.address);
      const info = row?.list_unsubscribe ? parseListUnsubscribe(row.list_unsubscribe, row.one_click ? 'List-Unsubscribe=One-Click' : null) : null;
      if (!row || !info) throw new BadRequestError('Für diesen Absender ist kein Abmeldeweg bekannt – bitte zuerst die Liste neu laden');
      // Abmeldeziel einer fremden Domain (z. B. gefälschter List-Unsubscribe-Header): nur nach ausdrücklicher Bestätigung
      const { target, sameOrg } = unsubscribeTarget(info, body.address);
      if (!sameOrg && body.confirmTarget !== target) {
        throw new AppError(409, 'unsubscribe_confirm', `Die Abmeldung geht an ${target} – das passt nicht zur Absenderadresse. Bitte bestätigen.`, { target });
      }
      let method: UnsubscribeResult['method'] | null = null;
      let oneClickError: string | null = null;

      if (info.oneClick && info.http) {
        // RFC 8058: POST mit festem Inhalt, ohne Cookies/Anmeldung; SSRF-Schutz über safe-fetch
        try {
          const res = await safeFetch(info.http, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Tellr' },
            body: 'List-Unsubscribe=One-Click',
            maxBytes: 256 * 1024,
            deadlineMs: 20_000,
          });
          await res.body?.cancel().catch(() => undefined);
          if (res.ok) method = 'one-click';
          else oneClickError = `HTTP ${res.status}`;
        } catch (err) {
          oneClickError = (err as Error).message;
        }
      }
      if (!method && info.mailto) {
        const target = parseMailto(info.mailto);
        if (target) {
          const out = unsubscribeMail(target);
          if (out.custom && body.confirmText !== out.confirmText) {
            throw new AppError(409, 'unsubscribe_confirm_text', `Die Abmeldung schickt eine E-Mail mit vorgegebenem Text an ${target.address}. Bitte den Inhalt prüfen und bestätigen.`, {
              address: target.address,
              subject: out.subject,
              text: out.text,
              confirmText: out.confirmText,
            });
          }
          const identities = await mail.listIdentities().catch(() => []);
          const identity = identities.find((i) => !i.shared) ?? identities[0];
          if (!identity) throw new BadRequestError('Keine Absenderadresse für dieses Konto gefunden');
          // Direkt über den Anbieter (nicht deliver): die Abmeldeadresse soll nicht in den Adressvorschlägen landen
          const resolved = await ctx.mail.resolve(
            userId,
            {
              identityId: identity.id,
              from: { name: identity.name, address: identity.address },
              to: [{ address: target.address }],
              subject: out.subject,
              text: out.text,
            },
            identities,
            { strictFrom: true },
          );
          await mail.send(resolved);
          method = 'mailto';
        }
      }
      if (!method && info.http) {
        // Ohne (funktionierendes) One-Click nur im Browser des Benutzers öffnen (Bestätigungsseite)
        newsletterStore.markUnsubscribed(userId, body.accountId, body.address, 'link');
        return { method: 'link', url: info.http, target: new URL(info.http).hostname };
      }
      if (!method) throw new AppError(502, 'unsubscribe_failed', `Abbestellen fehlgeschlagen${oneClickError ? ` (${oneClickError})` : ''}`);
      newsletterStore.markUnsubscribed(userId, body.accountId, body.address, method);
      audit.log('mailtools.unsubscribe', { req, details: { accountId: body.accountId, sender: body.address, method, target } });
      return { method, target: method === 'mailto' ? (parseMailto(info.mailto!)?.address ?? target) : info.http ? new URL(info.http).hostname : target };
    });

    /** Absender von Hand als abbestellt markieren bzw. die Markierung entfernen */
    app.post('/newsletter/mark', async (req) => {
      const body = parse(z.object({ accountId: z.string().min(1).max(200), address: z.string().trim().min(3).max(320), unsubscribed: z.boolean() }), req.body);
      ctx.accounts.get(req.user.id, body.accountId);
      newsletterStore.markUnsubscribed(req.user.id, body.accountId, body.address, body.unsubscribed ? 'manual' : null);
      return { ok: true };
    });
  },
});
