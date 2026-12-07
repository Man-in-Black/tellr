import { lazy, Suspense } from 'react';
import { CalendarDays } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { MailEventAction } from './MailEventAction';
import { calendarSearch } from './search';

const CalendarPage = lazy(() => import('./CalendarPage'));
/** Panel der Seitenleiste rechts (erst beim Aufklappen geladen) */
const CalendarPanel = lazy(() => import('./CalendarPanel'));
/** Kachel auf der Startseite „Mein Tag“ */
const CalendarHomeWidget = lazy(() => import('./HomeWidget').then((m) => ({ default: m.CalendarHomeWidget })));

const mod: WebModule = {
  id: 'calendar',
  search: [calendarSearch],
  nav: [{ path: 'calendar', label: 'Kalender', icon: CalendarDays, order: 20, description: 'Termine aller Konten, Kalender von Kollegen und gemeinsame Terminsuche.' }],
  routes: [
    {
      path: 'calendar/*',
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <CalendarPage />
        </Suspense>
      ),
    },
  ],
  sidePanels: [
    {
      id: 'calendar',
      label: 'Kalender',
      icon: CalendarDays,
      order: 10,
      component: CalendarPanel,
      keywords: 'kalender termine agenda heute',
      description: 'Deine Termine neben jeder Ansicht – praktisch beim Mailschreiben oder Planen.',
    },
  ],
  messageActions: [MailEventAction],
  homeWidgets: [{ id: 'calendar', title: 'Termine heute', order: 10, component: CalendarHomeWidget }],
};

export default mod;
