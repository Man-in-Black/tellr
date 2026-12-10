/** Texte der Instanz-Verwaltung (klein, damit Seiten/Dialoge sie ohne die Einstellungsseite laden) */
import { LifeBuoy } from 'lucide-react';
import type { ServiceTexts } from '@/features/service-instances/components';

export const zammadTexts: ServiceTexts = {
  service: 'zammad',
  label: 'Zammad',
  icon: <LifeBuoy />,
  secretLabel: 'Zugriffstoken',
  secretHelp:
    'In Zammad oben links auf das eigene Profilbild → „Profil“ → „Token-Zugriff“ einen Token mit der Berechtigung „ticket.agent“ (bzw. „ticket.customer“) erzeugen und hier einfügen.',
  secretPlaceholder: 'Token',
  urlPlaceholder: 'https://support.example.com',
};
