/**
 * Einrichtungsassistent: führt neue Benutzer nach der ersten Anmeldung durch alle persönlichen Einstellungen.
 * Die Schritte kommen aus den Einstellungsabschnitten der Module (`SettingsSection.onboarding`), der Fortschritt
 * liegt in den Benutzereinstellungen. Offenes bleibt links oben als Erinnerung (Reminder.tsx).
 */
import { lazy, Suspense, useEffect, useRef } from 'react';
import { useLocation, useMatch, useNavigate } from 'react-router-dom';
import { Rocket } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { useOnboarding } from './state';
import { OnboardingProbes, useOnboardingSteps } from './steps';
import { consumeOnboardingStep } from './resume';
import { OnboardingSettings } from './OnboardingSettings';

const OnboardingPage = lazy(() => import('./OnboardingPage'));

const AUTO_KEY = 'tellr.onboarding.autostarted';

/**
 * Unsichtbarer Dienst: startet den Assistenten beim ersten Login, führt nach einer Anmeldung beim Anbieter
 * (Konto verbinden) zurück in den Assistenten und ermittelt, was schon eingerichtet ist.
 */
function OnboardingService() {
  const { stored, state, loaded, guest } = useOnboarding();
  const steps = useOnboardingSteps();
  const location = useLocation();
  const navigate = useNavigate();
  const inWizard = useMatch({ path: '/onboarding', end: false });
  const inSettings = useMatch({ path: '/settings/onboarding', end: false });
  const checkedReturn = useRef(false);

  // Rückkehr von Microsoft/Google (?connected / ?error unter /settings/…) in den zuvor offenen Schritt
  useEffect(() => {
    if (checkedReturn.current) return;
    checkedReturn.current = true;
    const params = new URLSearchParams(location.search);
    if (!location.pathname.startsWith('/settings/') || (!params.has('connected') && !params.has('error'))) return;
    const step = consumeOnboardingStep();
    if (step) navigate(`/onboarding/${step}`, { replace: true });
  }, [location, navigate]);

  // Erste Anmeldung: Assistent öffnen – nur von der Startseite aus, nicht wenn ein Link (z. B. Anruf) geöffnet wurde
  useEffect(() => {
    if (!loaded || stored || guest || inWizard) return;
    const p = location.pathname;
    if (!(p === '/' || p.startsWith('/mail') || p.startsWith('/home'))) return;
    try {
      if (sessionStorage.getItem(AUTO_KEY)) return;
      sessionStorage.setItem(AUTO_KEY, '1');
    } catch {
      /* ohne Speicher trotzdem einmal starten – die Seite speichert den Beginn ohnehin */
    }
    navigate('/onboarding', { replace: true });
  }, [loaded, stored, guest, inWizard, location.pathname, navigate]);

  // „Schon eingerichtet?“ nur ermitteln, wenn es angezeigt wird (spart Abfragen bei Bestandskonten)
  if (!loaded || guest) return null;
  if (state.status === 'legacy' && !inWizard && !inSettings) return null;
  return <OnboardingProbes steps={steps} />;
}

const mod: WebModule = {
  id: 'onboarding',
  routes: [
    {
      path: 'onboarding/*',
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <OnboardingPage />
        </Suspense>
      ),
    },
  ],
  services: [OnboardingService],
  settings: [{ id: 'onboarding', label: 'Einrichtung', icon: Rocket, order: 1, component: OnboardingSettings }],
};

export default mod;
