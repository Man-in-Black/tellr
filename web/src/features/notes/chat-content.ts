/**
 * Chat → Inhalt einer Notiz: nach Tagen gegliedert, aufeinanderfolgende Nachrichten derselben Person unter einem
 * Namen, Antworten mit kurzem Bezug, Threads eingerückt unter ihrer Ausgangsnachricht. Gelöschtes, Reaktionen und
 * Meldungen wie „hat die Gruppe verlassen“ oder Anrufe fallen weg.
 */
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import type { ChatAttachment, ChatMessage, ChatPoll, ChatUser } from '@tellr/shared';
import { fileUrl } from '@/features/chat/api';
import { bodyOf, parseSystem, previewOf, sameDay, timeOf } from '@/features/chat/format';
import { markdownToNoteHtml } from '@/features/chat/markdown';
import { escapeHtml, formatSize } from '@/lib/utils';
import { imageTag } from './embed-images';

const GROUP_GAP_MS = 5 * 60_000;

type Users = Map<string, ChatUser>;

const dayTitle = (iso: string) => format(new Date(iso), 'EEEE, d. MMMM yyyy', { locale: de });
const shortDay = (iso: string) => format(new Date(iso), 'dd.MM.yyyy');

/** Name statt „Du“: Die Notiz soll auch später noch eindeutig sein */
export function senderNameOf(m: Pick<ChatMessage, 'senderId' | 'senderName'>, users: Users): string {
  return (m.senderId ? users.get(m.senderId)?.name : undefined) ?? m.senderName ?? 'Ehemaliger Benutzer';
}

const isImage = (a: ChatAttachment) => a.contentType.startsWith('image/') && !a.contentType.includes('svg');

function attachmentHtml(a: ChatAttachment): string {
  if (a.voice) {
    const s = Math.round(a.voice.durationMs / 1000);
    return `<p>🎤 Sprachnachricht (${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')})</p>`;
  }
  if (isImage(a)) return `<p>${imageTag(fileUrl(a.id, true), a.filename)}</p>`;
  const url = new URL(fileUrl(a.id), window.location.origin).href;
  return `<p>📎 <a href="${escapeHtml(url)}">${escapeHtml(a.filename)}</a> (${formatSize(a.size)})</p>`;
}

function pollHtml(p: ChatPoll): string {
  const items = p.options.map((o) => {
    const label = o.start ? format(new Date(o.start), "EEEE, d. MMMM yyyy 'um' HH:mm", { locale: de }) : o.label;
    return `<li><p>${escapeHtml(label)} – ${o.votes} ${o.votes === 1 ? 'Stimme' : 'Stimmen'}</p></li>`;
  });
  return `<p>📊 <strong>${escapeHtml(p.question)}</strong></p><ul>${items.join('')}</ul>`;
}

/** Inhalt einer Nachricht; leer = nichts zu übernehmen */
function messageHtml(m: ChatMessage): string {
  if (m.deleted) return '';
  if (m.kind === 'system') {
    const e = parseSystem(m.body);
    return e?.action === 'office' && e.office ? `<p>📄 Dokument: ${escapeHtml(e.office.name)}</p>` : '';
  }
  if (m.call) return '';
  const body = m.poll ? pollHtml(m.poll) : markdownToNoteHtml(bodyOf(m));
  return body + m.attachments.map(attachmentHtml).join('');
}

/** Hat die Nachricht etwas, das sich als Notiz lohnt? */
export const hasNoteContent = (m: ChatMessage) => !!messageHtml(m);

interface RenderOptions {
  users: Users;
  /** Antworten je Ausgangsnachricht */
  threads?: Map<string, ChatMessage[]>;
  /** Innerhalb eines Threads: keine Tagesüberschriften, Datum steht beim Namen */
  nested?: boolean;
}

function renderMessages(messages: ChatMessage[], { users, threads, nested }: RenderOptions): string {
  const items = messages.map((m) => ({ m, html: messageHtml(m) })).filter((x) => x.html);
  const multiDay = items.length > 0 && !sameDay(items[0]!.m.createdAt, items[items.length - 1]!.m.createdAt);
  let out = '';
  let prev: ChatMessage | null = null;
  for (const { m, html } of items) {
    const newDay = !prev || !sameDay(prev.createdAt, m.createdAt);
    if (newDay && multiDay && !nested) out += `<h3>${escapeHtml(dayTitle(m.createdAt))}</h3>`;
    const sender = m.senderId ?? parseSystemActor(m);
    const sameBlock: boolean =
      !newDay &&
      !!prev &&
      (prev.senderId ?? parseSystemActor(prev)) === sender &&
      prev.senderName === m.senderName &&
      !threads?.get(prev.id)?.length &&
      Date.parse(m.createdAt) - Date.parse(prev.createdAt) <= GROUP_GAP_MS;
    if (!sameBlock) {
      const time = nested && newDay && multiDay ? `${shortDay(m.createdAt)}, ${timeOf(m.createdAt)}` : timeOf(m.createdAt);
      // Leerzeile zwischen zwei Sprechern (nicht direkt unter einer Tagesüberschrift)
      if (out && !out.endsWith('</h3>')) out += '<p></p>';
      out += `<p><strong>${escapeHtml(senderNameOf({ ...m, senderId: sender }, users))}</strong> · ${time}</p>`;
    }
    // Bezug nur, wenn er nicht ohnehin direkt darüber steht
    const r = m.replyTo;
    if (r && !r.deleted && r.id !== prev?.id) {
      const text = previewOf(r.body, r.hasAttachments ? 1 : 0);
      if (text) out += `<blockquote><p>${escapeHtml(senderNameOf({ senderId: r.senderId }, users))}: ${escapeHtml(text.length > 160 ? `${text.slice(0, 160).trimEnd()} …` : text)}</p></blockquote>`;
    }
    out += html;
    const replies = threads?.get(m.id);
    if (replies?.length) {
      const inner = renderMessages(replies, { users, nested: true });
      if (inner) out += `<blockquote>${inner}</blockquote>`;
    }
    prev = m;
  }
  return out;
}

/** Systemnachrichten haben keinen Absender, aber eine handelnde Person */
const parseSystemActor = (m: ChatMessage) => (m.kind === 'system' ? (parseSystem(m.body)?.actorId ?? null) : null);

export interface ChatNoteText {
  title: string;
  html: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n).trimEnd()} …` : s);
/** Erste Zeile mit Text – als Titel der Notiz */
const firstLine = (m: ChatMessage) => (m.poll ? m.poll.question : (bodyOf(m).split('\n').map((l) => previewOf(l)).find(Boolean) ?? ''));
const chatLabel = (title: string, group: boolean) => (group ? `Chat „${title}“` : `Chat mit ${title}`);

/** Eine einzelne Nachricht */
export function singleMessageNote(m: ChatMessage, opts: { conversationTitle: string; group: boolean; users: Users }): ChatNoteText {
  const label = chatLabel(opts.conversationTitle, opts.group);
  const meta = [`<strong>Von:</strong> ${escapeHtml(senderNameOf(m, opts.users))} (${escapeHtml(label)})`, `<strong>Datum:</strong> ${escapeHtml(dayTitle(m.createdAt))} um ${timeOf(m.createdAt)}`];
  const preview = firstLine(m);
  return { title: preview ? clip(preview, 80) : label, html: `<p>${meta.join('<br>')}</p><hr>${messageHtml(m)}` };
}

/** Ein Abschnitt des Verlaufs bzw. ein ganzer Thread */
export function chatNote(
  messages: ChatMessage[],
  opts: { conversationTitle: string; group: boolean; users: Users; threads?: Map<string, ChatMessage[]>; thread?: boolean; truncated?: boolean },
): ChatNoteText | null {
  const used = messages.filter(hasNoteContent);
  if (!used.length) return null;
  const first = used[0]!.createdAt;
  const last = used[used.length - 1]!.createdAt;
  const label = chatLabel(opts.conversationTitle, opts.group);
  const oneDay = sameDay(first, last);
  const days = oneDay ? shortDay(first) : `${shortDay(first)} – ${shortDay(last)}`;
  const range = oneDay
    ? `${dayTitle(first)}, ${timeOf(first)}${timeOf(first) === timeOf(last) ? '' : `–${timeOf(last)}`} Uhr`
    : `${shortDay(first)}, ${timeOf(first)} Uhr – ${shortDay(last)}, ${timeOf(last)} Uhr`;
  const preview = opts.thread ? firstLine(used[0]!) : '';
  return {
    title: preview ? `Thread: ${clip(preview, 80)}` : `${label}, ${days}`,
    html:
      `<p><strong>${opts.thread ? 'Thread aus' : 'Aus'}:</strong> ${escapeHtml(label)}<br><strong>Zeitraum:</strong> ${escapeHtml(range)}</p><hr>` +
      (opts.truncated ? '<p><em>Ältere Nachrichten wurden ausgelassen.</em></p>' : '') +
      renderMessages(used, { users: opts.users, threads: opts.threads }),
  };
}
