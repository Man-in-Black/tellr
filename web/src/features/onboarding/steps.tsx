/**
 * Schritte des Einrichtungsassistenten: ein Rundgang durch die Bereiche plus jeder Einstellungsabschnitt, der eine
 * Anleitung (`SettingsSection.onboarding`) mitbringt – ist ein Modul aus, fehlt auch sein Schritt.
 */
import { Component, useEffect, useMemo, useSyncExternalStore, type ComponentType, type ReactNode } from 'react';
import { Compass, type LucideIcon } from 'lucide-react';
import type { OnboardingGroup, OnboardingGuide } from '@/modules/types';
import { useExtensions } from '@/modules/context';
import type { OnboardingState } from '@tellr/shared';
import type { StepStatus } from './state';

export const GROUPS: { id: OnboardingGroup; label: string }[] = [
  { id: 'basics', label: 'Grundlagen' },
  { id: 'mail', label: 'E-Mail' },
  { id: 'together', label: 'Zusammenarbeit' },
  { id: 'connect', label: 'Anbindungen' },
  { id: 'ai', label: 'KI' },
  { id: 'more', label: 'Weiteres' },
];

export const TOUR_ID = 'tour';

export interface OnboardingStep {
  id: string;
  label: string;
  icon?: LucideIcon;
  group: OnboardingGroup;
  guide: OnboardingGuide;
  /** Einstellungsabschnitt; null = Rundgang (eigene Darstellung) */
  component: ComponentType | null;
}

const TOUR: OnboardingStep = {
  id: TOUR_ID,
  label: 'Tellr kennenlernen',
  icon: Compass,
  group: 'basics',
  component: null,
  guide: {
    group: 'basics',
    order: 0,
    intro:
      'Ein kurzer Überblick, welche Bereiche es in Tellr gibt und wofür sie da sind. Links in der Leiste findest du sie wieder; rechts liegt eine zweite Leiste mit Kalender, Kontakten, Chat und mehr zum schnellen Nachschlagen.',
    points: [
      'Strg + K (Mac: ⌘ + K) öffnet die Befehlspalette: Suche über Mails, Kontakte, Termine und alle Funktionen.',
      'Die Seitenleiste links lässt sich mit dem Doppelpfeil einklappen.',
      'Alle Einstellungen dieses Assistenten findest du später unter Einstellungen wieder.',
    ],
  },
};

/** Alle Schritte in Anzeigereihenfolge (Gruppe, dann order) */
export function useOnboardingSteps(): OnboardingStep[] {
  const sections = useExtensions('settings');
  return useMemo(() => {
    const steps: OnboardingStep[] = [TOUR];
    for (const s of sections) {
      if (!s.onboarding) continue;
      steps.push({ id: s.id, label: s.label, icon: s.icon, group: s.onboarding.group, guide: { ...s.onboarding, order: s.onboarding.order ?? s.order }, component: s.component });
    }
    const groupIdx = (g: OnboardingGroup) => GROUPS.findIndex((x) => x.id === g);
    return steps.sort((a, b) => groupIdx(a.group) - groupIdx(b.group) || (a.guide.order ?? 0) - (b.guide.order ?? 0));
  }, [sections]);
}

/* ───────────── „Schon eingerichtet?“ – Ergebnis der useConfigured-Hooks ───────────── */

const configured = new Map<string, boolean>();
const listeners = new Set<() => void>();
let snapshot: Record<string, boolean> = {};

function setConfigured(id: string, v: boolean) {
  if (configured.get(id) === v) return;
  configured.set(id, v);
  snapshot = Object.fromEntries(configured);
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useConfiguredMap(): Record<string, boolean> {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** Ein Fehler in einem Hook eines Moduls darf den Assistenten nicht lahmlegen – der Schritt gilt dann als offen */
class ProbeBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Probe({ id, use }: { id: string; use: () => boolean }) {
  const v = use();
  useEffect(() => setConfigured(id, !!v), [id, v]);
  return null;
}

/** Ruft die useConfigured-Hooks aller Schritte auf (unsichtbar) – einmal je Oberfläche einhängen */
export function OnboardingProbes({ steps }: { steps: OnboardingStep[] }) {
  return (
    <>
      {steps.map((s) =>
        s.guide.useConfigured ? (
          <ProbeBoundary key={s.id}>
            <Probe id={s.id} use={s.guide.useConfigured} />
          </ProbeBoundary>
        ) : null,
      )}
    </>
  );
}

/* ───────────── Fortschritt ───────────── */

export interface OnboardingProgress {
  steps: OnboardingStep[];
  statusOf: (id: string) => StepStatus;
  /** Erkennbar eingerichtet (zählt als erledigt) */
  isConfigured: (id: string) => boolean;
  done: number;
  total: number;
  /** Offene und übersprungene Schritte */
  remaining: OnboardingStep[];
  /** Erster noch offener (nicht übersprungener) Schritt, sonst erster übersprungener */
  nextOpen: OnboardingStep | null;
}

export function useOnboardingProgress(state: OnboardingState): OnboardingProgress {
  const steps = useOnboardingSteps();
  const conf = useConfiguredMap();
  return useMemo(() => {
    const statusOf = (id: string): StepStatus => (state.steps[id] === 'done' || conf[id] ? 'done' : state.steps[id] === 'skipped' ? 'skipped' : 'open');
    const remaining = steps.filter((s) => statusOf(s.id) !== 'done');
    return {
      steps,
      statusOf,
      isConfigured: (id) => !!conf[id],
      done: steps.length - remaining.length,
      total: steps.length,
      remaining,
      nextOpen: remaining.find((s) => statusOf(s.id) === 'open') ?? remaining[0] ?? null,
    };
  }, [steps, conf, state]);
}
