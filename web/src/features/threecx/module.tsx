/**
 * 3CX: Bereich „Telefon“ (Wahlfeld, Anrufliste, Telefonbuch, Kollegen), Einstellungen „Telefonie“
 * (Nebenstelle, bevorzugtes Gerät) und Admin-Seite „3CX“.
 * Die Admin-Seite ist auch ohne aktives Feature erreichbar, sonst ließe sich die Anbindung nie einrichten.
 * Click-to-Call selbst steckt in <PhoneLink>, das Kontakte & Co. für Telefonnummern verwenden.
 */
import { lazy, Suspense } from 'react';
import { Phone, PhoneCall } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { CallService } from './CallService';
import { phonebookSearch } from './search';
import { PhoneNavStatus, PhonePanelStatus, useMissedCalls } from './status';
import { can } from '@/lib/permissions';

const SettingsLazy = lazy(() => import('./ThreeCxSettings').then((m) => ({ default: m.ThreeCxSettingsSection })));
const PhoneLazy = lazy(() => import('./PhonePage').then((m) => ({ default: m.PhonePage })));
const AdminLazy = lazy(() => import('./ThreeCxSettings').then((m) => ({ default: m.ThreeCxAdminSection })));
/** Panel der Seitenleiste rechts (bringt Kopf und eigene Ladeanzeige mit) */
const PhonePanel = lazy(() => import('./PhonePage').then((m) => ({ default: m.PhonePanel })));
/** Kachel auf der Startseite „Mein Tag“ */
const MissedCallsHomeWidget = lazy(() => import('./HomeWidget').then((m) => ({ default: m.MissedCallsHomeWidget })));

const Fallback = () => <Skeleton className="h-40 w-full rounded-2xl" />;

function ThreeCxSettings() {
  return (
    <Suspense fallback={<Fallback />}>
      <SettingsLazy />
    </Suspense>
  );
}

function PhoneRoute() {
  return (
    <Suspense fallback={<Fallback />}>
      <PhoneLazy />
    </Suspense>
  );
}

function ThreeCxAdmin() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

const mod: WebModule = {
  id: 'threecx',
  isActive: ({ app }) => can(app.user, 'threecx.config', 'threecx.manage') || !!app.features.threecx,
  settings: [
    {
      id: 'telephony',
      label: 'Telefonie',
      icon: PhoneCall,
      order: 69,
      component: ThreeCxSettings,
      onboarding: {
        group: 'together',
        order: 2,
        intro:
          'Mit der Telefonanlage (3CX) rufst du per Klick aus Mails, Kontakten und Tickets an und siehst bei eingehenden Anrufen sofort, wer anruft – samt Kundendaten.',
        points: [
          'Deine Nebenstelle ordnet die Administration zu; steht hier noch keine, sag dort Bescheid.',
          'Das bevorzugte Gerät wählen, das beim Anrufen per Klick klingeln soll (Tischtelefon, App …).',
          'Hinweise für eingehende und verpasste Anrufe einschalten und alles mit dem Probeanruf testen.',
        ],
      },
    },
  ],
  admin: [{ id: 'threecx', label: '3CX', icon: PhoneCall, order: 64, component: ThreeCxAdmin, permission: ['threecx.config', 'threecx.manage'] }],
};

/** Bereich „Telefon“ und Panel rechts nur mit aktiver Anbindung */
export const phoneModule: WebModule = {
  id: 'phone',
  search: [phonebookSearch],
  feature: 'threecx',
  // Badge = verpasste Anrufe seit dem letzten Blick, Punkt = laufender bzw. klingelnder Anruf
  nav: [{ path: 'phone', label: 'Telefon', icon: Phone, order: 32, useBadge: useMissedCalls, Status: PhoneNavStatus, description: 'Anrufliste, verpasste Anrufe und Telefonbuch der Telefonanlage.' }],
  routes: [{ path: 'phone/*', element: <PhoneRoute /> }],
  sidePanels: [
    {
      id: 'phone',
      label: 'Telefon',
      icon: Phone,
      order: 50,
      component: PhonePanel,
      keywords: 'telefon anrufen 3cx wählen anrufliste kollegen',
      description: 'Telefonieren per Klick, mit Anrufliste und Kollegen griffbereit.',
      useBadge: useMissedCalls,
      Status: PhonePanelStatus,
    },
  ],
  // Eingehende und verpasste Anrufe melden
  services: [CallService],
  homeWidgets: [{ id: 'missed-calls', title: 'Verpasste Anrufe', order: 60, component: MissedCallsHomeWidget }],
};

export default mod;
