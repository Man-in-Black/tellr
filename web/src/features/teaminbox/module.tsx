/**
 * Team-Posteingang: gemeinsame Postfächer im Team bearbeiten – Zuweisung, Status, interne Kommentare,
 * Kollisionshinweis. Erweitert Mailliste (Kennzeichen, Filter), Leseansicht (Banner, „Übernehmen“) und
 * Verfassen („antwortet gerade“); dazu Übersicht unter /teaminbox und die Verwaltung im Admin-Bereich.
 */
import { lazy, Suspense } from 'react';
import { Users } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { Skeleton } from '@/components/ui';
import { TeamBanner, TeamTakeOverAction } from './TeamBanner';
import { TeamComposerPresence } from './TeamComposer';
import { TEAM_FILTERS, TeamListBadge, TeamListMenu } from './TeamList';
import { TeamService } from './TeamService';

const PageLazy = lazy(() => import('./TeamPage').then((m) => ({ default: m.TeamPage })));
const AdminLazy = lazy(() => import('./TeamAdmin').then((m) => ({ default: m.TeamAdmin })));
const Fallback = () => <Skeleton className="h-40 w-full rounded-2xl" />;

function TeamRoute() {
  return (
    <Suspense fallback={<Fallback />}>
      <PageLazy />
    </Suspense>
  );
}

function TeamAdminSection() {
  return (
    <Suspense fallback={<Fallback />}>
      <AdminLazy />
    </Suspense>
  );
}

const mod: WebModule = {
  id: 'teaminbox',
  feature: 'teaminbox',
  // Ohne eigene Navigation: erreichbar über das Filtermenü der Mailliste und Benachrichtigungen
  routes: [{ path: 'teaminbox/*', element: <TeamRoute /> }],
  admin: [{ id: 'teaminbox', label: 'Team-Postfächer', icon: Users, order: 59, component: TeamAdminSection, permission: 'teaminbox.manage' }],
  messageBanners: [TeamBanner],
  messageActions: [TeamTakeOverAction],
  composerOptions: [TeamComposerPresence],
  messageListBadges: [TeamListBadge],
  messageListFilters: TEAM_FILTERS,
  messageListToolbar: [TeamListMenu],
  services: [TeamService],
};

export default mod;
