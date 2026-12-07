/**
 * Eintrag „Gemeinsam an Dokument arbeiten …“ im Menü „Anhängen“ der Chat-Eingabe: Datei aus einem Cloud-Speicher
 * wählen. Tellr-Unterhaltung → Dokument-Karte im Verlauf, alle Mitglieder dürfen mitbearbeiten. Verbundene Dienste
 * (Mattermost, Teams, Talk) → Link-Freigabe für die eigene Organisation einschalten und den Link ins Eingabefeld setzen.
 */
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { StorageItem } from '@tellr/shared';
import type { LinkSourceDialogProps } from '@/modules/types';
import { api, errorMessage } from '@/lib/api';
import { isExternal } from '@/features/chat/api';
import { StoragePickerDialog } from '@/features/files/StorageBrowser';
import { openOfficeFile, useOfficeEditable } from './api';
import { officePath } from './OfficeHost';

export function ChatDocSource({ open, onClose, insertLink, conversationId }: LinkSourceDialogProps) {
  const navigate = useNavigate();
  const editable = useOfficeEditable();

  const pick = async (accountId: string, item: StorageItem) => {
    if (!editable(item)) {
      toast.error(`„${item.name}“ lässt sich nicht gemeinsam bearbeiten – bitte eine Word-, Excel-, PowerPoint- oder OpenDocument-Datei wählen`);
      return;
    }
    const t = toast.loading(`„${item.name}“ wird vorbereitet …`);
    try {
      const { fileId } = await openOfficeFile(accountId, item.id);
      const url = `${window.location.origin}${officePath(fileId)}`;
      if (conversationId && !isExternal(conversationId)) {
        await api(`/office/files/${encodeURIComponent(fileId)}/chat`, { body: { conversationId } });
        toast.success(`„${item.name}“ geteilt – alle in der Unterhaltung können mitbearbeiten`, {
          id: t,
          action: { label: 'Öffnen', onClick: () => navigate(officePath(fileId)) },
        });
      } else {
        await api(`/office/files/${encodeURIComponent(fileId)}/link-access`, { method: 'PUT', body: { enabled: true } });
        insertLink(item.name, url);
        toast.success('Link eingefügt – öffnen können ihn alle aus deiner Organisation mit Tellr-Konto', { id: t });
      }
      onClose();
    } catch (err) {
      toast.error(errorMessage(err), { id: t });
    }
  };

  return (
    <StoragePickerDialog
      open={open}
      onClose={onClose}
      mode="file"
      title="Dokument zum gemeinsamen Bearbeiten wählen"
      onPick={(picked) => {
        const first = picked[0];
        if (first) void pick(first.accountId, first.item);
      }}
    />
  );
}
