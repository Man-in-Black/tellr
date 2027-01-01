/**
 * Chat als Notiz speichern: einzelne Nachricht, alles ab einer Nachricht, ein Zeitraum oder ein ganzer Thread.
 * Die Notiz enthält den Inhalt (s. chat-content.ts) und merkt sich die Stelle im Chat (Link zurück).
 */
import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { startOfDay, subDays } from 'date-fns';
import { toast } from 'sonner';
import type { ChatConversation, ChatMessage, ChatMessagePage, ChatThreadPage, ChatUser, NoteChatRef } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { chatPath, isExternal, isMessage, useIsGuest } from '@/features/chat/api';
import { applyNote, createNote } from './api';
import { chatNote, hasNoteContent, senderNameOf, singleMessageNote, type ChatNoteText } from './chat-content';
import { embedImages } from './embed-images';

const PAGE = 200;
/** So viele Nachrichten kommen höchstens in eine Notiz (die neuesten) */
const MAX_MESSAGES = 1000;
const MAX_THREADS = 50;

export type ChatNotePeriod = 'today' | 'yesterday' | 'week' | 'month' | 'all';

export const CHAT_NOTE_PERIODS: { id: ChatNotePeriod; label: string }[] = [
  { id: 'today', label: 'Heute' },
  { id: 'yesterday', label: 'Seit gestern' },
  { id: 'week', label: 'Letzte 7 Tage' },
  { id: 'month', label: 'Letzte 30 Tage' },
  { id: 'all', label: 'Ganzer Verlauf' },
];

const PERIOD_DAYS: Record<Exclude<ChatNotePeriod, 'all'>, number> = { today: 0, yesterday: 1, week: 6, month: 29 };

/** Verlauf vom Ende rückwärts laden, bis `reached` auf die älteste geladene Nachricht zutrifft */
async function loadHistory(conversationId: string, reached: (oldest: ChatMessage) => boolean): Promise<{ items: ChatMessage[]; truncated: boolean }> {
  let items: ChatMessage[] = [];
  for (;;) {
    const oldest = items[0];
    const page = await api<ChatMessagePage>(`/chat/conversations/${encodeURIComponent(conversationId)}/messages`, {
      query: { limit: PAGE, before: oldest?.seq, beforeId: oldest && isExternal(conversationId) ? oldest.id : undefined },
    });
    const known = new Set(items.map((m) => m.id));
    const older = (page.items ?? []).filter((m) => isMessage(m) && !known.has(m.id));
    items = [...older, ...items];
    if (!page.hasMore || !older.length || reached(items[0]!)) return { items, truncated: false };
    if (items.length >= MAX_MESSAGES) return { items, truncated: true };
  }
}

const loadThread = (rootId: string) => api<ChatThreadPage>(`/chat/messages/${encodeURIComponent(rootId)}/thread`);

/** null, wenn es keine Notizen gibt (Modul aus, Gast) */
export function useChatNotes(c: ChatConversation, title: string, users: Map<string, ChatUser>) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const enabled = useFeature('notes');
  const guest = useIsGuest();
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const state = useRef({ title, users, group: c.kind === 'group' });
  state.current = { title, users, group: c.kind === 'group' };

  const run = useCallback(
    async (build: () => Promise<{ note: ChatNoteText | null; ref: Omit<NoteChatRef, 'conversationId' | 'title'> }>) => {
      if (running.current) return;
      running.current = true;
      setBusy(true);
      try {
        const { note, ref } = await build();
        if (!note) {
          toast.info('In diesem Zeitraum gibt es keine Nachrichten');
          return;
        }
        // Die einzigen Bilder im Inhalt sind die Anhänge der Nachrichten
        const content = await embedImages(note.html, (src) => src);
        const n = await createNote({ title: note.title.slice(0, 500), content, chatRef: { conversationId: c.id, title: state.current.title.slice(0, 500), ...ref } });
        applyNote(qc, n);
        toast.success('Als Notiz gespeichert', { action: { label: 'Öffnen', onClick: () => navigate(`/notes?id=${encodeURIComponent(n.id)}`) } });
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        running.current = false;
        setBusy(false);
      }
    },
    [c.id, qc, navigate],
  );

  const options = () => ({ conversationTitle: state.current.title, group: state.current.group, users: state.current.users });

  /** Abschnitt des Verlaufs samt Antworten in Threads */
  const saveRange = useCallback(
    (reached: (oldest: ChatMessage) => boolean, include: (m: ChatMessage) => boolean) =>
      run(async () => {
        const { items, truncated } = await loadHistory(c.id, reached);
        const all = items.filter(include);
        const range = all.slice(-MAX_MESSAGES);
        const threads = new Map<string, ChatMessage[]>();
        if (!isExternal(c.id)) {
          const roots = range.filter((m) => !m.deleted && (m.thread?.count ?? 0) > 0).slice(-MAX_THREADS);
          for (const r of roots) threads.set(r.id, (await loadThread(r.id)).items);
        }
        // „Auch in der Unterhaltung“ gepostete Antworten stehen schon unter ihrer Ausgangsnachricht
        const messages = range.filter((m) => !m.threadRootId || !threads.has(m.threadRootId));
        const first = messages.find(hasNoteContent);
        return { note: chatNote(messages, { ...options(), threads, truncated: truncated || all.length > range.length }), ref: first ? { messageId: first.id, seq: first.seq } : {} };
      }),
    [c.id, run],
  );

  const savePeriod = useCallback(
    (period: ChatNotePeriod) => {
      const since = period === 'all' ? 0 : startOfDay(subDays(new Date(), PERIOD_DAYS[period])).getTime();
      return saveRange(
        (oldest) => Date.parse(oldest.createdAt) < since,
        (m) => Date.parse(m.createdAt) >= since,
      );
    },
    [saveRange],
  );

  const saveMessage = useCallback(
    (m: ChatMessage, scope: 'message' | 'from') =>
      scope === 'from'
        ? saveRange(
            (oldest) => oldest.seq <= m.seq,
            (x) => x.seq >= m.seq,
          )
        : run(async () => ({
            note: singleMessageNote(m, options()),
            ref: { messageId: m.id, seq: m.seq, from: senderNameOf(m, state.current.users).slice(0, 500), ...(m.threadRootId ? { threadId: m.threadRootId } : {}) },
          })),
    [run, saveRange],
  );

  const saveThread = useCallback(
    (rootId: string) =>
      run(async () => {
        const { root, items } = await loadThread(rootId);
        return { note: chatNote([root, ...items], { ...options(), thread: true }), ref: { messageId: root.id, seq: root.seq, threadId: root.id } };
      }),
    [run],
  );

  return enabled && !guest ? { busy, savePeriod, saveMessage, saveThread } : null;
}

/** Stelle im Chat, aus der die Notiz stammt */
export function noteChatPath(r: NoteChatRef): string {
  // Antworten stehen nicht im Verlauf: dort nur den Thread öffnen
  const inThread = !!r.threadId && r.threadId !== r.messageId;
  return chatPath(r.conversationId, inThread ? null : r.seq, r.threadId);
}
