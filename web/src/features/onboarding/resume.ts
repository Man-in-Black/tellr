/** Fortsetzen des Assistenten: Zielschritt bestimmen und nach einer Anmeldung beim Anbieter (OAuth) zurückkehren */
import type { OnboardingState } from '@tellr/shared';
import type { OnboardingProgress } from './steps';

const KEY = 'tellr.onboarding.step';
/** Länger dauert keine Anmeldung beim Anbieter */
const MAX_AGE_MS = 30 * 60_000;

/**
 * Offenen Schritt im Tab merken. Verlässt man den Assistenten normal, räumt die Rückgabe den Merker weg; bei der
 * Weiterleitung zu Microsoft/Google läuft kein Aufräumen – so findet die Rückkehr den Schritt wieder.
 */
export function rememberOnboardingStep(id: string): () => void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ id, at: Date.now() }));
  } catch {
    /* ohne Speicher keine automatische Rückkehr */
  }
  return () => {
    try {
      sessionStorage.removeItem(KEY);
    } catch {
      /* egal */
    }
  };
}

/** Schritt, in dem kürzlich eine Anmeldung beim Anbieter gestartet wurde (gilt einmal) */
export function consumeOnboardingStep(): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { id?: unknown; at?: unknown };
    const age = Date.now() - Number(v.at);
    return typeof v.id === 'string' && /^[\w-]{1,64}$/.test(v.id) && age >= 0 && age < MAX_AGE_MS ? v.id : null;
  } catch {
    return null;
  }
}

/** Wohin „Fortsetzen“ führt: zuletzt offener Schritt, sonst der nächste nicht erledigte, sonst die Abschlussseite */
export function resumeTarget(state: OnboardingState, progress: OnboardingProgress): string {
  if (state.current && progress.steps.some((s) => s.id === state.current) && progress.statusOf(state.current) === 'open') return state.current;
  return progress.nextOpen?.id ?? 'done';
}
