import { lazy, Suspense } from 'react';
import { MessagesSquare } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { useUnreadTotal } from './api';
import { ChatService } from './ChatService';
import { ChatSettingsSection } from './ChatSettingsSection';
import { chatConversationSearch, chatMessageSearch } from './search';
import { lastChatView } from './last-view';

const ChatPage = lazy(() => import('./ChatPage'));
const ChatPanel = lazy(() => import('./ChatPanel'));
/** Kachel auf der Startseite „Mein Tag“ */
const ChatHomeWidget = lazy(() => import('./HomeWidget').then((m) => ({ default: m.ChatHomeWidget })));

/** Team-Chat zwischen Tellr-Benutzern (Server-Modul "chat"). */
const mod: WebModule = {
  id: 'chat',
  search: [chatConversationSearch, chatMessageSearch],
  feature: 'chat',
  nav: [{ path: 'chat', label: 'Chat', icon: MessagesSquare, order: 15, useBadge: useUnreadTotal, lastPath: lastChatView }],
  routes: [
    {
      path: 'chat/*',
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <ChatPage />
        </Suspense>
      ),
    },
  ],
  sidePanels: [
    {
      id: 'chat',
      label: 'Chat',
      icon: MessagesSquare,
      order: 30,
      component: ChatPanel,
      keywords: 'chat team nachrichten unterhaltung',
      useBadge: useUnreadTotal,
    },
  ],
  settings: [{ id: 'chat', label: 'Chat', icon: MessagesSquare, order: 27, component: ChatSettingsSection }],
  services: [ChatService],
  homeWidgets: [{ id: 'chat', title: 'Chats', order: 40, component: ChatHomeWidget }],
};

export default mod;
