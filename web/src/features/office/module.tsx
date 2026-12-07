/**
 * Office-Editor (Server-Modul "office"): Office-Dateien aus den Cloud-Speichern gemeinsam im Browser bearbeiten
 * (Collabora Online). „Bearbeiten“ steckt in der Dateiansicht, der Editor läuft unter /office/<Kennung> und im
 * Hintergrund weiter (<OfficeHost>), bis man ihn beendet. Teilen in Chats (Karte) und Anrufe (Knopf „Dokument“).
 * Einrichtung unter Admin → Dienste & Anmeldung → Office-Editor.
 */
import { lazy, Suspense } from 'react';
import { FilePen } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Spinner } from '@/components/ui';
import { ChatDocSource } from './ChatDocSource';
import { OfficeChatCard } from './OfficeChatCard';
import { OfficeHost } from './OfficeHost';

const OfficePage = lazy(() => import('./OfficePage'));

const mod: WebModule = {
  id: 'office',
  feature: 'office',
  services: [OfficeHost],
  chatSystemMessages: [{ action: 'office', component: OfficeChatCard }],
  /** Büroklammer im Chat: „Gemeinsam an Dokument arbeiten …“ */
  chatLinkSources: [{ id: 'office', label: 'Gemeinsam an Dokument arbeiten …', icon: <FilePen />, dialog: ChatDocSource }],
  routes: [
    {
      path: 'office/:fileId',
      element: (
        <Suspense
          fallback={
            <div className="flex h-full items-center justify-center">
              <Spinner />
            </div>
          }
        >
          <OfficePage />
        </Suspense>
      ),
    },
  ],
};

export default mod;
