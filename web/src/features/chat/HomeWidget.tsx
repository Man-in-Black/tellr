/** Kachel „Chats“ auf der Startseite: Unterhaltungen mit ungelesenen Nachrichten und als wichtig markierte */
import { useMemo } from 'react';
import { MessagesSquare, Star } from 'lucide-react';
import type { ChatConversation } from '@tellr/shared';
import { formatListDate } from '@/lib/utils';
import { HomeCard, HomeMore, HomeRow } from '@/features/home/HomeCard';
import { chatPath, conversationTitle, isImportant, unreadOf, useConversations, useMe, useUserMap } from './api';
import { bodyOf, previewOf, systemText } from './format';

const MAX_ROWS = 6;

export function ChatHomeWidget() {
  const { data, isLoading } = useConversations();
  const me = useMe();
  const users = useUserMap();
  const list = useMemo(
    () =>
      (data ?? [])
        .filter((c) => (unreadOf(c) > 0 && !c.muted) || isImportant(c))
        // Ungelesene zuerst, dann wichtige; jeweils neueste oben
        .sort((a, b) => Number(unreadOf(b) > 0) - Number(unreadOf(a) > 0) || b.lastMessageAt.localeCompare(a.lastMessageAt)),
    [data],
  );
  const unread = list.reduce((n, c) => n + (c.muted ? 0 : unreadOf(c)), 0);

  const preview = (c: ChatConversation) => {
    const last = c.lastMessage;
    if (!last) return undefined;
    if (last.kind === 'system') return systemText(last.body, users, me);
    if (last.deleted) return 'Nachricht gelöscht';
    const name = users.get(last.senderId ?? '')?.name ?? last.senderName;
    const prefix = last.senderId === me ? 'Du: ' : c.kind === 'group' ? `${name?.split(' ')[0] ?? 'Jemand'}: ` : '';
    return prefix + previewOf(bodyOf(last), last.attachments.length);
  };

  return (
    <HomeCard
      title="Chats"
      icon={<MessagesSquare />}
      count={unread}
      to="/chat"
      toLabel="Chat"
      loading={isLoading}
      empty={!list.length ? 'Keine ungelesenen oder als wichtig markierten Unterhaltungen.' : undefined}
    >
      {list.slice(0, MAX_ROWS).map((c) => {
        const n = unreadOf(c);
        return (
          <HomeRow
            key={c.id}
            leading={isImportant(c) ? <Star className="h-4 w-4 fill-current text-warning" aria-label="Wichtig" /> : <span className="block h-2 w-2 rounded-full bg-primary" />}
            title={<span className={n ? 'font-semibold' : undefined}>{conversationTitle(c, me, users)}</span>}
            subtitle={preview(c)}
            trailing={
              <span className="flex flex-col items-end gap-0.5">
                <span>{formatListDate(c.lastMessageAt)}</span>
                {n > 0 && <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-white">{n}</span>}
              </span>
            }
            to={chatPath(c.id)}
          />
        );
      })}
      <HomeMore count={list.length - MAX_ROWS} to="/chat" />
    </HomeCard>
  );
}
