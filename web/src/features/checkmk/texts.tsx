/** Texte der Instanz-Verwaltung (klein, damit Seiten/Dialoge sie ohne die Einstellungsseite laden) */
import { Activity } from 'lucide-react';
import type { ServiceTexts } from '@/features/service-instances/components';

export const checkmkTexts: ServiceTexts = {
  service: 'checkmk',
  label: 'Checkmk',
  icon: <Activity />,
  secretLabel: 'Automation-Secret',
  secretHelp:
    'In Checkmk unter „Setup → Benutzer“ einen Automationsbenutzer anlegen (bzw. beim eigenen Benutzer ein Automation-Secret setzen) und hier Benutzernamen und Secret eintragen. Es gelten dessen Rechte – zum Quittieren und für Wartungen braucht er die passenden Berechtigungen.',
  secretPlaceholder: 'Secret',
  needsTokenId: true,
  tokenIdLabel: 'Benutzername',
  urlPlaceholder: 'https://monitoring.example.com/meinesite',
};
