/**
 * Unsichtbarer Dienst: übernimmt Zuweisungen, Status, Kommentare und Anwesenheit anderer
 * Teammitglieder live in Liste und Leseansicht und zeigt persönliche Benachrichtigungen.
 */
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { TeamItemDetail } from '@tellr/shared';
import { useServerEvent } from '@/lib/events';
import { useSettings } from '@/lib/queries';
import { pushActiveHere, showSystemNotification } from '@/features/notifications/push';
import { b64url } from '@/features/mail/links';
import { applyTeamInfo, patchTeam, teamKeys } from './api';

export const teamOpenUrl = (boxId: string, key: string) => `/teaminbox?box=${encodeURIComponent(boxId)}&key=${b64url(key)}`;

export function TeamService() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { settings } = useSettings();

  useServerEvent('teaminbox.changed', (e) => {
    applyTeamInfo(qc, e.info);
    qc.setQueryData<TeamItemDetail>(teamKeys.item(e.boxId, e.key), (d) => (d ? { ...d, info: { ...e.info, comments: d.info.comments } } : d));
    void qc.invalidateQueries({ queryKey: teamKeys.item(e.boxId, e.key) });
    void qc.invalidateQueries({ queryKey: teamKeys.mine });
    void qc.invalidateQueries({ queryKey: ['teaminbox', 'overview'] });
  });

  useServerEvent('teaminbox.comment', (e) => {
    patchTeam(qc, e.boxId, e.key, { comments: e.comments });
    void qc.invalidateQueries({ queryKey: teamKeys.item(e.boxId, e.key) });
    void qc.invalidateQueries({ queryKey: ['teaminbox', 'overview'] });
  });

  useServerEvent('teaminbox.presence', (e) => {
    qc.setQueryData<TeamItemDetail>(teamKeys.item(e.boxId, e.key), (d) => (d ? { ...d, presence: e.presence } : d));
  });

  useServerEvent('teaminbox.notify', (e) => {
    const url = teamOpenUrl(e.boxId, e.key);
    if (document.visibilityState === 'visible') {
      toast(e.title, { description: e.body, duration: 10_000, action: { label: 'Öffnen', onClick: () => navigate(url) } });
      return;
    }
    if (!settings.notifications.desktop) return;
    // Bei verborgenem Tab zeigt ggf. schon der Service Worker die Web-Push-Nachricht des Servers
    void pushActiveHere().then((push) => {
      if (!push) void showSystemNotification(e.title, { body: e.body, tag: `teaminbox-${e.boxId}-${e.key.slice(0, 40)}` }, url, () => navigate(url));
    });
  });

  return null;
}
