/**
 * Bausteine des Team-Posteingangs: Status-Kennzeichen, Anwesenheits-Heartbeat und -Hinweis.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, PenLine } from 'lucide-react';
import { TEAM_STATUS_LABELS, type TeamInboxInfo, type TeamMember, type TeamPresence, type TeamPresenceMode, type TeamStatus } from '@tellr/shared';
import { Badge, type BadgeTone } from '@/components/ui';
import { useAppInfo } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { sendPresence, sendPresenceOnUnload, teamKeys } from './api';

export const STATUS_TONES: Record<TeamStatus, BadgeTone> = {
  open: 'neutral',
  progress: 'info',
  waiting: 'warning',
  done: 'success',
};

export function TeamStatusBadge({ status, className }: { status: TeamStatus; className?: string }) {
  return (
    <Badge tone={STATUS_TONES[status]} className={className}>
      {TEAM_STATUS_LABELS[status]}
    </Badge>
  );
}

/** Heartbeat-Intervall (der Server verwirft Einträge nach 50 s ohne Meldung) */
const HEARTBEAT_MS = 20_000;

/**
 * Meldet „sehe mir das an“ bzw. „antworte gerade“, solange die Komponente sichtbar ist.
 * Die Antwort des Servers (aktuelle Anwesenheit) landet im Cache der Nachricht.
 */
export function usePresenceHeartbeat(team: Pick<TeamInboxInfo, 'boxId' | 'key'> | undefined, mode: TeamPresenceMode, active = true) {
  const qc = useQueryClient();
  const boxId = team?.boxId;
  const key = team?.key;
  useEffect(() => {
    if (!boxId || !key || !active) return;
    let stopped = false;
    const beat = () => {
      if (document.visibilityState === 'hidden' && mode === 'viewing') return;
      void sendPresence(boxId, key, mode)
        .then((r) => {
          if (!stopped) qc.setQueryData(teamKeys.item(boxId, key), (d: { presence: TeamPresence[] } | undefined) => (d ? { ...d, presence: r.presence } : d));
        })
        .catch(() => undefined);
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_MS);
    const onUnload = () => sendPresenceOnUnload(boxId, key);
    window.addEventListener('pagehide', onUnload);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('pagehide', onUnload);
      void sendPresence(boxId, key, null).catch(() => undefined);
    };
  }, [boxId, key, mode, active, qc]);
}

/** „Anna sieht sich das gerade an“ / „Anna antwortet gerade“ (ohne mich selbst) */
export function PresenceHint({ presence, members, className }: { presence: TeamPresence[]; members: TeamMember[]; className?: string }) {
  const me = useAppInfo().data?.user?.id;
  const others = presence.filter((p) => p.userId !== me);
  if (!others.length) return null;
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? 'Jemand';
  const replying = others.filter((p) => p.mode === 'replying');
  const viewing = others.filter((p) => p.mode === 'viewing');
  const join = (list: TeamPresence[]) => {
    const names = list.map((p) => name(p.userId));
    return names.length <= 2 ? names.join(' und ') : `${names.slice(0, 2).join(', ')} und ${names.length - 2} weitere`;
  };
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 text-xs', className)}>
      {replying.length > 0 && (
        <span className="inline-flex items-center gap-1 font-medium text-warning">
          <PenLine className="h-3.5 w-3.5" />
          {join(replying)} {replying.length === 1 ? 'antwortet' : 'antworten'} gerade
        </span>
      )}
      {viewing.length > 0 && (
        <span className="inline-flex items-center gap-1 text-muted">
          <Eye className="h-3.5 w-3.5" />
          {join(viewing)} {viewing.length === 1 ? 'sieht' : 'sehen'} sich das gerade an
        </span>
      )}
    </div>
  );
}
