/** Automationen („Wenn → Dann“): Einstellungsseite mit Regeln, Probelauf und Protokoll – ausgeführt wird am Server. */
import { lazy, Suspense } from 'react';
import { Workflow } from 'lucide-react';
import { Skeleton } from '@/components/ui';
import type { WebModule } from '@/modules/types';

const SettingsLazy = lazy(() => import('./AutomationsSettings').then((m) => ({ default: m.AutomationsSettings })));

function AutomationsSettingsRoute() {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
      <SettingsLazy />
    </Suspense>
  );
}

const mod: WebModule = {
  id: 'automations',
  feature: 'automations',
  isActive: ({ app }) => !!app.user && !app.user.isGuest,
  settings: [{ id: 'automations', label: 'Automationen', icon: Workflow, order: 65.5, component: AutomationsSettingsRoute }],
};

export default mod;
