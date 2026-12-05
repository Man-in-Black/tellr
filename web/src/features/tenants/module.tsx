/**
 * Admin → Mandanten (nur Super-Admins, Server-Modul „tenants“). Ohne das Modul gibt es nur den Standardmandanten.
 */
import { Building2 } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { TenantsSection } from './TenantsSection';

const mod: WebModule = {
  id: 'tenants',
  // Ohne permission: nur für Super-Admins sichtbar (canSeeAdminSection)
  isActive: ({ app }) => !!app.user?.isAdmin && app.modules.some((m) => m.id === 'tenants'),
  admin: [{ id: 'tenants', label: 'Mandanten', icon: Building2, order: 10.5, component: TenantsSection }],
};

export default mod;
