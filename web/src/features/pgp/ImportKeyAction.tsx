/** „PGP-Schlüssel übernehmen“ an Mail-Anhängen mit öffentlichem Schlüssel (application/pgp-keys bzw. *.asc) */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound } from 'lucide-react';
import type { PgpContactKey } from '@tellr/shared';
import { Button, Spinner, useConfirm } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import type { AttachmentExtensionProps } from '@/features/mail/extension-types';
import { saveKeyWithConfirm } from './replace';

const isKey = (a: AttachmentExtensionProps['attachment']) =>
  /application\/pgp-keys/i.test(a.contentType) || (/\.(asc|key)$/i.test(a.filename) && !/^(signature|encrypted)\.asc$/i.test(a.filename) && a.size < 500_000);

export function ImportKeyAction({ attachment, msgRef }: AttachmentExtensionProps) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const { confirm, dialog } = useConfirm();
  if (!isKey(attachment)) return null;
  const run = async () => {
    setBusy(true);
    try {
      const saved = await saveKeyWithConfirm(
        (confirmed) =>
          api<PgpContactKey[]>('/pgp/contacts/from-attachment', {
            method: 'POST',
            body: { accountId: msgRef.accountId, folderId: msgRef.folderId, messageId: msgRef.id, attachmentId: attachment.id, confirmed },
          }),
        confirm,
      );
      if (!saved) return;
      toast.success(`PGP-Schlüssel übernommen: ${[...new Set(saved.map((s) => s.email))].join(', ')}`);
      void qc.invalidateQueries({ queryKey: ['pgp'] });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
    {dialog}
    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void run()} disabled={busy} icon={busy ? <Spinner className="h-3 w-3" /> : <KeyRound className="h-3.5 w-3.5" />}>
      Schlüssel übernehmen
    </Button>
    </>
  );
}
