import { ListFilter } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { MailToolsDialogs } from './dialogs';
import { FollowUpComposerOption } from './FollowUpOption';
import { MailToolsConversationAction, MailToolsMessageAction } from './MessageActions';
import { MailToolsService } from './MailToolsService';
import { RulesSettings } from './RulesSettings';
import { MailToolsHomeWidget } from './HomeWidget';
import { useQuery } from '@tanstack/react-query';
import { fetchRules, toolKeys } from './api';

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
  settings: [
    {
      id: 'mailrules',
      label: 'Regeln',
      icon: ListFilter,
      order: 45,
      component: RulesSettings,
      onboarding: {
        group: 'mail',
        order: 4,
        optional: true,
        intro:
          'Regeln sortieren eingehende Mails automatisch – z. B. Rechnungen in einen Ordner verschieben, Newsletter als gelesen markieren oder aus bestimmten Mails gleich eine Aufgabe machen.',
        points: [
          '„Neue Regel“: Bedingungen wählen (Absender, Empfänger, Betreff, Anhang) und eine oder mehrere Aktionen.',
          'Regeln laufen der Reihe nach; „Weitere Regeln nicht anwenden“ hält danach an.',
          'Mit „Jetzt auf Posteingang anwenden“ räumst du auch vorhandene Mails auf; „Newsletter aufräumen“ hilft beim Abbestellen.',
        ],
        useConfigured: () => (useQuery({ queryKey: toolKeys.rules, queryFn: fetchRules }).data?.length ?? 0) > 0,
      },
    },
  ],
  homeWidgets: [{ id: 'mailtools', title: 'Wiedervorlage', order: 35, component: MailToolsHomeWidget }],
};

export default mod;
