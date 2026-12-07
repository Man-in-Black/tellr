import { Search } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { SearchSettings } from './SearchSettings';

/** Volltext-Suchindex: Einstellungsseite (Status, Konten, Suchbefehle) */
const mod: WebModule = {
  id: 'search',
  feature: 'search',
  settings: [
    {
      id: 'search',
      label: 'Suche',
      icon: Search,
      order: 22,
      component: SearchSettings,
      onboarding: {
        group: 'more',
        order: 20,
        optional: true,
        intro:
          'Die Suche (Strg + K bzw. ⌘ + K) durchsucht Mails, Kontakte, Termine und mehr. Hier siehst du, welche Konten im Suchindex sind, und lernst die Suchbefehle kennen.',
        points: [
          'Mit Suchbefehlen (z. B. nach Absender oder Betreff) grenzt du Treffer ein – die Übersicht steht unten auf der Seite.',
          'Konten, die nicht durchsucht werden sollen, schließt du hier aus.',
        ],
      },
    },
  ],
};

export default mod;
