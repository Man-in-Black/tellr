/**
 * Paperless-ngx: eigener Bereich „Paperless“ (Dokumente durchsuchen, ansehen, per Mail senden),
 * Dokumente im Editor anhängen oder verlinken („Anhängen → Aus Paperless …“),
 * Mail-Anhänge an Paperless übergeben (Blatt-Symbol am Anhang) und Benutzer-Einstellungen
 * (persönlicher API-Token). Die Admin-Einstellungen (Standard-URL, Aktivierung) stecken in einem
 * eigenen Modul, da sie auch bei deaktiviertem Feature erreichbar sein müssen.
 */
import { lazy, Suspense } from 'react';
import { Leaf } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import type { AttachSourceDialogProps } from '@/features/mail/extension-types';
import { SaveToPaperlessAction } from './SaveToPaperless';
import { paperlessSearch } from './search';
import { can } from '@/lib/permissions';
import { usePaperlessConfig } from './api';

const PageLazy = lazy(() => import('./PaperlessPage').then((m) => ({ default: m.PaperlessPage })));
const SettingsLazy = lazy(() => import('./PaperlessSettings').then((m) => ({ default: m.PaperlessSettingsSection })));
const AdminLazy = lazy(() => import('./PaperlessSettings').then((m) => ({ default: m.PaperlessAdminSection })));
const PickerLazy = lazy(() => import('./PaperlessPicker').then((m) => ({ default: m.PaperlessPicker })));

const Fallback = () => <Skeleton className="h-40 w-full rounded-2xl" />;

function PaperlessRoute() {
  return (
    <Suspense fallback={<div className="p-6"><Fallback /></div>}>
      <PageLazy />
    </Suspense>
  );
}

function PaperlessSettings() {
  return (
    <Suspense fallback={<Fallback />}>
      <SettingsLazy />
    </Suspense>
  );
}

function PaperlessAdmin() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

/** Dialog erst beim Öffnen nachladen */
function PaperlessPickerDialog(props: AttachSourceDialogProps) {
  if (!props.open) return null;
  return (
    <Suspense fallback={null}>
      <PickerLazy {...props} />
    </Suspense>
  );
}

export const paperlessAdminModule: WebModule = {
  id: 'paperless-admin',
  isActive: ({ app }) => can(app.user, 'paperless.config') && app.modules.some((m) => m.id === 'paperless'),
  admin: [{ id: 'paperless', label: 'Paperless', icon: Leaf, order: 64, component: PaperlessAdmin, permission: 'paperless.config' }],
};

const mod: WebModule = {
  id: 'paperless',
  search: [paperlessSearch],
  feature: 'paperless',
  nav: [{ path: 'paperless', label: 'Paperless', icon: Leaf, order: 45.5, description: 'Dokumente aus Paperless-ngx suchen, ansehen und an Mails anhängen.' }],
  routes: [{ path: 'paperless/*', element: <PaperlessRoute /> }],
  settings: [
    {
      id: 'paperless',
      label: 'Paperless',
      icon: Leaf,
      order: 66,
      component: PaperlessSettings,
      onboarding: {
        group: 'connect',
        order: 2,
        intro:
          'Paperless-ngx ist das Dokumentenarchiv für Rechnungen, Verträge und Belege. Verbunden schickst du Mail-Anhänge mit einem Klick dorthin und hängst Dokumente an Mails an.',
        points: [
          'In Paperless in deinem Profil einen API-Token erzeugen und hier einfügen.',
          'Danach erscheinen deine Dokumente im Bereich „Paperless“ und im Menü „Anhängen“ beim Verfassen.',
        ],
        useConfigured: () => !!usePaperlessConfig().data?.configured,
      },
    },
  ],
  composerAttachSources: [{ id: 'paperless', label: 'Aus Paperless …', icon: <Leaf />, dialog: PaperlessPickerDialog }],
  attachmentActions: [SaveToPaperlessAction],
};

export default mod;
