/**
 * KI-Aktionen in der Leseansicht: Zusammenfassen, Antwort vorschlagen, Aufgaben extrahieren.
 */
import { useState } from 'react';
import { toast } from 'sonner';
import { Sparkles } from 'lucide-react';
import type { AiAction, AiReplyContextRequest, AiRequest } from '@tellr/shared';
import { Button, Dropdown, IconButton } from '@/components/ui';
import type { MessageExtensionProps } from '@/features/mail/extension-types';
import { useMailActions } from '@/features/mail/actions';
import { htmlToPlain } from '@/features/mail/sanitize';
import { isEncryptedMessage } from '@/features/mail/components/MessageBody';
import { AiResultModal, useAiDefaults } from './AiResultModal';
import { ReplyDialog, type ReplyOptions } from './ReplyDialog';
import { browserTimeZone } from './sources';
import { openAiChat } from './chat-store';
import { useEncryptedAiGuard } from './encrypted-guard';

const TITLES: Partial<Record<AiAction, string>> = {
  summarize: 'Zusammenfassung',
  reply: 'Antwortvorschlag',
  extract_tasks: 'Aufgaben & Termine',
};

export function AiMessageActions({ accountId, folderId, message }: MessageExtensionProps) {
  const defaults = useAiDefaults();
  const actions = useMailActions();
  const [request, setRequest] = useState<AiRequest | null>(null);
  const [contextRequest, setContextRequest] = useState<AiReplyContextRequest | null>(null);
  const [askReply, setAskReply] = useState(false);
  // Entschlüsselte Nachricht: nur nach ausdrücklicher Bestätigung an den KI-Dienst
  const guard = useEncryptedAiGuard();
  const encrypted = isEncryptedMessage(message);

  const mailText = () => {
    const body = message.text || (message.html ? htmlToPlain(message.html) : '');
    return `Von: ${message.from?.name ?? ''} <${message.from?.address ?? ''}>\nBetreff: ${message.subject}\nDatum: ${message.date}\n\n${body}`.slice(0, 16_000);
  };

  const run = async (action: AiAction, instruction?: string, reply?: ReplyOptions) => {
    if (!(await guard.allow(encrypted))) return;
    const text = mailText();
    // Antwortvorschlag mit Hintergrund (frühere Antworten, Wissensquellen)
    setContextRequest(
      reply && (reply.pastReplies || reply.sources.length)
        ? { text, from: message.from?.address, subject: message.subject, pastReplies: reply.pastReplies, sources: reply.sources, timeZone: browserTimeZone(), accountId }
        : null,
    );
    // Modell nur bei ausdrücklicher Wahl: Vorgabe des Benutzers bzw. des Postfachs setzt der Server (KI-Server des Kontos)
    setRequest({ action, text, instruction, language: defaults.language, html: true, accountId });
  };

  const openChat = async () => {
    if (!(await guard.allow(encrypted, { stored: true }))) return;
    openAiChat({
      key: `message|${accountId}|${folderId}|${message.id}`,
      context: { kind: 'message', title: message.subject, text: mailText() },
      replyTo: { detail: message, ref: { accountId, folderId, id: message.id } },
    });
  };

  return (
    <>
      <Dropdown
        trigger={
          <IconButton label="KI-Assistent" size="icon-sm" className="text-primary">
            <Sparkles className="h-4 w-4" />
          </IconButton>
        }
        items={[
          { label: 'Zusammenfassen', onClick: () => void run('summarize') },
          { label: 'Antwort vorschlagen …', onClick: () => setAskReply(true) },
          { label: 'Aufgaben & Termine erkennen', onClick: () => void run('extract_tasks') },
          { divider: true, label: '' },
          { label: 'Im KI-Chat fragen …', onClick: () => void openChat() },
        ]}
      />
      {guard.dialog}
      <ReplyDialog open={askReply} title="Antwort vorschlagen" onClose={() => setAskReply(false)} onSubmit={(o) => void run('reply', o.instruction, o)} />
      <AiResultModal
        open={!!request}
        request={request}
        contextRequest={request?.action === 'reply' ? contextRequest : null}
        title={request ? (TITLES[request.action] ?? 'KI-Assistent') : ''}
        onClose={() => setRequest(null)}
        renderActions={(result, done) =>
          request?.action === 'reply' ? (
            <Button
              variant="primary"
              disabled={!done}
              onClick={() => {
                actions.reply(message, { accountId, folderId, id: message.id }, 'reply', result);
                setRequest(null);
              }}
            >
              Als Antwort öffnen
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!done}
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(htmlToPlain(result));
                  toast.success('In die Zwischenablage kopiert');
                } catch {
                  toast.error('Kopieren nicht möglich');
                }
              }}
            >
              Kopieren
            </Button>
          )
        }
      />
    </>
  );
}
