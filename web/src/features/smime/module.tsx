import { ShieldCheck } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { SmimeSection } from './SmimeSection';
import { useQuery } from '@tanstack/react-query';
import type { SmimeCertInfo } from '@tellr/shared';
import { api } from '@/lib/api';

/** S/MIME: Zertifikatsverwaltung (Signier-/Verschlüsselungsschalter liegen im Mail-Bereich). */
const mod: WebModule = {
  id: 'smime',
  feature: 'smime',
  settings: [
    {
      id: 'smime',
      label: 'S/MIME',
      icon: ShieldCheck,
      order: 80,
      component: SmimeSection,
      onboarding: {
        group: 'mail',
        order: 6,
        optional: true,
        intro:
          'S/MIME signiert deine Mails (Empfänger sehen, dass sie wirklich von dir sind) und verschlüsselt sie, sodass nur der Empfänger sie lesen kann. Dafür brauchst du ein persönliches Zertifikat.',
        points: [
          'Zertifikatsdatei (.p12 oder .pfx) mit ihrem Passwort hochladen – der private Schlüssel wird verschlüsselt gespeichert.',
          'Zertifikate von Empfängern lassen sich hier ebenfalls hinterlegen.',
          'Hast du kein Zertifikat, überspringe den Punkt einfach.',
        ],
        useConfigured: () => (useQuery({ queryKey: ['smime', 'certs'], queryFn: () => api<SmimeCertInfo[]>('/smime/certs') }).data?.length ?? 0) > 0,
      },
    },
  ],
};

export default mod;
