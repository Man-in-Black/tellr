/**
 * Startseite „Mein Tag“: Begrüßung mit Datum und Kacheln der anderen Module (Termine, Aufgaben,
 * wichtige Mails, Chats, Zeiterfassung, verpasste Anrufe …). Kacheln tragen die Module selbst über
 * den Erweiterungspunkt `homeWidgets` ein – ist ein Modul aus, fehlt seine Kachel.
 */
import { lazy, Suspense } from 'react';
import { Sun } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { HOME_PATH } from './start-page';

const HomePage = lazy(() => import('./HomePage'));

const mod: WebModule = {
  id: 'home',
  nav: [{ path: HOME_PATH, label: 'Mein Tag', icon: Sun, order: 1, description: 'Dein Tag auf einen Blick: Termine, fällige Aufgaben, wichtige Mails, Chats und Zeiten.' }],
  routes: [
    {
      path: `${HOME_PATH}/*`,
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <HomePage />
        </Suspense>
      ),
    },
  ],
};

export default mod;
