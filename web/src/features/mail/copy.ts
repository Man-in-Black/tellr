/** Nachrichten kopieren (auch in andere Postfächer): Aufruf mit Rückmeldung und Erkennung beim Ziehen */
import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { FolderListResult, MailFolder } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { copyMessages, mailKeys, type MessageRef } from './api';

/** Gerade gezogene Nachrichten – der Inhalt von dataTransfer ist während des Ziehens nicht lesbar */
let dragged: MessageRef[] = [];
export const setDraggedMessages = (refs: MessageRef[]) => void (dragged = refs);
export const draggedMessages = () => dragged;

/** Strg (Mac: Alt) beim Ziehen = kopieren statt verschieben */
export const copyKey = (e: { ctrlKey: boolean; altKey: boolean }) => e.ctrlKey || e.altKey;

/**
 * Liegt die Nachricht in einem anderen Postfach als der Zielordner (anderes Konto oder freigegebenes Postfach)?
 * Dorthin lässt sich nur kopieren.
 */
export function inOtherMailbox(qc: QueryClient, ref: MessageRef, accountId: string, folder: MailFolder): boolean {
  if (ref.accountId !== accountId) return true;
  const source = qc.getQueryData<FolderListResult>(mailKeys.folders(accountId))?.folders.find((f) => f.id === ref.folderId);
  return !!source && source.mailboxId !== folder.mailboxId;
}

const count = (n: number) => `${n} ${n === 1 ? 'Nachricht' : 'Nachrichten'}`;

/** Kopieren mit Lade-, Erfolgs- und Fehlermeldung */
export async function copyWithToast(qc: QueryClient, refs: MessageRef[], accountId: string, folderId: string, label: string) {
  const id = toast.loading(`${count(refs.length)} ${refs.length === 1 ? 'wird' : 'werden'} kopiert …`);
  try {
    const { copied, failed, error } = await copyMessages(qc, refs, accountId, folderId);
    if (failed) toast.warning(`${count(copied)} kopiert, ${failed} fehlgeschlagen${error ? `: ${error}` : ''}`, { id });
    else toast.success(`${count(copied)} kopiert nach „${label}“`, { id });
  } catch (err) {
    toast.error(errorMessage(err), { id });
  }
}
