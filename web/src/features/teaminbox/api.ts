import { useQuery, type QueryClient } from '@tanstack/react-query';
import type {
  MessageSummary,
  TeamComment,
  TeamInbox,
  TeamInboxAdmin,
  TeamInboxDirectory,
  TeamInboxInfo,
  TeamInboxInput,
  TeamItemDetail,
  TeamLocation,
  TeamMember,
  TeamMessageMeta,
  TeamOverviewFilter,
  TeamOverviewItem,
  TeamPresence,
  TeamPresenceMode,
  TeamStatus,
  ThreadResult,
} from '@tellr/shared';
import { api } from '@/lib/api';
import { mailKeys, type ListPage } from '@/features/mail/api';
import { useFeature } from '@/lib/queries';

export const teamKeys = {
  all: ['teaminbox'] as const,
  mine: ['teaminbox', 'mine'] as const,
  item: (boxId: string, key: string) => ['teaminbox', 'item', boxId, key] as const,
  overview: (filter: TeamOverviewFilter) => ['teaminbox', 'overview', filter] as const,
  adminBoxes: ['teaminbox', 'admin', 'boxes'] as const,
  adminDirectory: ['teaminbox', 'admin', 'directory'] as const,
};

/** Eigene Team-Postfächer (Mitglied + eingebunden) – leer ohne Modul */
export function useTeamInboxes() {
  const enabled = useFeature('teaminbox');
  return useQuery({ queryKey: teamKeys.mine, queryFn: () => api<TeamInbox[]>('/teaminbox/mine'), enabled, staleTime: 60_000 });
}

/** Alle möglichen Zuständigen über alle eigenen Team-Postfächer (für Avatare in der Liste) */
export function useTeamMembers(): Map<string, TeamMember> {
  const { data } = useTeamInboxes();
  const map = new Map<string, TeamMember>();
  for (const b of data ?? []) for (const m of b.members) map.set(m.id, m);
  return map;
}

export function useTeamItem(team: Pick<TeamInboxInfo, 'boxId' | 'key'> | undefined) {
  return useQuery({
    queryKey: teamKeys.item(team?.boxId ?? '', team?.key ?? ''),
    queryFn: () => api<TeamItemDetail>('/teaminbox/item', { query: { boxId: team!.boxId, key: team!.key } }),
    enabled: !!team,
    staleTime: 30_000,
  });
}

/** Angaben zur Nachricht für Übersicht und Benachrichtigungen */
export const metaOf = (m: Pick<MessageSummary, 'subject' | 'from' | 'date'>): TeamMessageMeta => ({
  subject: m.subject?.slice(0, 500) || undefined,
  from: m.from?.address?.slice(0, 320) || undefined,
  fromName: m.from?.name?.slice(0, 200) || undefined,
  date: m.date?.slice(0, 40) || undefined,
});

export function updateTeamItem(
  qc: QueryClient,
  team: Pick<TeamInboxInfo, 'boxId' | 'key'>,
  patch: { assigneeId?: string | null; status?: TeamStatus },
  meta?: TeamMessageMeta,
) {
  return api<TeamInboxInfo>('/teaminbox/item', { method: 'POST', body: { boxId: team.boxId, key: team.key, ...patch, meta } }).then((info) => {
    applyTeamInfo(qc, info);
    void qc.invalidateQueries({ queryKey: teamKeys.item(info.boxId, info.key) });
    return info;
  });
}

export const addTeamComment = (team: Pick<TeamInboxInfo, 'boxId' | 'key'>, text: string, meta?: TeamMessageMeta) =>
  api<TeamComment>('/teaminbox/comments', { method: 'POST', body: { boxId: team.boxId, key: team.key, text, meta } });

export const deleteTeamComment = (id: string) => api(`/teaminbox/comments/${encodeURIComponent(id)}`, { method: 'DELETE' });

export const fetchOverview = (filter: TeamOverviewFilter) => api<TeamOverviewItem[]>('/teaminbox/overview', { query: { filter } });

export const locateTeamItem = (boxId: string, key: string) => api<TeamLocation>('/teaminbox/locate', { query: { boxId, key } });

/* ───────────── Anwesenheit ───────────── */

/** Kennung dieses Browser-Tabs (mehrere Tabs desselben Benutzers getrennt zählen) */
export const TAB_ID = (() => {
  try {
    return crypto.randomUUID().slice(0, 32);
  } catch {
    return Math.random().toString(36).slice(2, 18);
  }
})();

export const sendPresence = (boxId: string, key: string, mode: TeamPresenceMode | null) =>
  api<{ presence: TeamPresence[] }>('/teaminbox/presence', { method: 'POST', body: { boxId, key, tabId: TAB_ID, mode } });

/** Beim Schließen des Tabs: Anfrage überlebt das Entladen (keepalive) */
export function sendPresenceOnUnload(boxId: string, key: string) {
  try {
    void fetch('/api/teaminbox/presence', {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'tellr' },
      body: JSON.stringify({ boxId, key, tabId: TAB_ID, mode: null }),
    });
  } catch {
    /* verfällt serverseitig von selbst */
  }
}

/* ───────────── Caches der Mailliste ───────────── */

type ListData = { pages: ListPage[]; pageParams: unknown[] };

/** Neuen Teamzustand in alle Listen, Unterhaltungen und geöffneten Nachrichten übernehmen */
export const applyTeamInfo = (qc: QueryClient, info: TeamInboxInfo) => patchTeam(qc, info.boxId, info.key, info);

/** Teamzustand (oder einen Teil davon, z. B. die Kommentarzahl) in die Mail-Caches übernehmen */
export function patchTeam(qc: QueryClient, boxId: string, key: string, patch: Partial<TeamInboxInfo>) {
  const fix = <M extends MessageSummary>(m: M): M => {
    const t = m.team;
    if (!t || t.boxId !== boxId || t.key !== key) return m;
    const next = { ...t, ...patch, boxId, key };
    return next.status === t.status && next.assigneeId === t.assigneeId && next.comments === t.comments ? m : { ...m, team: next };
  };
  qc.setQueriesData<ListData>({ queryKey: mailKeys.lists }, (data) => {
    if (!data?.pages?.some((p) => p.items.some((m) => fix(m) !== m))) return data;
    return { ...data, pages: data.pages.map((p) => ({ ...p, items: p.items.map(fix) })) };
  });
  qc.setQueriesData<ThreadResult>({ queryKey: mailKeys.threads }, (data) => (data?.items?.some((m) => fix(m) !== m) ? { ...data, items: data.items.map(fix) } : data));
  qc.setQueriesData<MessageSummary>({ queryKey: ['mail', 'message'] }, (d) => (d && typeof d === 'object' && 'team' in d ? fix(d) : d));
}

/* ───────────── Verwaltung ───────────── */

export const fetchAdminBoxes = () => api<TeamInboxAdmin[]>('/teaminbox/admin/boxes');
/** Auswahl Benutzer/Gruppen eines Mandanten (tenantId nur für Super-Admins; sonst der eigene Mandant) */
export const fetchAdminDirectory = (tenantId?: string) => api<TeamInboxDirectory>('/teaminbox/admin/directory', { query: { tenantId: tenantId ?? '' } });
export const createBox = (input: TeamInboxInput) => api<TeamInboxAdmin>('/teaminbox/admin/boxes', { method: 'POST', body: input });
export const updateBox = (id: string, input: TeamInboxInput) => api<TeamInboxAdmin>(`/teaminbox/admin/boxes/${encodeURIComponent(id)}`, { method: 'PUT', body: input });
export const deleteBox = (id: string) => api(`/teaminbox/admin/boxes/${encodeURIComponent(id)}`, { method: 'DELETE' });
