/** Karte im Tellr-Chat: Dokument zum gemeinsamen Bearbeiten geteilt (Systemnachricht 'office') */
import { useNavigate } from 'react-router-dom';
import { FileText, Pencil } from 'lucide-react';
import type { ChatSystemMessageProps } from '@/modules/types';
import { Button } from '@/components/ui';
import { officePath } from './OfficeHost';
import { useOpenDocs } from './store';

export function OfficeChatCard({ event, users, me }: ChatSystemMessageProps) {
  const navigate = useNavigate();
  const open = useOpenDocs();
  const doc = event.office;
  if (!doc) return null;
  const actor = event.actorId === me ? 'Du' : (users.get(event.actorId)?.name ?? 'Jemand');
  const editing = open.some((d) => d.fileId === doc.fileId);
  return (
    <div className="mx-auto my-1 flex w-full max-w-md items-center gap-3 rounded-xl border border-border bg-surface px-3 py-2.5 shadow-soft">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary-soft text-primary">
        <FileText className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium" title={doc.name}>
          {doc.name}
        </div>
        <div className="text-xs text-muted">{actor} {event.actorId === me ? 'hast' : 'hat'} das Dokument zum gemeinsamen Bearbeiten geteilt</div>
      </div>
      <Button size="sm" variant={editing ? 'secondary' : 'primary'} icon={<Pencil className="h-4 w-4" />} onClick={() => navigate(officePath(doc.fileId))}>
        {editing ? 'Zum Dokument' : 'Bearbeiten'}
      </Button>
    </div>
  );
}
