/** Texte der Instanz-Verwaltung (klein, damit Seiten/Dialoge sie ohne die Einstellungsseite laden) */
import { Leaf } from 'lucide-react';
import type { ServiceTexts } from '@/features/service-instances/components';

export const paperlessTexts: ServiceTexts = {
  service: 'paperless',
  label: 'Paperless',
  icon: <Leaf />,
  secretLabel: 'API-Token',
  secretHelp: 'In Paperless oben rechts unter „Mein Profil“ → „API-Auth-Token“ erzeugen und hier einfügen.',
  secretPlaceholder: 'Token',
  urlPlaceholder: 'https://paperless.example.com',
};
