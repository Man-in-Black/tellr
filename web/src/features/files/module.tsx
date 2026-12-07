import { lazy, Suspense } from 'react';
import { Cloud } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { filesSearch } from './search';
import { OfficeNavStatus } from '@/features/office/OfficeHost';

const FilesPage = lazy(() => import('./FilesPage'));

const mod: WebModule = {
  id: 'files',
  search: [filesSearch],
  /** Nur anzeigen, wenn mindestens ein Konto Cloud-Speicher anbietet */
  isActive: ({ accounts }) => accounts.some((a) => a.enabled && a.capabilities.includes('storage')),
  /** Status: offene Office-Dokumente (Bearbeitung läuft im Hintergrund) */
  nav: [{ path: 'files', label: 'Dateien', icon: Cloud, order: 50, Status: OfficeNavStatus, description: 'Cloud-Speicher deiner Konten; Office-Dokumente direkt im Browser bearbeiten.' }],
  routes: [
    {
      path: 'files/*',
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <FilesPage />
        </Suspense>
      ),
    },
  ],
};

export default mod;
