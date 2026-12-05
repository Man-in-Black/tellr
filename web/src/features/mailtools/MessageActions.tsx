/**
 * Aktionen in der Leseansicht: Wiedervorlage (Nachricht bzw. ganze Unterhaltung), Nachfassen an eigenen
 * gesendeten Mails und „Regel aus dieser Mail erstellen“.
 */
import { useQueryClient } from '@tanstack/react-query';
import { addDays } from 'date-fns';
import { AlarmClock } from 'lucide-react';
import type { MessageSummary } from '@tellr/shared';
import { Dropdown, IconButton, type MenuItem } from '@/components/ui';
import type { ConversationExtensionProps, MessageExtensionProps } from '@/features/mail/extension-types';
import { useOwnAddresses } from '@/features/mail/hooks';
import { daysLabel, FOLLOW_UP_DAYS, followUpMessage, snoozeMessages } from './api';
import { openRuleEditor, openTimeDialog, snoozeMenuItems } from './dialogs';

const heading = (text: string): MenuItem => ({ label: <span className="text-xs font-medium uppercase tracking-wide text-muted">{text}</span>, disabled: true });
const divider: MenuItem = { divider: true, label: '' };

const isOwn = (m: MessageSummary | undefined, own: Set<string>) => !!m?.from?.address && own.has(m.from.address.toLowerCase());

/** Menüeinträge „Erinnern, wenn keine Antwort kommt“ für eine eigene gesendete Nachricht */
function useFollowUpItems(m: MessageSummary | undefined): MenuItem[] {
  const qc = useQueryClient();
  if (!m) return [];
  return [
    heading('Erinnern, wenn keine Antwort kommt'),
    ...FOLLOW_UP_DAYS.map((d) => ({ label: daysLabel(d), onClick: () => void followUpMessage(qc, m, addDays(new Date(), d)) })),
    {
      label: 'Datum und Uhrzeit wählen …',
      onClick: () => openTimeDialog({ title: 'Erinnern, wenn keine Antwort kommt', confirmLabel: 'Erinnern', onPick: (d) => void followUpMessage(qc, m, d) }),
    },
  ];
}

/** Regel-Editor mit Absender (und Konto) der Nachricht vorbelegen */
export function ruleFromMessage(m: MessageSummary) {
  const sender = m.from?.address;
  openRuleEditor({
    name: sender ? `Mails von ${m.from?.name || sender}` : `Betreff „${m.subject}“`.slice(0, 200),
    conditions: sender ? [{ field: 'from', value: sender }] : [{ field: 'subject', value: m.subject.slice(0, 200) }],
    actions: [{ type: 'move', accountId: m.accountId, folderId: '' }],
  });
}

export function MailToolsMessageAction({ accountId, folderId, message }: MessageExtensionProps) {
  const qc = useQueryClient();
  const own = useOwnAddresses();
  const target: MessageSummary = { ...message, accountId, folderId };
  const mine = isOwn(target, own);
  const followUp = useFollowUpItems(mine ? target : undefined);
  const items: MenuItem[] = [
    heading('Wiedervorlage'),
    ...snoozeMenuItems((d) => void snoozeMessages(qc, [target], d)),
    ...(followUp.length ? [divider, ...followUp] : []),
    divider,
    { label: 'Regel aus dieser Mail erstellen …', onClick: () => ruleFromMessage(target) },
  ];
  return (
    <Dropdown
      align="right"
      className="[&>div:last-child]:max-h-[70vh] [&>div:last-child]:overflow-y-auto"
      trigger={
        <IconButton label={mine ? 'Wiedervorlage, Erinnern, Regel (B)' : 'Wiedervorlage, Regel (B)'} size="icon-sm">
          <AlarmClock className="h-4 w-4" />
        </IconButton>
      }
      items={items}
    />
  );
}

export function MailToolsConversationAction({ messages }: ConversationExtensionProps) {
  const qc = useQueryClient();
  const own = useOwnAddresses();
  // Eigene Nachrichten (aus „Gesendet“) nicht ausblenden – nur die empfangenen
  const received = messages.filter((m) => !isOwn(m, own));
  const latest = messages[0];
  const followUp = useFollowUpItems(isOwn(latest, own) ? latest : undefined);
  if (!messages.length) return null;
  const items: MenuItem[] = [
    heading('Unterhaltung wiedervorlegen'),
    ...snoozeMenuItems((d) => void snoozeMessages(qc, received.length ? received : messages, d)),
    ...(followUp.length ? [divider, ...followUp] : []),
  ];
  return (
    <Dropdown
      align="right"
      className="[&>div:last-child]:max-h-[70vh] [&>div:last-child]:overflow-y-auto"
      trigger={
        <IconButton label="Unterhaltung wiedervorlegen (B)" size="icon-sm">
          <AlarmClock className="h-4 w-4" />
        </IconButton>
      }
      items={items}
    />
  );
}
