/**
 * Erweiterungspunkte der Chat-Nachrichten für andere Module (siehe modules/types.ts):
 *  - chatSystemMessages: eigene Karten für Systemnachrichten (z. B. Aufnahme eines Anrufs)
 *  - chatAttachmentExtras: Zusätze unter Datei-Anhängen (z. B. „Transkribieren“ bei Audio)
 */
import type { ChatMessage, ChatSystemEvent, ChatUser } from '@tellr/shared';
import { useExtensions } from '@/modules/context';
import { isExternal } from './api';

/** Karte eines Moduls für diese Systemnachricht – null, wenn kein Modul zuständig ist */
export function useSystemRenderer(event: ChatSystemEvent | null) {
  const renderers = useExtensions('chatSystemMessages');
  return event ? (renderers.find((r) => r.action === event.action)?.component ?? null) : null;
}

export function ChatSystemExtension({ message, event, me, users }: { message: ChatMessage; event: ChatSystemEvent; me: string | undefined; users: Map<string, ChatUser> }) {
  const Comp = useSystemRenderer(event);
  return Comp ? <Comp message={message} event={event} me={me} users={users} /> : null;
}

/** Zusätze der Module unter den (Nicht-Bild-)Anhängen einer Nachricht des Tellr-Chats */
export function ChatAttachmentExtras({ message, mine }: { message: ChatMessage; mine: boolean }) {
  const extras = useExtensions('chatAttachmentExtras');
  if (!extras.length || message.deleted || isExternal(message.conversationId)) return null;
  const files = message.attachments.filter((a) => !a.contentType.startsWith('image/') || a.contentType.includes('svg'));
  if (!files.length) return null;
  return (
    <>
      {files.map((a) => extras.map((Extra, i) => <Extra key={`${a.id}-${i}`} message={message} attachment={a} mine={mine} />))}
    </>
  );
}
