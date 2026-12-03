import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { LINK_OPEN_MODES, type AppInfo, type LinkOpenMode, type UserSettings } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { useAppInfo, useSettings, useUpdateSettings } from '@/lib/queries';

export const LINK_MODE_LABELS: Record<LinkOpenMode, string> = {
  ask: 'Jedes Mal fragen',
  browser: 'Im Browser des Systems',
  sandbox: 'In der Sandbox',
};

const isLinkMode = (v: unknown): v is LinkOpenMode => typeof v === 'string' && (LINK_OPEN_MODES as readonly string[]).includes(v);

/** Vorgabe des Administrators (ältere Server kennen sie nicht: Browser wie bisher) */
export function linkPolicy(app: AppInfo | undefined): { mode: LinkOpenMode; enforced: boolean } {
  const p = app?.policies;
  return { mode: isLinkMode(p?.linkOpenMode) ? p.linkOpenMode : 'browser', enforced: !!p?.linkOpenModeEnforced };
}

/** Tatsächlich geltende Einstellung: verbindliche Vorgabe > eigene Wahl > Vorgabe */
export function effectiveLinkMode(app: AppInfo | undefined, settings: UserSettings): { mode: LinkOpenMode; enforced: boolean } {
  const policy = linkPolicy(app);
  if (policy.enforced) return policy;
  return { mode: isLinkMode(settings.linkOpenMode) ? settings.linkOpenMode : policy.mode, enforced: false };
}

/**
 * Desktop-App: teilt ihr mit, wie fremde Links geöffnet werden (die App fängt die Klicks ab, die Seite
 * entscheidet nur). „Auswahl merken“ im Nachfragedialog der App landet als eigene Einstellung hier.
 */
export function DesktopLinkService() {
  const { data: app } = useAppInfo();
  const { data: settings } = useSettings();
  const update = useUpdateSettings();
  const loggedIn = !!app?.user;
  const { mode, enforced } = effectiveLinkMode(app, settings ?? ({} as UserSettings));
  const ready = loggedIn && !!settings;

  useEffect(() => {
    if (ready) desktop?.setLinkMode?.(mode, { enforced });
  }, [ready, mode, enforced]);

  const latest = useRef({ enforced, save: update.mutate });
  latest.current = { enforced, save: update.mutate };
  useEffect(() => {
    desktop?.onLinkModeChosen?.((m) => {
      if (!isLinkMode(m) || latest.current.enforced) return;
      latest.current.save(
        { linkOpenMode: m },
        {
          onSuccess: () => toast.success(`Links öffnen: ${LINK_MODE_LABELS[m]}`, { description: 'Änderbar unter Einstellungen → Allgemein' }),
          onError: (err) => toast.error('Auswahl nicht gespeichert', { description: errorMessage(err) }),
        },
      );
    });
  }, []);

  return null;
}
