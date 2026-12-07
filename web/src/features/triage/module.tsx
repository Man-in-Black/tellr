import { Tags } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { TriageBanner, TriageConversationMenu, TriageMenu } from './TriageMenu';
import { TriageService } from './TriageService';
import { TriageSettings } from './TriageSettings';
import { getTriageSettings } from '@tellr/shared';
import { useSettings } from '@/lib/queries';

/**
 * KI-Triage: Priorität/Kategorie für neue Mails. Badge und Filter „Wichtig“ stecken
 * im Mail-Bereich (Daten aus `MessageSummary.triage`), hier liegen Einstellungen,
 * Korrektur in der Leseansicht und die Live-Aktualisierung.
 */
const mod: WebModule = {
  id: 'triage',
  feature: 'triage',
  messageActions: [TriageMenu],
  messageBanners: [TriageBanner],
  conversationActions: [TriageConversationMenu],
  services: [TriageService],
  settings: [
    {
      id: 'triage',
      label: 'KI-Triage',
      icon: Tags,
      order: 71,
      component: TriageSettings,
      onboarding: {
        group: 'ai',
        order: 2,
        optional: true,
        intro:
          'Die KI-Triage ordnet neue Mails automatisch in Kategorien ein – so siehst du Wichtiges sofort und kannst Unwichtiges liegen lassen.',
        points: [
          'Schalter „Neue Mails automatisch einordnen“ – die letzten 30 Mails werden gleich mit eingeordnet.',
          'Kategorien und eigene Regeln an deinen Alltag anpassen, Konten bei Bedarf ausschließen.',
        ],
        useConfigured: () => getTriageSettings(useSettings().settings).enabled,
      },
    },
  ],
};

export default mod;
