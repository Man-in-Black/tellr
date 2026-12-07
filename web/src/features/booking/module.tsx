/**
 * Terminbuchung: Einstellungsseite (Buchungsseiten + Übersicht der Buchungen) und Dienst für Echtzeit-Meldungen
 * neuer bzw. stornierter Buchungen. Die öffentlichen Seiten (/book/…) rendert App.tsx außerhalb der App-Shell.
 */
import { lazy, Suspense } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarCheck } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { useServerEvent } from '@/lib/events';
import { useBookingPages } from './api';

const SettingsLazy = lazy(() => import('./BookingSettings'));

function BookingSettingsSection() {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
      <SettingsLazy />
    </Suspense>
  );
}

/** Neue/stornierte Buchungen: Listen neu laden und kurz melden */
function BookingSync() {
  const qc = useQueryClient();
  useServerEvent('booking.changed', (e) => {
    void qc.invalidateQueries({ queryKey: ['booking'] });
    if (e.kind === 'new') toast.success('Neue Buchung', { description: e.summary });
    else toast.info('Buchung storniert', { description: e.summary });
  });
  return null;
}

const mod: WebModule = {
  id: 'booking',
  feature: 'booking',
  isActive: ({ app }) => !!app.user && !app.user.isGuest,
  settings: [
    {
      id: 'booking',
      label: 'Terminbuchung',
      icon: CalendarCheck,
      order: 35,
      component: BookingSettingsSection,
      onboarding: {
        group: 'together',
        order: 3,
        optional: true,
        intro:
          'Buchungsseiten funktionieren wie Calendly: Du verschickst einen Link, andere wählen ohne Anmeldung einen freien Termin in deinem Kalender – kein Hin und Her per Mail mehr.',
        points: [
          '„Neue Buchungsseite“: Titel, Dauer, Ort und Verfügbarkeit festlegen (die Arbeitszeit aus dem Profil lässt sich übernehmen).',
          'Puffer, Vorlauf und eine Höchstzahl pro Tag verhindern einen übervollen Kalender.',
          'Link kopieren und z. B. in die Signatur setzen.',
        ],
        useConfigured: () => (useBookingPages().data?.pages.length ?? 0) > 0,
      },
    },
  ],
  services: [BookingSync],
};

export default mod;
