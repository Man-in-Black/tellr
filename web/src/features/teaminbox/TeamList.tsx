/**
 * Mailliste: Kennzeichen (Zuständige, Status, Kommentare) und Filter
 * „Mir zugewiesen“, „Nicht zugewiesen“, „Offen“, „Erledigt“.
 */
import { useNavigate } from 'react-router-dom';
import { LayoutList, MessageSquare, Users } from 'lucide-react';
import { conversationTeam, type MessageSummary } from '@tellr/shared';
import { Avatar, Dropdown, IconButton, type MenuItem } from '@/components/ui';
import { useAppInfo } from '@/lib/queries';
import { cn } from '@/lib/utils';
import type { MessageListBadgeProps, MessageListFilterDef, MessageListToolbarProps } from '@/features/mail/extension-types';
import { useTeamInboxes, useTeamMembers } from './api';
import { TeamStatusBadge } from './parts';

export function TeamListBadge({ messages }: MessageListBadgeProps) {
  const team = conversationTeam(messages);
  const members = useTeamMembers();
  const me = useAppInfo().data?.user?.id;
  if (!team) return null;
  const assignee = team.assigneeId ? members.get(team.assigneeId) : undefined;
  if (!assignee && team.status === 'open' && !team.comments) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {team.status !== 'open' && <TeamStatusBadge status={team.status} className="py-0 leading-4" />}
      {team.comments > 0 && (
        <span className="inline-flex items-center gap-0.5 text-[11px] text-muted" title={`${team.comments} interne Kommentare`}>
          <MessageSquare className="h-3 w-3" />
          {team.comments}
        </span>
      )}
      {team.assigneeId && (
        <span title={`Zuständig: ${assignee ? (assignee.id === me ? 'ich' : assignee.name) : 'unbekannt'}`} className="inline-flex">
          <Avatar name={assignee?.name ?? '?'} email={assignee?.email} src={assignee?.avatarUrl} size={16} className={cn(assignee?.id === me && 'ring-2 ring-primary')} />
        </span>
      )}
    </span>
  );
}

const teamOf = (messages: MessageSummary[]) => conversationTeam(messages);

export const TEAM_FILTERS: (MessageListFilterDef & { label: string })[] = [
  { id: 'team-mine', label: 'Mir zugewiesen', match: (ms, { userId }) => { const t = teamOf(ms); return !!t && !!userId && t.assigneeId === userId && t.status !== 'done'; } },
  { id: 'team-unassigned', label: 'Nicht zugewiesen', match: (ms) => { const t = teamOf(ms); return !!t && !t.assigneeId && t.status !== 'done'; } },
  { id: 'team-open', label: 'Offen (nicht erledigt)', match: (ms) => { const t = teamOf(ms); return !!t && t.status !== 'done'; } },
  { id: 'team-done', label: 'Erledigt', match: (ms) => teamOf(ms)?.status === 'done' },
];

/** Filtermenü in der Werkzeugleiste – nur mit eigenem Team-Postfach */
export function TeamListMenu({ activeFilter, setFilter }: MessageListToolbarProps) {
  const { data: boxes } = useTeamInboxes();
  const navigate = useNavigate();
  if (!boxes?.length) return null;
  const active = TEAM_FILTERS.find((f) => f.id === activeFilter);
  const items: MenuItem[] = [
    { label: <span className="text-xs font-medium uppercase tracking-wide text-muted">Team-Posteingang</span>, disabled: true },
    { label: 'Alle', checked: !active, onClick: () => setFilter(null) },
    ...TEAM_FILTERS.map((f) => ({ label: f.label, checked: active?.id === f.id, onClick: () => setFilter(f.id) })),
    { divider: true, label: '' },
    { label: 'Team-Übersicht öffnen …', icon: <LayoutList />, onClick: () => navigate('/teaminbox') },
  ];
  return (
    <Dropdown
      align="right"
      items={items}
      trigger={
        <IconButton label={active ? `Team-Posteingang: ${active.label}` : 'Team-Posteingang filtern'} size="icon-sm" className={cn('relative', active && 'text-primary')}>
          <Users className="h-4 w-4" />
          {active && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-primary" />}
        </IconButton>
      }
    />
  );
}
