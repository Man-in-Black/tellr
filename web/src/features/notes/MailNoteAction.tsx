/**
 * „Als Notiz speichern“ für E-Mails (Nachrichtenansicht und Rechtsklick in der Mailliste): legt eine Notiz mit dem
 * Betreff als Titel und dem aufbereiteten Inhalt an (s. mail-content.ts) und merkt sich die Mail (Link zurück).
 */
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { NotebookPen } from 'lucide-react';
import type { MessageDetail, MessageSummary } from '@tellr/shared';
import { IconButton, useConfirm, type MenuItem } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { attachmentUrl, toRef } from '@/features/mail/api';
import { isEncryptedMessage } from '@/features/mail/components/MessageBody';
import type { MessageExtensionProps } from '@/features/mail/extension-types';
import { cleanSubject, mailSource } from '@/features/mail/mail-source';
import { applyNote, createNote } from './api';
import { embedImages } from './embed-images';
import { mailNoteContent } from './mail-content';

/** Kleinere eingebettete Bilder sind fast immer Symbole oder Trenner */
const MIN_IMAGE_BYTES = 8_000;

function useSaveMailNote() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { confirm, dialog } = useConfirm();

  const save = async (accountId: string, folderId: string, message: MessageDetail) => {
    if (
      isEncryptedMessage(message) &&
      !(await confirm('Diese Nachricht ist verschlüsselt. In der Notiz steht ihr Inhalt entschlüsselt auf dem Server. Trotzdem übernehmen?', { danger: true }))
    )
      return;
    try {
      const src = mailSource(accountId, folderId, message);
      const { html, quoteRemoved } = mailNoteContent(message, src.fromLabel);
      const ref = { ...toRef(message), accountId, folderId };
      const content = await embedImages(html, (cid) => {
        let id = cid.slice(4);
        try {
          id = decodeURIComponent(id);
        } catch {
          /* kein gültiges Percent-Encoding */
        }
        id = id.replace(/^<|>$/g, '').toLowerCase();
        const a = message.attachments.find((x) => x.contentId?.toLowerCase() === id);
        return a && a.size >= MIN_IMAGE_BYTES ? attachmentUrl(ref, a.id, true) : null;
      });
      const n = await createNote({ title: cleanSubject(src.subject).slice(0, 500), content, mailRef: src.ref });
      applyNote(qc, n);
      toast.success('Als Notiz gespeichert', {
        description: quoteRemoved ? 'Ohne den zitierten Verlauf – die ganze E-Mail ist in der Notiz verlinkt.' : undefined,
        action: { label: 'Öffnen', onClick: () => navigate(`/notes?id=${encodeURIComponent(n.id)}`) },
      });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return { save, dialog };
}

export function MailNoteAction({ accountId, folderId, message }: MessageExtensionProps) {
  const { save, dialog } = useSaveMailNote();
  const [busy, setBusy] = useState(false);
  return (
    <>
      <IconButton
        label="Als Notiz speichern"
        size="icon-sm"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void save(accountId, folderId, message).finally(() => setBusy(false));
        }}
      >
        <NotebookPen className="h-4 w-4" />
      </IconButton>
      {dialog}
    </>
  );
}

/** Rechtsklick in der Mailliste: lädt die ganze Mail und speichert sie als Notiz */
export function useMailNoteMenu(load: (m: MessageSummary) => Promise<MessageDetail>) {
  const enabled = useFeature('notes');
  const { save, dialog } = useSaveMailNote();
  const items = (m: MessageSummary): MenuItem[] =>
    enabled
      ? [
          {
            label: 'Als Notiz speichern',
            icon: <NotebookPen />,
            onClick: () =>
              void load(m).then(
                (detail) => save(m.accountId, m.folderId, detail),
                (err) => toast.error(errorMessage(err)),
              ),
          },
        ]
      : [];
  return { items, dialog };
}
