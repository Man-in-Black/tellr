/**
 * Absender in der Leseansicht: Klick öffnet ein Menü mit „Verlauf anzeigen“ (Kontakt-Zeitstrahl),
 * „E-Mail schreiben“ und „Adresse kopieren“. Ohne Zeitstrahl-Modul nur der Name.
 */
import type { ReactNode } from 'react';
import { Copy, History, Mail } from 'lucide-react';
import type { EmailAddress } from '@tellr/shared';
import { Dropdown, copyText } from '@/components/ui';
import { useFeature } from '@/lib/queries';
import { openCompose } from '@/features/mail/compose-api';
import { canOpenTimeline, openTimeline } from './api';

export function SenderMenu({ from, children, className }: { from?: EmailAddress; children: ReactNode; className?: string }) {
  const enabled = useFeature('timeline');
  if (!enabled || !from?.address || !canOpenTimeline()) return <span className={className}>{children}</span>;
  const name = from.name && from.name !== from.address ? from.name : undefined;
  return (
    <Dropdown
      trigger={
        <button type="button" className={`${className ?? ''} cursor-pointer text-left hover:underline`} title="Verlauf, E-Mail schreiben …">
          {children}
        </button>
      }
      items={[
        { label: 'Verlauf anzeigen', icon: <History />, onClick: () => openTimeline({ emails: [from.address], name }) },
        { label: 'E-Mail schreiben', icon: <Mail />, onClick: () => openCompose({ to: [{ name, address: from.address }] }) },
        { label: 'Adresse kopieren', icon: <Copy />, onClick: () => void copyText(from.address, 'Adresse kopiert') },
      ]}
    />
  );
}
