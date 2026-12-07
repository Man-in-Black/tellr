/** Einstellungen → Einrichtung: Fortschritt des Assistenten, fortsetzen, Erinnerung ein-/ausblenden, zurücksetzen */
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Circle, CircleDashed, RotateCcw } from 'lucide-react';
import { Button, Progress, Switch, useConfirm } from '@/components/ui';
import { Card, SectionHeader, SettingRow } from '@/features/settings/ui';
import { useOnboarding } from './state';
import { GROUPS, useOnboardingProgress } from './steps';

export function OnboardingSettings() {
  const { state, update } = useOnboarding();
  const progress = useOnboardingProgress(state);
  const navigate = useNavigate();
  const { confirm, dialog } = useConfirm();
  const legacy = state.status === 'legacy';
  const begun = !legacy && (!!state.current || Object.keys(state.steps).length > 0);

  const reset = async () => {
    if (!(await confirm('Alle Punkte gelten danach wieder als offen (deine Einstellungen selbst bleiben, wie sie sind).'))) return;
    await update(() => ({ status: 'active', steps: {}, current: null, hideReminder: false }));
    navigate('/onboarding');
  };

  return (
    <div>
      {dialog}
      <SectionHeader
        title="Einrichtung"
        description="Der Einrichtungsassistent führt Schritt für Schritt durch alle persönlichen Einstellungen – mit einer kurzen Erklärung zu jedem Punkt. Offenes und Übersprungenes bleibt links oben als Erinnerung, bis es erledigt ist."
        actions={
          <Button variant="primary" icon={<ArrowRight className="h-4 w-4" />} onClick={() => navigate('/onboarding')}>
            {progress.remaining.length === 0 ? 'Assistent öffnen' : begun ? 'Fortsetzen' : 'Assistent starten'}
          </Button>
        }
      />
      <div className="space-y-5">
        <Card title="Fortschritt" description={`${progress.done} von ${progress.total} Punkten erledigt`}>
          <Progress value={progress.done} max={progress.total} tone={progress.remaining.length === 0 ? 'success' : 'primary'} />
          <div className="mt-4 grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
            {GROUPS.map((g) => {
              const items = progress.steps.filter((s) => s.group === g.id);
              if (!items.length) return null;
              return (
                <div key={g.id}>
                  <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-subtle">{g.label}</div>
                  {items.map((s) => {
                    const st = progress.statusOf(s.id);
                    return (
                      <Link key={s.id} to={`/onboarding/${s.id}`} className="flex items-center gap-2 rounded-md px-1 py-1 text-sm hover:bg-hover">
                        {st === 'done' ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
                        ) : st === 'skipped' ? (
                          <CircleDashed className="h-4 w-4 shrink-0 text-warning" />
                        ) : (
                          <Circle className="h-4 w-4 shrink-0 text-subtle" />
                        )}
                        <span className={st === 'done' ? 'text-muted' : ''}>{s.label}</span>
                      </Link>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </Card>

        <Card title="Anzeige">
          {!legacy && (
            <SettingRow label="Erinnerung links oben" hint="Zeigt in der Seitenleiste, wie viele Punkte noch offen oder übersprungen sind.">
              <Switch checked={!state.hideReminder} onChange={(v) => void update((s) => ({ ...s, hideReminder: !v }))} />
            </SettingRow>
          )}
          <SettingRow label="Von vorn beginnen" hint="Setzt nur den Fortschritt zurück, nicht deine Einstellungen.">
            <Button icon={<RotateCcw className="h-4 w-4" />} onClick={() => void reset()}>
              Zurücksetzen
            </Button>
          </SettingRow>
        </Card>
      </div>
    </div>
  );
}
