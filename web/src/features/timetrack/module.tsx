/**
 * Zeiterfassung: Bereich links („Zeiterfassung“), Panel in der Seitenleiste rechts,
 * Einstellungsseite mit Kimai-Import und Abgleich über Server-Ereignisse.
 */
import { lazy, Suspense } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Timer } from 'lucide-react';
import type { EventExtensionProps, WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { useServerEvent } from '@/lib/events';
import { TimerNavStatus, TimerPanelStatus } from './status';
import { useDayCloseSettings } from './day-close-api';

const PageLazy = lazy(() => import('./TimePage').then((m) => ({ default: m.TimePage })));
const PanelLazy = lazy(() => import('./TimePanel').then((m) => ({ default: m.TimePanel })));
const SettingsLazy = lazy(() => import('./KimaiImport').then((m) => ({ default: m.TimetrackSettingsSection })));
const AdminLazy = lazy(() => import('./TimetrackAdmin').then((m) => ({ default: m.TimetrackAdminSection })));
const HomeWidgetLazy = lazy(() => import('./HomeWidget').then((m) => ({ default: m.TimetrackHomeWidget })));
const BookEventLazy = lazy(() => import('./BookEvent').then((m) => ({ default: m.BookEventTimeButton })));
const EventEndLazy = lazy(() => import('./BookEvent').then((m) => ({ default: m.EventEndWatcher })));

const Fallback = () => <Skeleton className="m-4 h-40 rounded-2xl" />;

function TimeRoute() {
  return (
    <Suspense fallback={<Fallback />}>
      <PageLazy />
    </Suspense>
  );
}

function TimetrackSettings() {
  return (
    <Suspense fallback={<Fallback />}>
      <SettingsLazy />
    </Suspense>
  );
}

function TimetrackAdmin() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

/** Knopf „Als Zeit buchen“ im Termin-Detail */
function BookEventAction(props: EventExtensionProps) {
  return (
    <Suspense fallback={null}>
      <BookEventLazy {...props} />
    </Suspense>
  );
}

/** „Zeit buchen?“ nach Terminende – nur mit Einstellung (Vorgabe aus) */
function EventEndService() {
  const { settings } = useDayCloseSettings();
  if (!settings.bookAfterEvent) return null;
  return (
    <Suspense fallback={null}>
      <EventEndLazy />
    </Suspense>
  );
}

/** Andere Fenster/Geräte: Timer, Einträge und Stammdaten aktuell halten */
function TimetrackSync() {
  const qc = useQueryClient();
  useServerEvent('timetrack.changed', (e) => {
    if (e.scope === 'masterdata') {
      // Stammdaten oder zentrale Vorgaben (Stundensatz, Rundung, Rechte) geändert
      void qc.invalidateQueries({ queryKey: ['timetrack', 'master'] });
      void qc.invalidateQueries({ queryKey: ['timetrack', 'settings'] });
    }
    else if (e.scope === 'import') void qc.invalidateQueries({ queryKey: ['timetrack', 'kimai'] });
    else void qc.invalidateQueries({ queryKey: ['timetrack'], predicate: (q) => q.queryKey[1] !== 'master' && q.queryKey[1] !== 'kimai' });
  });
  return null;
}

const mod: WebModule = {
  id: 'timetrack',
  feature: 'timetrack',
  nav: [{ path: 'time', label: 'Zeiterfassung', icon: Timer, order: 42, Status: TimerNavStatus, description: 'Arbeitszeit per Timer oder nachträglich erfassen, mit Tagesabschluss.' }],
  routes: [{ path: 'time/*', element: <TimeRoute /> }],
  sidePanels: [
    {
      id: 'timetrack',
      label: 'Zeit',
      actionLabel: 'Zeiterfassung-Leiste',
      icon: Timer,
      order: 45,
      component: PanelLazy,
      Status: TimerPanelStatus,
      keywords: 'zeiterfassung timer stoppuhr kimai stunden arbeitszeit projekt',
    },
  ],
  settings: [
    {
      id: 'timetrack',
      label: 'Zeiterfassung',
      icon: Timer,
      order: 70,
      component: TimetrackSettings,
      onboarding: {
        group: 'more',
        order: 10,
        intro:
          'Die Zeiterfassung hält fest, woran du arbeitest – per Timer oder nachträglich, mit Kunde, Projekt und Tätigkeit. Termine und gesendete Mails bietet Tellr als Vorschläge an.',
        points: [
          'Rundung: auf wie viele Minuten Zeiten gerundet werden (kann zentral vorgegeben sein).',
          'Tagesabschluss: deine Kernzeit und ob Tellr nach Terminen fragt „Zeit buchen?“.',
          'Status-Schlagworte (z. B. „gebucht“) markieren erledigte Einträge.',
          'Kommst du von Kimai, übernimmst du hier deine bisherigen Zeiten.',
        ],
      },
    },
  ],
  admin: [{ id: 'timetrack', label: 'Zeiterfassung', icon: Timer, order: 58, component: TimetrackAdmin, permission: 'timetrack.config' }],
  services: [TimetrackSync, EventEndService],
  homeWidgets: [{ id: 'timetrack', title: 'Zeiterfassung', order: 50, component: HomeWidgetLazy }],
  eventActions: [BookEventAction],
};

export default mod;
