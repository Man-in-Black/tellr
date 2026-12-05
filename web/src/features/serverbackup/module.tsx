/**
 * Admin → Sicherung: automatische, verschlüsselte Server-Sicherung (nur Super-Admins, Server-Modul „backup“).
 */
import { lazy, Suspense } from 'react';
import { HardDriveDownload } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';

const SectionLazy = lazy(() => import('./ServerBackupSection').then((m) => ({ default: m.ServerBackupSection })));

function ServerBackupAdmin() {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
      <SectionLazy />
    </Suspense>
  );
}

const mod: WebModule = {
  id: 'serverbackup',
  // Ohne permission: nur für Super-Admins sichtbar (canSeeAdminSection)
  isActive: ({ app }) => !!app.user?.isAdmin && app.modules.some((m) => m.id === 'backup'),
  admin: [{ id: 'server-backup', label: 'Sicherung', icon: HardDriveDownload, order: 36, component: ServerBackupAdmin }],
};

export default mod;
