/**
 * Zammad: eigener Bereich „Zammad“ (Ansichten, Suche, Ticket bearbeiten, neues Ticket), Knopf an Mails
 * („Zammad-Ticket aus dieser Mail“), zentrale Suche und Benutzer-Einstellungen (persönlicher Zugriffstoken).
 * Kontakt-Verlauf, Anrufkarte und KI-Wissensquelle kommen vom Server. Die Admin-Einstellungen stecken in einem
 * eigenen Modul, da sie auch bei deaktiviertem Feature erreichbar sein müssen.
 */
import { lazy, Suspense } from 'react';
import { LifeBuoy } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { can } from '@/lib/permissions';
import { useZammadConfig } from './api';
import { MailToZammadAction } from './MailToZammad';
import { zammadSearch } from './search';

const PageLazy = lazy(() => import('./ZammadPage').then((m) => ({ default: m.ZammadPage })));
const SettingsLazy = lazy(() => import('./ZammadSettings').then((m) => ({ default: m.ZammadSettingsSection })));
const AdminLazy = lazy(() => import('./ZammadSettings').then((m) => ({ default: m.ZammadAdminSection })));

const Fallback = () => <Skeleton className="h-40 w-full rounded-2xl" />;

function ZammadRoute() {
  return (
    <Suspense fallback={<div className="p-6"><Fallback /></div>}>
      <PageLazy />
    </Suspense>
  );
}

function ZammadSettings() {
  return (
    <Suspense fallback={<Fallback />}>
      <SettingsLazy />
    </Suspense>
  );
}

function ZammadAdmin() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

export const zammadAdminModule: WebModule = {
  id: 'zammad-admin',
  isActive: ({ app }) => can(app.user, 'zammad.config') && app.modules.some((m) => m.id === 'zammad'),
  admin: [{ id: 'zammad', label: 'Zammad', icon: LifeBuoy, order: 65.5, component: ZammadAdmin, permission: 'zammad.config' }],
};

const mod: WebModule = {
  id: 'zammad',
  feature: 'zammad',
  nav: [{ path: 'zammad', label: 'Zammad', icon: LifeBuoy, order: 45.2, description: 'Tickets aus dem Helpdesk Zammad bearbeiten, beantworten und zuweisen.' }],
  routes: [{ path: 'zammad/*', element: <ZammadRoute /> }],
  search: [zammadSearch],
  settings: [
    {
      id: 'zammad',
      label: 'Zammad',
      icon: LifeBuoy,
      order: 67.5,
      component: ZammadSettings,
      onboarding: {
        group: 'connect',
        order: 4.5,
        intro:
          'Zammad ist der Helpdesk für Kundenanfragen. Verbunden bearbeitest du Tickets direkt in Tellr, machst aus Mails Tickets und siehst offene Tickets eines Anrufers auf der Anrufkarte.',
        points: [
          'In Zammad im Profil unter „Token-Zugriff“ einen Token mit der Berechtigung „ticket.agent“ erzeugen und hier einfügen.',
          'Danach erscheinen deine Ansichten im Bereich „Zammad“ und das Rettungsring-Symbol an jeder Mail.',
        ],
        useConfigured: () => !!useZammadConfig().data?.configured,
      },
    },
  ],
  messageActions: [MailToZammadAction],
};

export default mod;
