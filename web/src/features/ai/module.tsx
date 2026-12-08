import { lazy } from 'react';
import { Bot, BotMessageSquare, Server, Sparkles } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { AiComposerButton } from './AiComposerButton';
import { AiConversationActions } from './AiConversationActions';
import { AiMessageActions } from './AiMessageActions';
import { AiSettings } from './AiSettings';
import { BriefingService } from './briefing';
import { AI_PANEL_ID } from './chat-store';
import { ModelAccessSection } from './ModelAccessSection';
import { AiServersSection } from './AiServersSection';

const AiChatPanel = lazy(() => import('./AiChatPanel'));

/** KI-Assistent (Ollama): nur aktiv, wenn der Server das Feature "ai" meldet. */
const mod: WebModule = {
  id: 'ai',
  feature: 'ai',
  composerToolbar: [AiComposerButton],
  messageActions: [AiMessageActions],
  conversationActions: [AiConversationActions],
  // Briefing-Dialog, Aktualisierung per Server-Ereignis und Erinnerung vor Terminen
  services: [BriefingService],
  sidePanels: [
    {
      id: AI_PANEL_ID,
      label: 'KI-Chat',
      actionLabel: 'KI-Chat',
      icon: BotMessageSquare,
      order: 40,
      component: AiChatPanel,
      keywords: 'ki ai assistent fragen chat ollama llm',
      description: 'Den KI-Assistenten fragen: Texte entwerfen, zusammenfassen oder etwas nachschlagen.',
    },
  ],
  settings: [
    {
      id: 'ai',
      label: 'KI-Assistent',
      icon: Sparkles,
      order: 70,
      component: AiSettings,
      onboarding: {
        group: 'ai',
        order: 1,
        intro:
          'Der KI-Assistent fasst lange Mails und Verläufe zusammen, schlägt Antworten vor, formuliert Texte um und beantwortet Fragen im KI-Chat.',
        points: [
          'Die Standardsprache für Entwürfe und Zusammenfassungen wählen.',
          'Antwortvorschläge: ob frühere eigene Antworten und Wissensquellen (z. B. das Wiki) einbezogen werden.',
          'Besprechungs-Briefings: vor Terminen mit externen Teilnehmenden automatisch erstellen und daran erinnern.',
          'Wie lange KI-Chats aufbewahrt werden; das Modell lässt du am besten auf der Vorgabe.',
        ],
      },
    },
  ],
  // Nur Super-Admins (ohne permission): welche Modelle Benutzer wählen dürfen, weitere KI-Server
  admin: [
    { id: 'ai-models', label: 'KI-Modelle', icon: Bot, order: 16, component: ModelAccessSection },
    // Weitere KI-Server (Ollama/OpenAI-kompatibel) mit Zuweisung an Benutzer und Gruppen
    { id: 'ai-servers', label: 'KI-Server', icon: Server, order: 17, component: AiServersSection },
  ],
};

export default mod;
