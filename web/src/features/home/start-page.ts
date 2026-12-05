/** Einstellung „Startseite“ (Mail oder Mein Tag) – liegt unter `UserSettings.modules.home.startPage` */
import type { UserSettings } from '@tellr/shared';
import { useSettings, useUpdateSettings } from '@/lib/queries';

export type StartPage = 'mail' | 'home';

export const HOME_PATH = 'home';

export function startPageOf(settings: Pick<UserSettings, 'modules'>): StartPage {
  const v = (settings.modules?.home as { startPage?: unknown } | undefined)?.startPage;
  return v === 'home' ? 'home' : 'mail';
}

export function useStartPage(): { startPage: StartPage; loaded: boolean; setStartPage: (v: StartPage) => Promise<unknown> } {
  const { settings, isSuccess, isError } = useSettings();
  const update = useUpdateSettings();
  const home = (settings.modules?.home as Record<string, unknown> | undefined) ?? {};
  return {
    startPage: startPageOf(settings),
    loaded: isSuccess || isError,
    setStartPage: (v) => update.mutateAsync({ modules: { ...(settings.modules ?? {}), home: { ...home, startPage: v } } }),
  };
}
