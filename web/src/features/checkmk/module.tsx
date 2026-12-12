/**
 * Checkmk: Bereich „Monitoring“, Abschnitt auf der Firmenseite, Hinweis auf der Anrufkarte und Benutzer-Einstellungen
 * (persönlicher Zugang je Site). Die Admin-Einstellungen stecken in einem eigenen Modul, da sie auch bei deaktiviertem
 * Feature erreichbar sein müssen. Verlauf/offene Vorgänge kommen vom Server (Zeitstrahl-Quelle „Monitoring“).
 */
import { lazy, Suspense } from 'react';
import { Activity } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { can } from '@/lib/permissions';
import { useCheckmkConfig, useUnhandledCount } from './api';
import { CompanyMonitoringHint, CompanyMonitoringPanel } from './CompanyMonitoring';

const PageLazy = lazy(() => import('./MonitoringPage').then((m) => ({ default: m.MonitoringPage })));
const SettingsLazy = lazy(() => import('./CheckmkSettings').then((m) => ({ default: m.CheckmkSettingsSection })));
const AdminLazy = lazy(() => import('./CheckmkSettings').then((m) => ({ default: m.CheckmkAdminSection })));

const Fallback = () => <Skeleton className="h-40 w-full rounded-2xl" />;

function MonitoringRoute() {
  return (
    <Suspense
      fallback={
        <div className="p-6">
          <Fallback />
        </div>
      }
    >
      <PageLazy />
    </Suspense>
  );
}

function CheckmkSettings() {
  return (
    <Suspense fallback={<Fallback />}>
      <SettingsLazy />
    </Suspense>
  );
}

function CheckmkAdmin() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

export const checkmkAdminModule: WebModule = {
  id: 'checkmk-admin',
  isActive: ({ app }) => can(app.user, 'checkmk.config') && app.modules.some((m) => m.id === 'checkmk'),
  admin: [{ id: 'checkmk', label: 'Checkmk', icon: Activity, order: 65.6, component: CheckmkAdmin, permission: 'checkmk.config' }],
};

const mod: WebModule = {
  id: 'checkmk',
  feature: 'checkmk',
  nav: [
    {
      path: 'monitoring',
      label: 'Monitoring',
      icon: Activity,
      order: 45.3,
      useBadge: useUnhandledCount,
      description: 'Aktuelle Probleme aus Checkmk: quittieren, Wartungen planen, Tickets anlegen.',
    },
  ],
  routes: [{ path: 'monitoring/*', element: <MonitoringRoute /> }],
  settings: [
    {
      id: 'checkmk',
      label: 'Checkmk',
      icon: Activity,
      order: 67.6,
      component: CheckmkSettings,
      onboarding: {
        group: 'connect',
        order: 4.6,
        intro: 'Checkmk ist das Monitoring. Verbunden siehst du Probleme deiner Kunden im Bereich Monitoring, auf der Firmenseite und auf der Anrufkarte.',
        points: [
          'In Checkmk einen Automationsbenutzer anlegen (oder beim eigenen Benutzer ein Automation-Secret setzen) und hier Benutzernamen und Secret eintragen.',
          'Auf der Firmenseite unter „Monitoring → Zuordnung“ festlegen, welche Hosts zu welcher Firma gehören.',
        ],
        useConfigured: () => !!useCheckmkConfig().data?.configured,
      },
    },
  ],
  companyPanels: [{ id: 'checkmk', order: 20, component: CompanyMonitoringPanel }],
  companyActions: [CompanyMonitoringHint],
};

export default mod;
