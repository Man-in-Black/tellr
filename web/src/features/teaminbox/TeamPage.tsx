/**
 * Übersicht des Team-Posteingangs über alle eigenen Team-Postfächer (zugewiesene, offene, erledigte Mails)
 * und Ziel von Links aus Benachrichtigungen (?box=&key=): sucht die Nachricht im eigenen Postfach und öffnet sie.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Inbox, MessageSquare, Users } from 'lucide-react';
import type { TeamOverviewFilter, TeamOverviewItem } from '@tellr/shared';
import { Avatar, EmptyState, PageHeader, Spinner, Tabs } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useAppInfo } from '@/lib/queries';
import { formatListDate } from '@/lib/utils';
import { relativeTime } from '@/features/profile/format';
import { folderUrl, fromB64url, messageUrl } from '@/features/mail/links';
import { fetchOverview, locateTeamItem, teamKeys, useTeamInboxes, useTeamMembers } from './api';
import { TeamStatusBadge } from './parts';

const FILTERS: { value: TeamOverviewFilter; label: string }[] = [
  { value: 'mine', label: 'Mir zugewiesen' },
  { value: 'unassigned', label: 'Nicht zugewiesen' },
  { value: 'open', label: 'Offen' },
  { value: 'done', label: 'Erledigt' },
  { value: 'all', label: 'Alle' },
];

/** Nachricht im eigenen Postfach öffnen (genau, sonst Posteingang des Team-Postfachs mit Betreffsuche) */
async function openItem(navigate: ReturnType<typeof useNavigate>, boxId: string, key: string, replace = false) {
  const loc = await locateTeamItem(boxId, key);
  if (loc.kind === 'message') navigate(messageUrl({ accountId: loc.accountId, folderId: loc.folderId, id: loc.id }), { replace });
  else {
    navigate(`${folderUrl(loc.accountId, loc.folderId)}${loc.search ? `?q=${encodeURIComponent(loc.search)}` : ''}`, { replace });
    toast.info('Nachricht im Posteingang des Team-Postfachs gesucht', { description: 'Sie wurde in diesem Browser noch nicht geladen.' });
  }
}

export function TeamPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const box = params.get('box');
  const key = params.get('key');

  // Link aus einer Benachrichtigung: direkt zur Nachricht
  const [openError, setOpenError] = useState<string | null>(null);
  const started = useRef<string | null>(null);
  useEffect(() => {
    if (!box || !key || started.current === `${box}/${key}`) return;
    started.current = `${box}/${key}`;
    const k = fromB64url(key);
    if (!k) return setOpenError('Ungültiger Link');
    openItem(navigate, box, k, true).catch((err) => setOpenError(errorMessage(err)));
  }, [box, key, navigate]);

  const filter = (params.get('filter') as TeamOverviewFilter) || 'mine';
  const { data: boxes, isLoading: boxesLoading } = useTeamInboxes();
  const members = useTeamMembers();
  const me = useAppInfo().data?.user?.id;
  const { data: items, isLoading } = useQuery({ queryKey: teamKeys.overview(filter), queryFn: () => fetchOverview(filter), enabled: !!boxes?.length && !box });
  const boxName = (id: string) => boxes?.find((b) => b.id === id)?.name ?? '';

  if (box && key) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        {openError ? (
          <EmptyState icon={<Users />} title="Nachricht nicht gefunden">
            {openError}
          </EmptyState>
        ) : (
          <Spinner />
        )}
      </div>
    );
  }

  const open = (it: TeamOverviewItem) => void openItem(navigate, it.boxId, it.key).catch((err) => toast.error(errorMessage(err)));

  return (
    <div className="mx-auto h-full w-full max-w-4xl overflow-y-auto p-4 sm:p-6">
      <PageHeader
        icon={<Users />}
        title="Team-Posteingang"
        description="Mails aus gemeinsamen Postfächern, die zugewiesen, mit Status versehen oder kommentiert wurden. Zuweisen und kommentieren lässt sich direkt in der Mail."
      />
      {boxesLoading ? (
        <div className="flex justify-center p-8">
          <Spinner />
        </div>
      ) : !boxes?.length ? (
        <EmptyState icon={<Users />} title="Kein Team-Postfach">
          Du bist in keinem Team-Postfach Mitglied – oder hast das gemeinsame Postfach noch nicht in einem eigenen Konto eingebunden
          (z. B. als freigegebenes Postfach beim Microsoft-Konto).
        </EmptyState>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <Tabs
              value={filter}
              onChange={(f) => {
                const sp = new URLSearchParams(params);
                sp.set('filter', f);
                setParams(sp, { replace: true });
              }}
              tabs={FILTERS}
            />
            <span className="text-xs text-muted">{boxes.map((b) => `${b.name} (${b.address})`).join(' · ')}</span>
          </div>
          {isLoading ? (
            <div className="flex justify-center p-8">
              <Spinner />
            </div>
          ) : !items?.length ? (
            <EmptyState icon={<Inbox />} title="Nichts gefunden">
              {filter === 'mine' ? 'Dir ist gerade keine offene Mail zugewiesen.' : 'Keine Mails mit diesem Stand.'}
            </EmptyState>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface">
              {items.map((it) => {
                const assignee = it.assigneeId ? members.get(it.assigneeId) : undefined;
                return (
                  <li key={`${it.boxId}\n${it.key}`}>
                    <button type="button" className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-hover" onClick={() => open(it)}>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium">{it.subject || '(ohne Betreff)'}</span>
                          <TeamStatusBadge status={it.status} className="shrink-0" />
                          {it.comments > 0 && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 text-[11px] text-muted">
                              <MessageSquare className="h-3 w-3" />
                              {it.comments}
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs text-muted">
                          {[it.fromName || it.from, boxName(it.boxId), it.date ? formatListDate(it.date) : null].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2 text-xs text-muted">
                        <span title={new Date(it.updatedAt).toLocaleString('de-DE')}>{relativeTime(it.updatedAt)}</span>
                        {it.assigneeId ? (
                          <span title={`Zuständig: ${assignee ? (assignee.id === me ? 'ich' : assignee.name) : 'unbekannt'}`}>
                            <Avatar name={assignee?.name ?? '?'} email={assignee?.email} src={assignee?.avatarUrl} size={22} />
                          </span>
                        ) : (
                          <span className="w-[22px]" />
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
