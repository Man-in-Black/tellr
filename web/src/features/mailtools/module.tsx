import { ListFilter } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { MailToolsDialogs } from './dialogs';
import { FollowUpComposerOption } from './FollowUpOption';
import { MailToolsConversationAction, MailToolsMessageAction } from './MessageActions';
import { MailToolsService } from './MailToolsService';
import { RulesSettings } from './RulesSettings';
import { MailToolsHomeWidget } from './HomeWidget';

/**
 * Mail-Werkzeuge: Wiedervorlage, Nachfassen, Regeln, Newsletter-Aufräumer. Die Ansichten „Wiedervorlage“
 * (/mail/snoozed) und „Newsletter aufräumen“ (/mail/newsletters) hängt der Mail-Bereich selbst ein
 * (Seitenleiste, Kontextmenü, Tastenkürzel b), sobald das Feature aktiv ist.
 */
const mod: WebModule = {
  id: 'mailtools',
  feature: 'mailtools',
  messageActions: [MailToolsMessageAction],
  conversationActions: [MailToolsConversationAction],
  composerOptions: [FollowUpComposerOption],
  services: [MailToolsService, MailToolsDialogs],
  settings: [{ id: 'mailrules', label: 'Regeln', icon: ListFilter, order: 45, component: RulesSettings }],
  homeWidgets: [{ id: 'mailtools', title: 'Wiedervorlage', order: 35, component: MailToolsHomeWidget }],
};

export default mod;
