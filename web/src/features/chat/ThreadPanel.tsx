/**
 * Thread-Bereich neben der Unterhaltung: Ausgangsnachricht, alle Antworten und eine eigene
 * Eingabe (optional „auch in der Unterhaltung posten“). Antworten erscheinen nicht im Verlauf.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Bell, BellOff, NotebookPen, X } from 'lucide-react';
import type { ChatCapabilities, ChatConversation, ChatMessage, ChatUser } from '@tellr/shared';
import { IconButton, Spinner } from '@/components/ui';
import type { useChatNotes } from '@/features/notes/chat-note';
import { errorMessage } from '@/lib/api';
import { activeChat, chatApi, chatKeys, upsertMessage, useThread } from './api';
import type { ChatTaskPreset } from './chat-tasks';
import { Composer, type ComposerHandle } from './Composer';
import { MessageItem } from './MessageItem';

const GROUP_GAP_MS = 5 * 60_000;

export function ThreadPanel({
  rootId,
  conversation: c,
  title,
  me,
  users,
  caps,
  canModerate,
  onClose,
  onDelete,
  onReact,
  onFlag,
  onTask,
  notes,
}: {
  rootId: string;
  conversation: ChatConversation;
  title: string;
  me: string | undefined;
  users: Map<string, ChatUser>;
  caps: ChatCapabilities;
  canModerate: boolean;
  onClose(): void;
  onDelete(m: ChatMessage): void;
  onReact(m: ChatMessage, emoji: string): void;
  onFlag(m: ChatMessage): void;
  onTask?(m: ChatMessage, preset: ChatTaskPreset | null): void;
  /** Als Notiz speichern (null = keine Notizen verfügbar) */
  notes: ReturnType<typeof useChatNotes>;
}) {
  const qc = useQueryClient();
  const q = useThread(rootId);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const atBottom = useRef(true);
  const root = q.data?.root;
  const items = q.data?.items ?? [];
  const lastSeq = items[items.length - 1]?.seq ?? 0;
  // Über eine Antwort geöffnet: tatsächliche Ausgangsnachricht
  const realRoot = root?.id ?? rootId;

  /* Offener Thread (keine Benachrichtigung für seine Antworten) */
  useEffect(() => {
    activeChat.thread = realRoot;
    return () => {
      if (activeChat.thread === realRoot) activeChat.thread = null;
    };
  }, [realRoot]);

  /* Unten bleiben bzw. beim Öffnen ans Ende */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [q.data]);

  /* Gelesen melden, sobald neue Antworten sichtbar sind */
  const marked = useRef(0);
  useEffect(() => {
    if (!root || !lastSeq || lastSeq <= marked.current || document.hidden) return;
    if (!root.thread?.following) return;
    marked.current = lastSeq;
    if (root.thread.unread) {
      upsertMessage(qc, { ...root, thread: { ...root.thread, unread: 0 } });
    }
    chatApi
      .threadRead(root.id, lastSeq)
      .then(() => qc.invalidateQueries({ queryKey: chatKeys.conversations }))
      .catch(() => {
        marked.current = 0;
      });
  }, [root, lastSeq, qc]);

  const toggleFollow = async () => {
    if (!root) return;
    try {
      upsertMessage(qc, await chatApi.threadFollow(root.id, !root.thread?.following));
      void qc.invalidateQueries({ queryKey: chatKeys.conversations });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const onReply = useCallback((m: ChatMessage) => {
    setEditing(null);
    setReplyTo(m);
  }, []);
  const onEdit = useCallback((m: ChatMessage) => {
    setReplyTo(null);
    setEditing(m);
  }, []);
  const noop = useCallback(() => undefined, []);
  const onMediaLoad = useCallback(() => {
    const el = scroller.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, []);

  const editLast = () => {
    const mine = [...items].reverse().find((m) => m.senderId === me && !m.deleted && !m.attachments.some((a) => a.voice));
    if (mine) onEdit(mine);
  };

  const following = !!root?.thread?.following;
  const memberIds = c.members.map((m) => m.userId);

  return (
    <aside className="absolute inset-0 z-20 flex min-h-0 flex-col border-l border-border bg-bg @3xl:static @3xl:w-[min(420px,42%)] @3xl:shrink-0">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-3">
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold leading-5">Thread</div>
          <div className="truncate text-xs text-muted">{title}</div>
        </div>
        {root && (
          <IconButton
            label={following ? 'Thread nicht mehr folgen' : 'Thread folgen (Benachrichtigungen)'}
            onClick={() => void toggleFollow()}
            className={following ? 'text-primary hover:text-primary' : undefined}
          >
            {following ? <Bell className="h-[18px] w-[18px]" /> : <BellOff className="h-[18px] w-[18px]" />}
          </IconButton>
        )}
        {root && notes && (
          <IconButton label="Thread als Notiz speichern" disabled={notes.busy} onClick={() => void notes.saveThread(realRoot)}>
            {notes.busy ? <Spinner className="h-[18px] w-[18px]" /> : <NotebookPen className="h-[18px] w-[18px]" />}
          </IconButton>
        )}
        <IconButton label="Thread schließen" onClick={onClose}>
          <X className="h-[18px] w-[18px]" />
        </IconButton>
      </header>

      <div
        ref={scroller}
        onScroll={() => {
          const el = scroller.current;
          if (el) atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4 pt-2"
      >
        {q.isLoading ? (
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        ) : q.error || !root ? (
          <div className="p-6 text-center text-sm text-danger">{q.error ? errorMessage(q.error) : 'Thread nicht gefunden'}</div>
        ) : (
          <>
            <MessageItem
              message={root}
              me={me}
              users={users}
              isGroup={c.kind === 'group'}
              first
              canModerate={canModerate}
              caps={caps}
              inThread
              memberIds={memberIds}
              onReply={onReply}
              onEdit={onEdit}
              onDelete={onDelete}
              onReact={onReact}
              onJump={noop}
              onMediaLoad={onMediaLoad}
              onFlag={onFlag}
              onTask={onTask}
              onNote={notes?.saveMessage}
            />
            <div className="my-3 flex items-center gap-3 px-5 text-[11px] font-semibold uppercase tracking-wide text-muted">
              <span className="h-px flex-1 bg-border" />
              {items.length === 0 ? 'Noch keine Antworten' : items.length === 1 ? '1 Antwort' : `${items.length} Antworten`}
              <span className="h-px flex-1 bg-border" />
            </div>
            {items.map((m, i) => {
              const prev = items[i - 1];
              const first = !prev || prev.senderId !== m.senderId || new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > GROUP_GAP_MS;
              return (
                <MessageItem
                  key={m.id}
                  message={m}
                  me={me}
                  users={users}
                  isGroup
                  first={first}
                  canModerate={canModerate}
                  caps={caps}
                  inThread
                  memberIds={memberIds}
                  onReply={onReply}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  onReact={onReact}
                  onJump={noop}
                  onMediaLoad={onMediaLoad}
                  onFlag={onFlag}
                  onTask={onTask}
                  onNote={notes?.saveMessage}
                />
              );
            })}
          </>
        )}
      </div>

      {root && (
        <Composer
          key={realRoot}
          ref={composer}
          conversationId={c.id}
          threadRootId={realRoot}
          me={me}
          users={users}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          editing={editing}
          onCancelEdit={() => setEditing(null)}
          onEditLast={editLast}
          onSent={() => {
            atBottom.current = true;
            const el = scroller.current;
            if (el) el.scrollTop = el.scrollHeight;
          }}
          caps={caps}
          kind={c.kind}
        />
      )}
    </aside>
  );
}
