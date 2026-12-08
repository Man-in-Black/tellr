/** Texte der Instanz-Verwaltung (klein, damit Seiten/Dialoge sie ohne die Einstellungsseite laden) */
import { Archive } from 'lucide-react';
import type { ServiceTexts } from '@/features/service-instances/components';

export const archiveTexts: ServiceTexts = {
  service: 'mailarchiver',
  label: 'Mail-Archiver',
  icon: <Archive />,
  secretLabel: 'API-Schlüssel',
  secretHelp: 'Im Mail-Archiver unter „Profil → API-Schlüssel“ erstellen (beginnt mit ma_).',
  secretPlaceholder: 'ma_…',
  urlPlaceholder: 'https://archiv.example.com',
};
