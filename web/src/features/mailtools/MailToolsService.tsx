/**
 * Unsichtbarer Dienst: meldet fällig gewordene Wiedervorlagen und Mails ohne Antwort (Toast bzw.
 * Systembenachrichtigung, wenn der Tab im Hintergrund ist und auf diesem Gerät kein Web Push aktiv ist).
 */
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useServerEvent } from '@/lib/events';
import { useSettings } from '@/lib/queries';
import { displayAddress } from '@/lib/utils';
import { playBeep, pushActiveHere, showSystemNotification } from '@/features/notifications/push';
import { messageUrl } from '@/features/mail/links';
import { mailKeys } from '@/features/mail/api';
import { toolKeys } from './api';

export function MailToolsService() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { settings } = useSettings();

  const notify = async (title: string, body: string, url: string, tag: string) => {
    if (document.hidden) {
      if (!settings.notifications.desktop || (await pushActiveHere())) return;
      await showSystemNotification(title, { body, tag }, url, () => navigate(url));
      if (settings.notifications.sound) playBeep();
      return;
    }
    toast(title, { description: body, duration: 12_000, action: { label: 'Öffnen', onClick: () => navigate(url) } });
  };

  useServerEvent('mail.snooze', (e) => {
    void qc.invalidateQueries({ queryKey: toolKeys.snoozes });
    if (!e.woken?.length) return;
    void qc.invalidateQueries({ queryKey: mailKeys.all });
    const first = e.woken[0]!;
    if (e.woken.length > 1) void notify(`${e.woken.length} Wiedervorlagen`, e.woken.map((i) => i.subject || '(ohne Betreff)').slice(0, 3).join('\n'), '/mail/snoozed', 'snooze');
    else void notify(`Wiedervorlage: ${displayAddress(first.from) || 'E-Mail'}`, first.subject || '(ohne Betreff)', messageUrl(first), `snooze-${first.groupId}`);
  });

  useServerEvent('mail.followup', (e) => {
    void qc.invalidateQueries({ queryKey: toolKeys.followups });
    if (!e.due?.length) return;
    const first = e.due[0]!;
    const to = first.to.map((a) => a.name || a.address).join(', ');
    void notify(
      e.due.length > 1 ? `${e.due.length} Mails ohne Antwort` : 'Keine Antwort erhalten',
      e.due.length > 1 ? e.due.map((f) => f.subject || '(ohne Betreff)').slice(0, 3).join('\n') : `${first.subject || '(ohne Betreff)'} – an ${to}`,
      '/mail/snoozed',
      `followup-${first.id}`,
    );
  });

  return null;
}
