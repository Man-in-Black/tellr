/**
 * Verfassen: Antwort auf eine Team-Mail meldet „antwortet gerade“ und warnt, wenn
 * jemand anderes gleichzeitig antwortet oder die Mail bereits übernommen hat.
 */
import { AlertTriangle } from 'lucide-react';
import { useAppInfo } from '@/lib/queries';
import type { ComposerExtensionProps } from '@/features/mail/extension-types';
import { useTeamItem } from './api';
import { PresenceHint } from './parts';
import { usePresenceHeartbeat } from './parts';

export function TeamComposerPresence({ draft }: ComposerExtensionProps) {
  const replying = draft.mode === 'reply' || draft.mode === 'replyAll';
  const team = replying ? draft.original?.team : undefined;
  const me = useAppInfo().data?.user?.id;
  const { data } = useTeamItem(team);
  usePresenceHeartbeat(team, 'replying');
  if (!team || !data) return null;
  const others = data.presence.filter((p) => p.userId !== me && p.mode === 'replying');
  const assignee = data.info.assigneeId && data.info.assigneeId !== me ? data.members.find((m) => m.id === data.info.assigneeId) : undefined;
  if (!others.length && !assignee) return null;
  return (
    <span className="inline-flex min-w-0 items-center gap-2 text-xs">
      {others.length > 0 ? (
        <PresenceHint presence={others} members={data.members} />
      ) : (
        assignee && (
          <span className="inline-flex items-center gap-1 text-warning" title="Im Team-Posteingang zugewiesen">
            <AlertTriangle className="h-3.5 w-3.5" />
            Zuständig: {assignee.name}
          </span>
        )
      )}
    </span>
  );
}
