import { useMemo, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { MessageDetail, UserSettings } from '@tellr/shared';
import { useSettings, useUpdateSettings } from '@/lib/queries';
import { useIsDarkTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui';
import { attachmentUrl, type MessageRef } from '../api';
import { MAIL_DARK_BG, buildMailSrcDoc, hasRemoteContent, linkifyText } from '../sanitize';
import { MailFrame } from './MailFrame';
import { MailZoomBar } from '../zoom';

export function isTrustedSender(address: string | undefined, trusted: string[]): boolean {
  if (!address) return false;
  const a = address.toLowerCase();
  const domain = a.split('@')[1] ?? '';
  return trusted.some((t) => {
    const x = t.trim().toLowerCase();
    if (!x) return false;
    if (x.includes('@') && !x.startsWith('@')) return x === a;
    const d = x.replace(/^@/, '');
    return domain === d || domain.endsWith(`.${d}`);
  });
}

/**
 * EFAIL-Schutz: In verschlüsselten (entschlüsselt angezeigten) S/MIME-Nachrichten werden externe
 * Inhalte nie geladen – auch nicht für vertrauenswürdige Absender, per „Einmal laden“ oder beim
 * Druck. Ein Angreifer könnte sonst abgefangenen Chiffretext so umbauen, dass der Klartext nach
 * dem Entschlüsseln als Teil einer Bild-URL an seinen Server geht.
 */
export function isEncryptedMessage(m: Pick<MessageDetail, 'security' | 'smime'> | undefined): boolean {
  return !!m && (!!m.security?.encrypted || !!m.security?.decrypted || m.smime === 'encrypted');
}

/**
 * Dürfen externe Inhalte dieser Nachricht geladen werden? (Leseansicht, Druck, Übernahme in den Editor)
 * `loadOnce`: der Nutzer hat „Einmal laden“ gewählt.
 */
export function mayLoadRemote(
  m: Pick<MessageDetail, 'security' | 'smime' | 'from'> | undefined,
  settings: Pick<UserSettings, 'blockRemoteContent' | 'trustedSenders'>,
  loadOnce = false,
): boolean {
  if (isEncryptedMessage(m)) return false;
  return !settings.blockRemoteContent || loadOnce || isTrustedSender(m?.from?.address, settings.trustedSenders);
}

/** Baut das srcdoc für eine Nachricht (wird auch für den Druck genutzt) */
export function messageSrcDoc(message: MessageDetail, ref: MessageRef, allowRemote: boolean, dark = false): string {
  const cidMap = new Map<string, string>();
  for (const a of message.attachments) if (a.contentId) cidMap.set(a.contentId.toLowerCase(), attachmentUrl(ref, a.id, true));
  const html = message.html ?? `<div style="white-space:pre-wrap;font-family:inherit">${linkifyText(message.text ?? '')}</div>`;
  return buildMailSrcDoc(html, { allowRemote, cidMap, dark });
}

/**
 * Nachrichteninhalt dunkel darstellen? Einstellung „Nachrichteninhalt“ (Vorgabe: wie Tellr),
 * `override` = für diese Nachricht von Hand umgeschaltet.
 */
export function useMailContentDark(override?: 'light' | 'dark' | null): boolean {
  const { settings } = useSettings();
  const appDark = useIsDarkTheme();
  const mode = override ?? settings.mailContentTheme ?? 'auto';
  return mode === 'auto' ? appDark : mode === 'dark';
}

/** Nachrichteninhalt mit Schutz vor externen Inhalten (Tracking-Pixel) */
export function MessageBody({ message, msgRef, dark = false }: { message: MessageDetail; msgRef: MessageRef; dark?: boolean }) {
  const { settings } = useSettings();
  const update = useUpdateSettings();
  const [loadOnce, setLoadOnce] = useState(false);
  const from = message.from?.address;
  const encrypted = isEncryptedMessage(message);
  const remote = !!message.html && hasRemoteContent(message.html);
  const allowRemote = mayLoadRemote(message, settings, loadOnce);

  const srcDoc = useMemo(() => messageSrcDoc(message, msgRef, allowRemote, dark), [message, msgRef, allowRemote, dark]);

  return (
    <div>
      {remote && encrypted && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
          <ImageOff className="h-4 w-4 text-muted" />
          <span className="flex-1 text-muted">
            Externe Inhalte werden in verschlüsselten Nachrichten grundsätzlich nicht geladen – sie könnten den entschlüsselten Text an Dritte
            übermitteln (EFAIL).
          </span>
        </div>
      )}
      {remote && !encrypted && !allowRemote && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
          <ImageOff className="h-4 w-4 text-muted" />
          <span className="flex-1 text-muted">Externe Inhalte wurden blockiert, um Ihre Privatsphäre zu schützen.</span>
          <Button size="sm" onClick={() => setLoadOnce(true)}>
            Einmal laden
          </Button>
          {from && (
            <Button
              size="sm"
              variant="ghost"
              onClick={() => update.mutate({ trustedSenders: [...settings.trustedSenders, from.toLowerCase()] })}
            >
              Absender immer vertrauen
            </Button>
          )}
        </div>
      )}
      {/* overflow-clip statt -hidden: sonst klebt die Zoom-Leiste nicht beim Scrollen */}
      <div className={cn('group/mail overflow-clip rounded-lg border border-border', !dark && 'bg-white')} style={dark ? { background: MAIL_DARK_BG } : undefined}>
        <MailZoomBar />
        <MailFrame srcDoc={srcDoc} minHeight={80} dark={dark} zoomable />
      </div>
    </div>
  );
}
