import { Building2, DatabaseBackup, KeyRound, KeySquare, LayoutDashboard, Puzzle, ScrollText, Server, Shield, SlidersHorizontal, Users, UsersRound } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { useExtensions } from '@/modules/context';
import { SectionLayout } from '@/layout/SectionLayout';
import { useAppInfo } from '@/lib/queries';
import { canSeeAdminSection, hasAdminAccess } from '@/lib/permissions';
import { OverviewSection } from './OverviewSection';
import { UsersSection } from './UsersSection';
import { PoliciesSection } from './PoliciesSection';
import { AuditSection } from './AuditSection';
import { SystemSection } from './SystemSection';
import { ServicesSection } from './ServicesSection';
import { ModulesSection } from './ModulesSection';
import { GuestsSection } from './GuestsSection';
import { BackupSection } from './BackupSection';
import { RolesSection } from './RolesSection';
import { TenantsSection } from './TenantsSection';
import { TENANT_ADMIN_PERMISSION } from '@tellr/shared';

/** Admin-Bereich: eigene Abschnitte + Abschnitte anderer Module (`admin`-Erweiterungspunkt, z. B. Integrationen) */
function AdminPage() {
  const user = useAppInfo().data?.user;
  // Ohne Super-Admin nur die Abschnitte, für die eine Rolle Berechtigungen gibt
  const sections = useExtensions('admin').filter((s) => canSeeAdminSection(user, s));
  return <SectionLayout title="Admin-Bereich" subtitle="Verwaltung & Sicherheit" icon={<Shield />} basePath="/admin" sections={sections} />;
}

const mod: WebModule = {
  id: 'admin',
  isActive: ({ app }) => hasAdminAccess(app.user),
  nav: [{ path: 'admin', label: 'Admin', icon: Shield, order: 90 }],
  routes: [{ path: 'admin/*', element: <AdminPage /> }],
  admin: [
    { id: 'overview', label: 'Übersicht', icon: LayoutDashboard, order: 0, component: OverviewSection },
    // Mandanten-Admins (Berechtigung users.manage) sehen Benutzer und Audit-Log ihres Mandanten
    { id: 'users', label: 'Benutzer', icon: Users, order: 10, component: UsersSection, permission: TENANT_ADMIN_PERMISSION },
    { id: 'tenants', label: 'Mandanten', icon: Building2, order: 10.5, component: TenantsSection },
    { id: 'guests', label: 'Gäste & Gruppen', icon: UsersRound, order: 11, component: GuestsSection },
    { id: 'roles', label: 'Rollen', icon: KeySquare, order: 11.5, component: RolesSection },
    { id: 'modules', label: 'Module', icon: Puzzle, order: 12, component: ModulesSection },
    { id: 'services', label: 'Dienste & Anmeldung', icon: KeyRound, order: 15, component: ServicesSection },
    { id: 'policies', label: 'Richtlinien', icon: SlidersHorizontal, order: 20, component: PoliciesSection },
    { id: 'audit', label: 'Audit-Log', icon: ScrollText, order: 30, component: AuditSection, permission: TENANT_ADMIN_PERMISSION },
    { id: 'backup', label: 'Konfiguration sichern', icon: DatabaseBackup, order: 35, component: BackupSection },
    { id: 'system', label: 'System', icon: Server, order: 40, component: SystemSection },
  ],
};

export default mod;
