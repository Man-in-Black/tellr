/**
 * Sichere Links: Knopf im Mail-Editor, Eintrag „Sicheren Link einfügen …“ im Chat, Übersicht unter Einstellungen und
 * Hinweis beim Abruf. Die öffentliche Abrufseite (/s/<id>) bindet App.tsx außerhalb der App-Shell ein.
 */
import { KeyRound } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { ChatSecretDialog, ComposerSecretButton, SecretOpenedListener, SecretsSettings } from './components';

const mod: WebModule = {
  id: 'secrets',
  feature: 'secrets',
  isActive: ({ app }) => !!app.user && !app.user.isGuest,
  composerToolbar: [ComposerSecretButton],
  chatLinkSources: [{ id: 'secrets', label: 'Sicheren Link einfügen …', icon: <KeyRound className="h-4 w-4" />, dialog: ChatSecretDialog }],
  settings: [{ id: 'secrets', label: 'Sichere Links', icon: KeyRound, order: 66, component: SecretsSettings }],
  services: [SecretOpenedListener],
};

export default mod;
