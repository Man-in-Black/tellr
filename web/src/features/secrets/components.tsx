/**
 * Sichere Links: Knopf im Mail-Editor, Eintrag im Menü „Anhängen“ des Chats, Übersicht in den Einstellungen und
 * Hinweis, sobald ein eigener Link abgerufen wurde.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatDistanceToNow, format } from 'date-fns';
import { de } from 'date-fns/locale';
import { Ban, KeyRound, Plus, Trash2 } from 'lucide-react';
import type { SecretLinkInfo, SecretLinkStatus } from '@tellr/shared';
import { Badge, Button, Card, EmptyState, IconButton, PageHeader, Skeleton, useConfirm, type BadgeTone } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useServerEvent } from '@/lib/events';
import { escapeHtml } from '@/lib/utils';
import type { ComposerExtensionProps } from '@/features/mail/extension-types';
import type { LinkSourceDialogProps } from '@/modules/types';
import { sk, useSecretLinks } from './api';
import { SecretLinkDialog } from './SecretLinkDialog';

/* ───────────── Mail-Editor ───────────── */

export function ComposerSecretButton({ insertHtml, getSelectedText }: ComposerExtensionProps) {
  const [open, setOpen] = useState(false);
  const [initial, setInitial] = useState('');
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 gap-1 px-2"
        title="Sicheren Link einfügen (Passwort o. Ä. verschlüsselt per Einmal-Link)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          // Markierter Text (z. B. ein Passwort) wird zum Inhalt – er steht danach nicht mehr im Klartext in der Mail
          setInitial(getSelectedText());
          setOpen(true);
        }}
      >
        <KeyRound className="h-4 w-4" />
        <span className="hidden sm:inline">Sicher</span>
      </Button>
      <SecretLinkDialog
        open={open}
        onClose={() => setOpen(false)}
        initialText={initial}
        insertLabel="In die Mail einfügen"
        onInsert={(link, info) =>
          insertHtml(
            `<a href="${escapeHtml(link)}">Sicherer Link</a> (${info.passphrase ? 'Passphrase erhältst du separat, ' : ''}gültig für ${escapeHtml(info.expiresLabel)}, nur begrenzt abrufbar)`,
          )
        }
      />
    </>
  );
}

/* ───────────── Chat ───────────── */

export function ChatSecretDialog({ open, onClose, insertLink }: LinkSourceDialogProps) {
  return <SecretLinkDialog open={open} onClose={onClose} insertLabel="In den Chat einfügen" onInsert={(link) => insertLink('Sicherer Link', link)} />;
}

/* ───────────── Hinweis beim Abruf ───────────── */

export function SecretOpenedListener() {
  const qc = useQueryClient();
  useServerEvent('secret.opened', (e) => {
    void qc.invalidateQueries({ queryKey: sk.list });
    toast.info('Sicherer Link abgerufen', { description: `${e.label || 'Ohne Beschreibung'} – Abruf ${e.views} von ${e.maxViews}` });
  });
  return null;
}

/* ───────────── Einstellungen ───────────── */

const STATUS: Record<SecretLinkStatus, { label: string; tone: BadgeTone }> = {
  active: { label: 'aktiv', tone: 'success' },
  used: { label: 'abgerufen', tone: 'info' },
  expired: { label: 'abgelaufen', tone: 'neutral' },
  revoked: { label: 'widerrufen', tone: 'neutral' },
};

export function SecretsSettings() {
  const { data, isLoading } = useSecretLinks();
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [creating, setCreating] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: sk.list });

  const revoke = async (l: SecretLinkInfo) => {
    if (!(await confirm(`Link „${l.label || 'Ohne Beschreibung'}“ widerrufen? Er lässt sich danach nicht mehr abrufen.`, { danger: true }))) return;
    try {
      await api(`/secrets/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const forget = async (l: SecretLinkInfo) => {
    try {
      await api(`/secrets/${encodeURIComponent(l.id)}/forget`, { method: 'DELETE' });
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<KeyRound />}
        title="Sichere Links"
        description="Passwörter und Zugangsdaten per verschlüsseltem Einmal-Link weitergeben. Der Schlüssel steht nur im Link – Tellr selbst kann den Inhalt nicht lesen."
        actions={
          <Button variant="primary" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            Neuer Link
          </Button>
        }
      />
      <Card title="Deine Links" icon={<KeyRound />}>
        {isLoading ? (
          <Skeleton className="h-24 w-full rounded-xl" />
        ) : !data?.length ? (
          <EmptyState icon={<KeyRound />} title="Noch keine sicheren Links">
            Erstelle einen hier, im Mail-Editor (Schlüssel-Symbol) oder im Chat über „Anhängen“.
          </EmptyState>
        ) : (
          <ul className="-mx-2 divide-y divide-border">
            {data.map((l) => (
              <li key={l.id} className="flex items-center gap-3 px-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{l.label || 'Ohne Beschreibung'}</span>
                    <Badge tone={STATUS[l.status].tone} className="px-1.5 py-0 text-[10px]">
                      {STATUS[l.status].label}
                    </Badge>
                  </div>
                  <div className="text-xs text-muted">
                    erstellt {format(new Date(l.createdAt), 'd. MMM, HH:mm', { locale: de })} · {l.views} von {l.maxViews} Abrufen
                    {l.lastOpenedAt ? ` · zuletzt ${formatDistanceToNow(new Date(l.lastOpenedAt), { addSuffix: true, locale: de })}` : ''}
                    {l.status === 'active' ? ` · läuft ${formatDistanceToNow(new Date(l.expiresAt), { addSuffix: true, locale: de })} ab` : ''}
                  </div>
                </div>
                {l.status === 'active' ? (
                  <IconButton label="Widerrufen" size="icon-sm" onClick={() => void revoke(l)}>
                    <Ban className="h-4 w-4" />
                  </IconButton>
                ) : (
                  <IconButton label="Aus der Liste entfernen" size="icon-sm" onClick={() => void forget(l)}>
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card title="So funktioniert's" icon={<KeyRound />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>Dein Browser verschlüsselt den Inhalt. Der Schlüssel steht nur im Teil des Links nach dem „#“ – der wird nie an Tellr gesendet.</li>
          <li>Der Empfänger öffnet den Link und klickt auf „Anzeigen“. Vorschauen von Chat- und Mailprogrammen verbrauchen den Link nicht.</li>
          <li>Nach dem letzten erlaubten Abruf, nach Ablauf oder beim Widerrufen löscht Tellr den verschlüsselten Inhalt endgültig.</li>
          <li>Mit Passphrase reicht der Link allein nicht – teile sie auf einem anderen Weg mit, z. B. am Telefon.</li>
        </ul>
      </Card>
      <SecretLinkDialog open={creating} onClose={() => setCreating(false)} />
      {dialog}
    </div>
  );
}
