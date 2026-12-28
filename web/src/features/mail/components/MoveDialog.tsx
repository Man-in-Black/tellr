import { useMemo, useState } from 'react';
import { Folder } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Input, Modal, Select, Spinner } from '@/components/ui';
import { buildFolderTree, flattenTree, folderLabel } from '../api';
import { useFolders, useMailAccounts } from '../hooks';
import { FolderIcon } from './FolderIcon';

/** Zielordner wählen: beim Verschieben innerhalb des Kontos, beim Kopieren (`copy`) in einem beliebigen Konto */
export function MoveDialog({
  open,
  copy,
  accountId: sourceAccountId,
  excludeFolderId,
  onClose,
  onPick,
}: {
  open: boolean;
  copy?: boolean;
  accountId: string | undefined;
  excludeFolderId?: string;
  onClose: () => void;
  onPick: (folderId: string, accountId: string, label: string) => void;
}) {
  const accounts = useMailAccounts();
  const [picked, setPicked] = useState<string>();
  const accountId = (copy && picked) || sourceAccountId;
  const { data, isLoading } = useFolders(open ? accountId : undefined);
  const [filter, setFilter] = useState('');
  const nodes = useMemo(() => flattenTree(buildFolderTree(data?.folders ?? [])), [data]);
  const mailboxes = data?.mailboxes ?? [];
  const list = nodes.filter((n) => n.folder.selectable !== false && (accountId !== sourceAccountId || n.folder.id !== excludeFolderId) && folderLabel(n.folder).toLowerCase().includes(filter.toLowerCase()));
  return (
    <Modal open={open} onClose={onClose} title={copy ? 'Kopieren nach …' : 'Verschieben nach …'} size="md">
      {copy && accounts.length > 1 && (
        <Select aria-label="Konto" value={accountId} onChange={(e) => setPicked(e.target.value)} className="mb-3">
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.name === a.email ? a.email : `${a.name} (${a.email})`}
            </option>
          ))}
        </Select>
      )}
      <Input placeholder="Ordner suchen …" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus className="mb-3" />
      {isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : (
        <div className="max-h-[50vh] overflow-auto">
          {list.map((n) => {
            const mb = mailboxes.length > 1 ? mailboxes.find((m) => m.id === n.folder.mailboxId) : undefined;
            return (
              <button
                key={n.folder.id}
                type="button"
                onClick={() => {
                  if (accountId) onPick(n.folder.id, accountId, folderLabel(n.folder));
                  onClose();
                }}
                className={cn('flex w-full items-center gap-2 rounded-md py-1.5 pr-3 text-left text-sm hover:bg-hover')}
                style={{ paddingLeft: 12 + (filter ? 0 : n.depth * 16) }}
              >
                {n.folder.role !== 'other' ? <FolderIcon role={n.folder.role} className="h-4 w-4 text-muted" /> : <Folder className="h-4 w-4 text-muted" />}
                <span className="truncate">{folderLabel(n.folder)}</span>
                {mb && <span className="ml-auto truncate text-xs text-muted">{mb.name}</span>}
              </button>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
