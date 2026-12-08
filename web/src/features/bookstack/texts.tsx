/** Texte der Instanz-Verwaltung (klein, damit Seiten/Dialoge sie ohne die Einstellungsseite laden) */
import { BookOpen } from 'lucide-react';
import type { ServiceTexts } from '@/features/service-instances/components';

export const bookstackTexts: ServiceTexts = {
  service: 'bookstack',
  label: 'BookStack',
  icon: <BookOpen />,
  secretLabel: 'API-Token',
  secretHelp: 'In BookStack unter „Mein Konto“ → „Zugriff & Sicherheit“ → „API-Token“ einen Token erstellen.',
  secretPlaceholder: 'Secret',
  needsTokenId: true,
  urlPlaceholder: 'https://wiki.example.com',
};
