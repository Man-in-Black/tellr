/**
 * Fortschritt des Einrichtungsassistenten – liegt serverseitig unter `UserSettings.modules.onboarding`
 * (siehe OnboardingState), damit er auf allen Geräten gleich ist.
 */
import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { OnboardingState, UserSettings } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { qk, useAppInfo, useSettings } from '@/lib/queries';

export type StepStatus = 'done' | 'skipped' | 'open';

const EMPTY: OnboardingState = { status: 'active', steps: {} };

export function readOnboarding(settings: Pick<UserSettings, 'modules'> | undefined): OnboardingState | null {
  const raw = settings?.modules?.onboarding as Partial<OnboardingState> | undefined;
  if (!raw || typeof raw !== 'object') return null;
  const status = raw.status === 'finished' || raw.status === 'legacy' ? raw.status : 'active';
  const steps: OnboardingState['steps'] = {};
  if (raw.steps && typeof raw.steps === 'object') {
    for (const [k, v] of Object.entries(raw.steps)) if (v === 'done' || v === 'skipped') steps[k] = v;
  }
  return { status, steps, current: typeof raw.current === 'string' ? raw.current : null, hideReminder: !!raw.hideReminder };
}

/** Laufende Speichervorgänge – erst die Antwort des letzten übernimmt den Serverstand (sonst überholt eine ältere) */
let pending = 0;

export function useOnboarding() {
  const qc = useQueryClient();
  const { settings, isSuccess } = useSettings();
  const guest = !!useAppInfo().data?.user?.isGuest;
  const stored = isSuccess ? readOnboarding(settings) : null;

  /** Änderung sofort anzeigen und speichern; fn bekommt immer den neuesten Stand */
  const update = useCallback(
    async (fn: (s: OnboardingState) => OnboardingState) => {
      const current = qc.getQueryData<UserSettings>(qk.settings);
      if (!current) return;
      const next = fn(readOnboarding(current) ?? EMPTY);
      qc.setQueryData<UserSettings>(qk.settings, { ...current, modules: { ...(current.modules ?? {}), onboarding: next } });
      pending++;
      try {
        // Der Server führt `modules` flach zusammen – andere Modul-Einstellungen bleiben unberührt
        const saved = await api<UserSettings>('/settings', { method: 'PUT', body: { modules: { onboarding: next } } });
        if (pending === 1) qc.setQueryData(qk.settings, saved);
      } catch (err) {
        toast.error(`Fortschritt der Einrichtung nicht gespeichert: ${errorMessage(err)}`);
        void qc.invalidateQueries({ queryKey: qk.settings });
      } finally {
        pending--;
      }
    },
    [qc],
  );

  return {
    /** Gespeicherter Stand; null = neues Konto (noch nie geöffnet) */
    stored,
    /** Stand zum Anzeigen (neues Konto = leer, aktiv) */
    state: stored ?? EMPTY,
    loaded: isSuccess,
    /** Gäste: kein automatischer Start, keine Erinnerung */
    guest,
    update,
  };
}
