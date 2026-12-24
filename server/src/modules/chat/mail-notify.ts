/**
 * E-Mail bei ungelesenen Chatnachrichten (wie „Verpasste Aktivitäten“ in Teams):
 * Wer offline ist und Nachrichten des Tellr-Chats nicht innerhalb der Wartezeit gelesen hat, bekommt eine Mail mit
 * Link direkt in den Chat. Verschickt wird über das eigene Postfach des Empfängers an sich selbst – Tellr braucht
 * dafür keinen eigenen SMTP-Zugang.
 *
 * Regeln:
 *  - nur wenn der Administrator es freigibt (Richtlinie chatMailEnabled) und der Benutzer es nicht abgeschaltet hat
 *  - nur Textnachrichten anderer im Verlauf (keine reinen Thread-Antworten), keine stummgeschalteten Unterhaltungen
 *  - offline = keine offene Verbindung seit mindestens OFFLINE_GRACE_MS (Neuladen löst nichts aus)
 *  - je Nachricht höchstens eine Mail; danach erst wieder, wenn der Benutzer zwischendurch online war
 *    oder REPEAT_MS vergangen sind
 *  - Nachrichten älter als MAX_AGE_MS lösen nichts aus (sonst käme beim Einschalten eine Mail über Altbestände)
 *  - Inhalte: Absender, Unterhaltung, Anzahl und eine kurze Vorschau der letzten Nachricht
 *
 * Gäste (Richtlinie chatMailGuests) haben kein Postfach in Tellr: Ihre Mail geht über das Postfach der Person, die sie
 * eingeladen hat, sonst über das einer Person, die ihnen geschrieben hat – an die Adresse, die der Gast bei der
 * Einladung selbst angegeben hat. Ändert er sie später selbst, gibt es keine Mails, bis die Administration die neue
 * bestätigt (users.guest_mail_address). Weil die Adresse nicht bestätigt ist, enthält die Mail an Gäste keine
 * Nachrichtentexte, nur wer wie viele Nachrichten geschickt hat, und den Link; Namen anderer Gäste (selbst gewählt)
 * stehen nicht darin.
 */
import { CHAT_MAIL_DELAY_MAX, CHAT_MAIL_DELAY_MIN, DEFAULT_CHAT_SETTINGS, type ChatSettings } from '@tellr/shared';
import { config } from '../../config.js';
import { getDb } from '../../core/db.js';
import type { AccountRecord, ModuleContext } from '../../core/module.js';
import { policies } from '../../core/policies.js';
import { users } from '../../core/users.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const mailNotifyMigrations = [
  {
    id: 'chat-010-mail-notify',
    sql: `
      CREATE TABLE chat_mail_notify (
        user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        last_seq INTEGER NOT NULL DEFAULT 0,
        sent_at TEXT NOT NULL DEFAULT (${ISO_NOW})
      );
    `,
  },
];

const TICK_MS = 60_000;
const OFFLINE_GRACE_MS = 2 * 60_000;
const REPEAT_MS = 4 * 3600_000;
const MAX_AGE_MS = 24 * 3600_000;
/** Höchstzahl Unterhaltungen, die eine Mail einzeln aufführt */
const MAX_LISTED = 10;

const db = () => getDb();

let timer: NodeJS.Timeout | null = null;
let running = false;
/** Zeitpunkt, seit dem ein Benutzer keine Verbindung mehr hat (fehlt = seit dem Start bzw. unbekannt) */
const offlineSince = new Map<string, number>();
/** Zuletzt online gesehen (nur seit dem Start) */
const lastOnline = new Map<string, number>();
const startedAt = Date.now();

/** Verbindungsereignisse des Busses mitschreiben */
export function mailNotifyConnection(userId: string, online: boolean) {
  const now = Date.now();
  lastOnline.set(userId, now);
  if (online) offlineSince.delete(userId);
  else offlineSince.set(userId, now);
}

/** Geltende Wartezeit in Minuten (eigene Wahl, sonst Vorgabe) */
export function effectiveDelayMin(settings: Pick<ChatSettings, 'mailDelayMin'>, fallback: number): number {
  const v = typeof settings.mailDelayMin === 'number' && Number.isFinite(settings.mailDelayMin) ? settings.mailDelayMin : fallback;
  return Math.min(CHAT_MAIL_DELAY_MAX, Math.max(CHAT_MAIL_DELAY_MIN, Math.round(v)));
}

interface PendingRow {
  user_id: string;
  conversation_id: string;
  n: number;
  first_at: string;
  max_seq: number;
}

interface LastRow {
  body: string;
  user_id: string | null;
  files: number;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function preview(r: LastRow | undefined): string {
  if (!r) return '';
  const text = r.body
    .replace(/```[\s\S]*?```/g, '[Code]')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text) return text.length > 140 ? `${text.slice(0, 139)}…` : text;
  if (r.files === 1) return '📎 Datei';
  if (r.files > 1) return `📎 ${r.files} Dateien`;
  return '';
}

/** Anzeigename eines Absenders (Gäste wählen ihren Namen selbst → gekennzeichnet, in Mails an Gäste ganz ohne) */
function senderName(userId: string | null, hideGuests = false): string {
  const u = userId ? users.get(userId) : undefined;
  if (!u) return 'Jemand';
  if (u.isGuest && hideGuests) return 'Gast';
  return u.isGuest ? `Gast: ${u.name}` : u.name;
}

/** Postfach für den Versand: das zur Anmeldeadresse passende, sonst das erste mit Mail */
function mailAccountFor(ctx: ModuleContext, userId: string, email: string): AccountRecord | null {
  const list = ctx.accounts.withCapability(userId, 'mail');
  return list.find((a) => a.email.toLowerCase() === email.toLowerCase()) ?? list[0] ?? null;
}

/**
 * Absender für die Mail an einen Gast: die einladende Person, sonst Verfasser der ungelesenen Nachrichten –
 * jeweils nur aktive interne Benutzer mit eigenem Postfach
 */
function guestSender(ctx: ModuleContext, invitedBy: string | null, guestId: string, rows: PendingRow[]): { userId: string; name: string; acc: AccountRecord } | null {
  const candidates: string[] = invitedBy ? [invitedBy] : [];
  for (const r of rows) {
    const authors = db()
      .prepare(
        `SELECT DISTINCT user_id FROM chat_messages
          WHERE conversation_id = ? AND seq > (SELECT last_read_seq FROM chat_members WHERE conversation_id = ? AND user_id = ?)
            AND seq <= ? AND kind = 'text' AND deleted_at IS NULL AND user_id IS NOT NULL AND user_id IS NOT ?
          ORDER BY seq DESC LIMIT 5`,
      )
      .all(r.conversation_id, r.conversation_id, guestId, r.max_seq, guestId) as { user_id: string }[];
    for (const a of authors) if (!candidates.includes(a.user_id)) candidates.push(a.user_id);
  }
  for (const id of candidates) {
    const row = users.row(id);
    if (!row || row.disabled || row.is_guest) continue;
    const u = users.get(id);
    const acc = u ? mailAccountFor(ctx, id, u.email) : null;
    if (u && acc) return { userId: id, name: u.name || u.email, acc };
  }
  return null;
}

interface ConvSummary {
  conversationId: string;
  kind: 'direct' | 'group';
  title: string;
  senders: string[];
  count: number;
  preview: string;
}

function summarize(userId: string, rows: PendingRow[], opts: { withPreview: boolean } = { withPreview: true }): ConvSummary[] {
  const out: ConvSummary[] = [];
  for (const r of rows) {
    const conv = db().prepare('SELECT kind, name FROM chat_conversations WHERE id = ?').get(r.conversation_id) as { kind: 'direct' | 'group'; name: string | null } | undefined;
    if (!conv) continue;
    const senderIds = (
      db()
        .prepare(
          `SELECT DISTINCT user_id FROM chat_messages
            WHERE conversation_id = ? AND seq > (SELECT last_read_seq FROM chat_members WHERE conversation_id = ? AND user_id = ?)
              AND seq <= ? AND kind = 'text' AND deleted_at IS NULL AND user_id IS NOT ? LIMIT 5`,
        )
        .all(r.conversation_id, r.conversation_id, userId, r.max_seq, userId) as { user_id: string | null }[]
    ).map((x) => x.user_id);
    const last = db()
      .prepare(
        `SELECT m.body, m.user_id, (SELECT COUNT(*) FROM chat_files f WHERE f.message_id = m.id) AS files
           FROM chat_messages m WHERE m.seq = ?`,
      )
      .get(r.max_seq) as LastRow | undefined;
    const senders = senderIds.map((id) => senderName(id, !opts.withPreview));
    out.push({
      conversationId: r.conversation_id,
      kind: conv.kind,
      title: conv.kind === 'group' ? (conv.name ?? 'Gruppe') : (senders[0] ?? 'Direktnachricht'),
      senders,
      count: r.n,
      preview: opts.withPreview ? (conv.kind === 'group' && last ? `${senderName(last.user_id)}: ` : '') + preview(last) : '',
    });
  }
  return out;
}

/** via: Gast-Mail über das Postfach dieser Person (statt über das eigene) */
export function buildNotificationMail(name: string, convs: ConvSummary[], via?: string): { subject: string; html: string; text: string } {
  const app = config.appName;
  // Gäste erreichen Tellr ggf. nur über die Adresse für Externe (PUBLIC_LINK_URL)
  const base = via ? config.linkUrl : config.publicUrl;
  const link = (id?: string) => (id ? `${base}/chat/${encodeURIComponent(id)}` : `${base}/chat`);
  const total = convs.reduce((s, c) => s + c.count, 0);
  const single = convs.length === 1 ? convs[0]! : null;
  const count = (n: number) => (n === 1 ? 'Neue Nachricht' : `${n} neue Nachrichten`);
  const subject = single
    ? `${count(single.count)} ${single.kind === 'group' ? 'in' : 'von'} ${single.title} – ${app}`
    : `${total} neue Chatnachrichten in ${convs.length} Unterhaltungen – ${app}`;
  const listed = convs.slice(0, MAX_LISTED);
  const rest = convs.length - listed.length;
  const target = link(single?.conversationId);
  const footer = via
    ? `Diese E-Mail hat ${app} im Auftrag von ${via} an dich geschickt. Abschalten oder Wartezeit ändern: in ${app} unter Einstellungen → Chat → Benachrichtigungen.`
    : `Diese E-Mail hat ${app} über dein eigenes Postfach an dich geschickt. Abschalten oder Wartezeit ändern: Einstellungen → Chat → Benachrichtigungen.`;

  const items = listed
    .map(
      (c) => `<tr><td style="padding:10px 0;border-top:1px solid #e5e7eb">
  <a href="${escapeHtml(link(c.conversationId))}" style="color:#111827;font-weight:600;text-decoration:none">${escapeHtml(c.title)}</a>
  <span style="color:#6b7280"> · ${c.count === 1 ? '1 neue Nachricht' : `${c.count} neue Nachrichten`}</span>
  ${c.preview ? `<div style="color:#374151;margin-top:4px">${escapeHtml(c.preview)}</div>` : ''}
</td></tr>`,
    )
    .join('\n');
  const html = `<div style="font-family:system-ui,-apple-system,'Segoe UI',Roboto,Arial,sans-serif;font-size:14px;color:#111827;max-width:560px">
<p>Hallo ${escapeHtml(name)},</p>
<p>du hast ungelesene Nachrichten im ${escapeHtml(app)}-Chat, während du offline warst:</p>
<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;border-collapse:collapse">${items}</table>
${rest > 0 ? `<p style="color:#6b7280">… und ${rest} weitere Unterhaltung${rest === 1 ? '' : 'en'}</p>` : ''}
<p style="margin:20px 0"><a href="${escapeHtml(target)}" style="display:inline-block;background:#2563eb;color:#ffffff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600">In ${escapeHtml(app)} öffnen</a></p>
<p style="color:#6b7280;font-size:12px">${escapeHtml(footer)}</p>
</div>`;
  const text = [
    `Hallo ${name},`,
    '',
    `du hast ungelesene Nachrichten im ${app}-Chat, während du offline warst:`,
    '',
    ...listed.flatMap((c) => [`• ${c.title} (${c.count === 1 ? '1 neue Nachricht' : `${c.count} neue Nachrichten`})`, ...(c.preview ? [`  ${c.preview}`] : []), `  ${link(c.conversationId)}`]),
    ...(rest > 0 ? [`… und ${rest} weitere Unterhaltung${rest === 1 ? '' : 'en'}`] : []),
    '',
    `In ${app} öffnen: ${target}`,
    '',
    footer,
  ].join('\n');
  return { subject, html, text };
}

export async function mailNotifyTick(ctx: ModuleContext, chatSettings: (userId: string) => ChatSettings) {
  const policy = policies.get();
  if (!policy.chatMailEnabled) return;
  const now = Date.now();
  const since = new Date(now - MAX_AGE_MS).toISOString();
  const rows = db()
    .prepare(
      `SELECT m.user_id, m.conversation_id, COUNT(*) AS n, MIN(x.created_at) AS first_at, MAX(x.seq) AS max_seq
         FROM chat_members m
         JOIN chat_messages x ON x.conversation_id = m.conversation_id AND x.seq > m.last_read_seq
         LEFT JOIN chat_mail_notify s ON s.user_id = m.user_id
        WHERE m.muted = 0 AND x.kind = 'text' AND x.deleted_at IS NULL AND x.user_id IS NOT m.user_id
          AND (x.thread_root IS NULL OR x.thread_broadcast = 1)
          AND x.seq > COALESCE(s.last_seq, 0) AND x.created_at >= ?
        GROUP BY m.user_id, m.conversation_id`,
    )
    .all(since) as PendingRow[];
  if (!rows.length) return;

  const byUser = new Map<string, PendingRow[]>();
  for (const r of rows) {
    const list = byUser.get(r.user_id);
    if (list) list.push(r);
    else byUser.set(r.user_id, [r]);
  }

  for (const [userId, list] of byUser) {
    if (ctx.bus.hasListeners(userId)) continue;
    if (now - (offlineSince.get(userId) ?? startedAt) < OFFLINE_GRACE_MS) continue;
    const row = users.row(userId);
    if (!row || row.disabled || (row.is_guest && !policy.chatMailGuests)) continue;
    const settings = { ...DEFAULT_CHAT_SETTINGS, ...chatSettings(userId) };
    if (settings.mailNotify === false) continue;
    // Gast hat seine Adresse selbst geändert: nichts über das Postfach anderer dorthin schicken
    if (row.is_guest && row.guest_mail_address?.toLowerCase() !== row.email.toLowerCase()) continue;
    const delayMs = effectiveDelayMin(settings, policy.chatMailDelayMin) * 60_000;
    if (!list.some((r) => now - new Date(r.first_at).getTime() >= delayMs)) continue;
    const state = db().prepare('SELECT sent_at FROM chat_mail_notify WHERE user_id = ?').get(userId) as { sent_at: string } | undefined;
    if (state) {
      const sentAt = new Date(state.sent_at).getTime();
      if (now - sentAt < REPEAT_MS && (lastOnline.get(userId) ?? 0) <= sentAt) continue;
    }
    const user = users.get(userId);
    if (!user) continue;
    // Absender: eigenes Postfach – bei Gästen das der einladenden bzw. einer schreibenden Person
    const via = row.is_guest ? guestSender(ctx, row.invited_by, userId, list) : null;
    const acc = row.is_guest ? (via?.acc ?? null) : mailAccountFor(ctx, userId, user.email);
    const maxSeq = Math.max(...list.map((r) => r.max_seq));
    // Stand vor dem Versand festhalten: schlägt er fehl, nicht jede Minute erneut versuchen
    db()
      .prepare(
        `INSERT INTO chat_mail_notify (user_id, last_seq, sent_at) VALUES (?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET last_seq = MAX(last_seq, excluded.last_seq), sent_at = excluded.sent_at`,
      )
      .run(userId, maxSeq, new Date(now).toISOString());
    if (!acc) {
      ctx.log.debug({ userId }, 'Chat-Mail: kein Postfach zum Versenden');
      continue;
    }
    try {
      const convs = summarize(userId, list.sort((a, b) => b.max_seq - a.max_seq), { withPreview: !via });
      if (!convs.length) continue;
      const mail = buildNotificationMail(user.name || user.email, convs, via?.name);
      if (via) {
        await ctx.mail.deliver(via.userId, acc.id, {
          from: { name: `${via.name} über ${config.appName}`, address: acc.email },
          to: [{ name: user.name, address: user.email }],
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
        }, { recordRecipients: false });
      } else {
        await ctx.mail.deliver(userId, acc.id, {
          from: { name: config.appName, address: acc.email },
          to: [{ name: user.name, address: acc.email }],
          subject: mail.subject,
          html: mail.html,
          text: mail.text,
        }, { recordRecipients: false });
      }
      ctx.log.info({ userId, conversations: convs.length }, 'Chat-Mail über ungelesene Nachrichten verschickt');
    } catch (err) {
      ctx.log.warn({ err, userId }, 'Chat-Mail konnte nicht verschickt werden');
    }
  }
}

export function startMailNotify(ctx: ModuleContext, chatSettings: (userId: string) => ChatSettings) {
  stopMailNotify();
  timer = setInterval(() => {
    if (running) return;
    running = true;
    mailNotifyTick(ctx, chatSettings)
      .catch((err) => ctx.log.warn({ err }, 'Chat-Mail-Prüfung fehlgeschlagen'))
      .finally(() => {
        running = false;
      });
  }, TICK_MS);
  timer.unref();
}

export function stopMailNotify() {
  if (timer) clearInterval(timer);
  timer = null;
}
