/** OpenPGP: Schlüsselverwaltung (Einstellungen) und Übernahme von Schlüsseln aus Anhängen; die Schalter liegen im Mail-Editor. */
import { KeyRound } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { ImportKeyAction } from './ImportKeyAction';
import { PgpSection } from './PgpSection';

const mod: WebModule = {
  id: 'pgp',
  feature: 'pgp',
  settings: [{ id: 'pgp', label: 'PGP', icon: KeyRound, order: 80.5, component: PgpSection }],
  attachmentActions: [ImportKeyAction],
};

export default mod;
