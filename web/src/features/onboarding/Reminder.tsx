/**
 * Erinnerung an offene bzw. übersprungene Punkte der Einrichtung – links oben in der Seitenleiste
 * (eingeklappt nur als Symbol, mobil im „Mehr“-Menü). Ein Klick setzt den Assistenten fort.
 */
import { useMatch, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { ChevronRight, Rocket, X } from 'lucide-react';
import { Progress } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useOnboarding } from './state';
import { useOnboardingProgress } from './steps';
import { resumeTarget } from './resume';

export function OnboardingReminder({ variant, onNavigate }: { variant: 'rail' | 'collapsed' | 'mobile'; onNavigate?: () => void }) {
  const { state, loaded, guest, update } = useOnboarding();
  const progress = useOnboardingProgress(state);
  const navigate = useNavigate();
  const inWizard = useMatch({ path: '/onboarding', end: false });
  if (!loaded || guest || inWizard || state.status === 'legacy' || state.hideReminder || progress.remaining.length === 0) return null;

  const open = () => {
    onNavigate?.();
    navigate(`/onboarding/${resumeTarget(state, progress)}`);
  };
  const hide = () => {
    void update((s) => ({ ...s, hideReminder: true }));
    toast('Erinnerung ausgeblendet', {
      description: 'Fortsetzen kannst du jederzeit unter Einstellungen → Einrichtung.',
      action: { label: 'Rückgängig', onClick: () => void update((s) => ({ ...s, hideReminder: false })) },
    });
  };
  const next = progress.nextOpen;
  const label = `Einrichtung: ${progress.done} von ${progress.total} erledigt`;

  if (variant === 'collapsed') {
    return (
      <div className="px-2 pb-2">
        <button
          type="button"
          onClick={open}
          title={`${label} – fortsetzen`}
          aria-label={`${label} – fortsetzen`}
          className="relative flex h-9 w-full items-center justify-center rounded-lg bg-primary-soft text-primary transition-colors hover:bg-primary/15"
        >
          <Rocket className="h-[18px] w-[18px]" />
          <span className="absolute right-1 top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-fg ring-2 ring-surface">
            {progress.remaining.length}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div className={cn('group relative', variant === 'rail' ? 'px-3 pb-2' : 'mb-3')}>
      <button
        type="button"
        onClick={open}
        className="w-full rounded-xl border border-primary/25 bg-primary-soft/60 px-3 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-primary-soft"
      >
        <span className="flex items-center gap-2">
          <Rocket className="h-4 w-4 shrink-0 text-primary" />
          <span className="flex-1 text-sm font-medium">Einrichtung</span>
          <span className="pr-4 text-xs tabular-nums text-muted">
            {progress.done}/{progress.total}
          </span>
        </span>
        <Progress value={progress.done} max={progress.total} className="mt-2" />
        {next && (
          <span className="mt-1.5 flex items-center gap-1 text-xs text-muted">
            <span className="truncate">Weiter: {next.label}</span>
            <ChevronRight className="h-3 w-3 shrink-0" />
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={hide}
        title="Erinnerung ausblenden"
        aria-label="Erinnerung ausblenden"
        className={cn(
          'absolute top-1.5 rounded-md p-1 text-subtle transition-opacity hover:bg-hover hover:text-fg pointer-fine:opacity-0 pointer-fine:group-hover:opacity-100 focus-visible:opacity-100',
          variant === 'rail' ? 'right-4' : 'right-1',
        )}
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
