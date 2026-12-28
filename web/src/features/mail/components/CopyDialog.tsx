import { useQueryClient } from '@tanstack/react-query';
import type { MessageRef } from '../api';
import { copyWithToast } from '../copy';
import { MoveDialog } from './MoveDialog';

/** „Kopieren nach …“: Zielordner in einem beliebigen Konto wählen und kopieren */
export function CopyDialog({ refs, onClose }: { refs: MessageRef[] | null; onClose: () => void }) {
  const qc = useQueryClient();
  if (!refs?.length) return null;
  const first = refs[0]!;
  return (
    <MoveDialog
      open
      copy
      accountId={first.accountId}
      excludeFolderId={refs.every((r) => r.folderId === first.folderId) ? first.folderId : undefined}
      onClose={onClose}
      onPick={(folderId, accountId, label) => {
        // Unterhaltungen können schon Nachrichten im Zielordner haben – die nicht verdoppeln
        const todo = refs.filter((r) => r.accountId !== accountId || r.folderId !== folderId);
        if (todo.length) void copyWithToast(qc, todo, accountId, folderId, label);
      }}
    />
  );
}
