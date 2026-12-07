import { Bell } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { NotificationService } from './NotificationService';
import { NotificationsSection } from './NotificationsSection';
import { permission } from './push';

/** Desktop-/Push-Benachrichtigungen für neue Mails, Termine und Kontoprobleme. */
const mod: WebModule = {
  id: 'notifications',
  services: [NotificationService],
  settings: [
    {
      id: 'notifications',
      label: 'Benachrichtigungen',
      icon: Bell,
      order: 25,
      component: NotificationsSection,
      onboarding: {
        group: 'basics',
        order: 4,
        intro:
          'Damit dir nichts entgeht: Tellr meldet neue Mails, Termine und Nachrichten als Desktop-Benachrichtigung – auch, wenn der Tab im Hintergrund liegt.',
        points: [
          'Benachrichtigungen im Browser erlauben (der Browser fragt einmal nach).',
          'Wählen, ob ein Ton abgespielt wird und ob Terminerinnerungen kommen.',
          'Mit „Push auf diesem Gerät“ kommen Hinweise sogar bei geschlossenem Tab – je Gerät einzeln einschalten.',
        ],
        useConfigured: () => permission() === 'granted',
      },
    },
  ],
};

export default mod;
