/**
 * Update-Hinweise (unten rechts, bis man sie wegklickt):
 *  - „Tellr wurde aktualisiert“: Der Server meldet eine andere Version als die geladene Oberfläche → neu laden
 *  - Admins: neuere Tellr-Version veröffentlicht (Modul „updates“ fragt GitHub ab)
 *  - In der Desktop-App: neuere Version von Tellr Desktop
 * Ausgeblendete Hinweise kommen je Version nicht wieder (localStorage).
 */
import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { compareVersions, type UpdateInfo } from '@tellr/shared';
import { api } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { qk, useAppInfo, useFeature } from '@/lib/queries';
import { openExternal } from '@/lib/utils';

const DISMISS_KEY = 'tellr.updates.dismissed';

function dismissed(id: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]') as string[]).includes(id);
  } catch {
    return false;
  }
}

function dismiss(id: string) {
  try {
    const list = (JSON.parse(localStorage.getItem(DISMISS_KEY) ?? '[]') as string[]).filter((x) => x !== id).slice(-20);
    localStorage.setItem(DISMISS_KEY, JSON.stringify([...list, id]));
  } catch {
    /* ohne Speicher erscheint der Hinweis beim nächsten Laden wieder */
  }
}

export function UpdateNotices() {
  const { data: app } = useAppInfo();
  // Server-Version regelmäßig nachfragen (sonst nur beim Fokuswechsel) – merkt ein Update auch in offenen Tabs
  useQuery({ queryKey: qk.app, queryFn: () => api('/app'), refetchInterval: 10 * 60_000, enabled: !!app });
  const enabled = useFeature('updates');
  const { data: info } = useQuery({
    queryKey: ['updates'],
    queryFn: () => api<UpdateInfo>('/updates'),
    enabled: enabled && !app?.user?.isGuest,
    staleTime: 60 * 60_000,
    refetchInterval: 6 * 60 * 60_000,
    retry: false,
  });

  /* Oberfläche veraltet: Server läuft schon mit einer anderen Version */
  const serverVersion = app?.version;
  useEffect(() => {
    if (!serverVersion || !__TELLR_VERSION__ || serverVersion === __TELLR_VERSION__) return;
    toast.info(`Tellr wurde auf ${serverVersion} aktualisiert`, {
      id: 'tellr-reload',
      description: 'Lade die Seite neu, um die neue Version zu verwenden.',
      duration: Infinity,
      action: { label: 'Neu laden', onClick: () => window.location.reload() },
    });
  }, [serverVersion]);

  /* Neue Tellr-Version für Admins */
  const isAdmin = !!app?.user?.isAdmin;
  const server = info?.serverNewer ? info.server : null;
  useEffect(() => {
    if (!isAdmin || !server || !info) return;
    const id = `server-${server.version}`;
    if (dismissed(id)) return;
    toast.info(`Tellr ${server.version} ist verfügbar`, {
      id: 'tellr-server-update',
      description: `Installiert ist ${info.current}. Nur für Admins sichtbar.`,
      duration: Infinity,
      action: { label: 'Versionshinweise', onClick: () => openExternal(server.url) },
      cancel: { label: 'Ausblenden', onClick: () => dismiss(id) },
    });
  }, [isAdmin, server, info]);

  /* Neue Version von Tellr Desktop */
  const latestDesktop = info?.desktop;
  useEffect(() => {
    const installed = desktop?.version;
    if (!installed || !latestDesktop || compareVersions(latestDesktop.version, installed) <= 0) return;
    const id = `desktop-${latestDesktop.version}`;
    if (dismissed(id)) return;
    toast.info(`Tellr Desktop ${latestDesktop.version} ist verfügbar`, {
      id: 'tellr-desktop-update',
      description: `Installiert ist ${installed}.`,
      duration: Infinity,
      action: { label: 'Herunterladen', onClick: () => openExternal(latestDesktop.url) },
      cancel: { label: 'Ausblenden', onClick: () => dismiss(id) },
    });
  }, [latestDesktop]);

  return null;
}
