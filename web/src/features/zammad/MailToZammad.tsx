/**
 * Knopf „Zammad-Ticket“ an einer geöffneten Mail: neues Ticket aus der Mail anlegen oder die Mail an ein offenes
 * Ticket des Absenders hängen. Der Server lädt die Mail selbst (Inhalt, eingebettete Bilder, Anhänge).
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { LifeBuoy } from 'lucide-react';
import type { ZammadFromMailInput, ZammadFromMailResult } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { cn, isValidEmail } from '@/lib/utils';
import { Button, Checkbox, Field, IconButton, Input, Modal, Select, Skeleton } from '@/components/ui';
import type { MessageExtensionProps } from '@/features/mail/extension-types';
import { cleanSubject } from '@/features/mail/mail-source';
import { InstanceSwitcher } from '@/features/service-instances/components';
import { getInstance } from '@/features/service-instances/api';
import { refreshZammad, useCustomerTickets, useZammadConfig, useZammadMeta, zammadApi } from './api';
import { ago, priorityLabel, StateBadge, stateLabel, UserSearchInput } from './components';
import { zammadTexts } from './texts';

export function MailToZammadAction(props: MessageExtensionProps) {
  const { data: config } = useZammadConfig();
  const [open, setOpen] = useState(false);
  if (!config?.enabled || !config.configured) return null;
  return (
    <>
      <IconButton label="Zammad-Ticket aus dieser Mail" size="icon-sm" onClick={() => setOpen(true)}>
        <LifeBuoy className="h-4 w-4" />
      </IconButton>
      {open && <MailToZammadDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function MailToZammadDialog({ accountId, folderId, message, onClose }: MessageExtensionProps & { onClose: () => void }) {
  const meta = useZammadMeta(true);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const sender = message.from?.address ?? '';
  const [mode, setMode] = useState<'new' | 'append'>('new');
  const [title, setTitle] = useState(cleanSubject(message.subject || '(Kein Betreff)'));
  const [customer, setCustomer] = useState(sender);
  const [groupId, setGroupId] = useState('');
  const [priorityId, setPriorityId] = useState('');
  const [stateId, setStateId] = useState('');
  const [assignToMe, setAssignToMe] = useState(true);
  const [attachments, setAttachments] = useState(true);
  const [asNote, setAsNote] = useState(false);
  const [ticketId, setTicketId] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const existing = useCustomerTickets(isValidEmail(customer.trim()) ? customer.trim().toLowerCase() : null);

  useEffect(() => {
    const m = meta.data;
    if (!m) return;
    if (!groupId && m.groups[0]) setGroupId(String(m.groups[0].id));
    if (!priorityId) setPriorityId(String((m.priorities.find((p) => /normal/i.test(p.name)) ?? m.priorities[1] ?? m.priorities[0])?.id ?? ''));
    if (!stateId) setStateId(String((m.states.find((s) => s.type === 'open') ?? m.states[0])?.id ?? ''));
  }, [meta.data, groupId, priorityId, stateId]);

  // Offene Tickets des Absenders: „Anhängen“ anbieten
  useEffect(() => {
    if (existing.data?.length && ticketId === null) setTicketId(existing.data[0]!.id);
  }, [existing.data, ticketId]);

  const valid = mode === 'append' ? !!ticketId : !!title.trim() && isValidEmail(customer.trim()) && !!groupId;

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const body: ZammadFromMailInput = {
        mail: { accountId, folderId, messageId: message.id },
        attachments,
        asNote,
        ...(mode === 'append'
          ? { ticketId: ticketId! }
          : {
              title: title.trim(),
              groupId: Number(groupId),
              ...(priorityId ? { priorityId: Number(priorityId) } : {}),
              ...(stateId ? { stateId: Number(stateId) } : {}),
              assignToMe,
              ...(customer.trim().toLowerCase() !== sender.toLowerCase() ? { customer: customer.trim() } : {}),
            }),
      };
      const r = await zammadApi<ZammadFromMailResult>('/zammad/from-mail', { method: 'POST', body });
      const instance = getInstance('zammad');
      const link = `/zammad?id=${r.ticket.id}${instance ? `&instance=${encodeURIComponent(instance)}` : ''}`;
      toast.success(mode === 'append' ? `Mail an Ticket #${r.ticket.number} angehängt` : `Ticket #${r.ticket.number} angelegt`, {
        action: { label: 'Öffnen', onClick: () => navigate(link) },
      });
      if (r.skippedAttachments.length) toast.warning(`Zu groß, nicht übernommen: ${r.skippedAttachments.join(', ')}`, { duration: 10_000 });
      refreshZammad(qc, r.ticket.id);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const m = meta.data;
  const tabs = (
    <div className="mb-4 inline-flex rounded-lg border border-border p-0.5">
      {(
        [
          ['new', 'Neues Ticket'],
          ['append', `An Ticket anhängen${existing.data?.length ? ` (${existing.data.length})` : ''}`],
        ] as const
      ).map(([k, label]) => (
        <button
          key={k}
          type="button"
          onClick={() => setMode(k)}
          className={cn('rounded-md px-3 py-1 text-sm', mode === k ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:text-fg')}
        >
          {label}
        </button>
      ))}
    </div>
  );

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title="Zammad-Ticket aus Mail"
      description={message.subject || '(Kein Betreff)'}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>
            {mode === 'append' ? 'Anhängen' : 'Ticket anlegen'}
          </Button>
        </>
      }
    >
      <div className="mb-3 flex items-center gap-2">
        {tabs}
        <InstanceSwitcher texts={zammadTexts} className="mb-4 ml-auto w-auto" onChange={() => setTicketId(null)} />
      </div>
      {meta.error && <p className="mb-3 text-sm text-danger">{errorMessage(meta.error)}</p>}

      <Field label="Kunde" hint={mode === 'new' ? 'Standard: Absender der Mail – unbekannte Adressen legt Zammad als Kunden an' : 'Offene Tickets dieses Kunden'}>
        <UserSearchInput value={customer} onChange={setCustomer} onPick={(u) => u.email && setCustomer(u.email)} placeholder="kunde@example.com" />
      </Field>

      {mode === 'new' ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label="Titel" className="sm:col-span-2">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Gruppe">
            <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
              {(m?.groups ?? []).map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Priorität">
            <Select value={priorityId} onChange={(e) => setPriorityId(e.target.value)}>
              {(m?.priorities ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {priorityLabel(p.name)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Status">
            <Select value={stateId} onChange={(e) => setStateId(e.target.value)}>
              {(m?.states ?? [])
                .filter((s) => !s.type.startsWith('pending') && s.type !== 'merged' && s.type !== 'removed')
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {stateLabel(s.name)}
                  </option>
                ))}
            </Select>
          </Field>
          <div className="flex items-end pb-2">
            <Checkbox checked={assignToMe} onChange={setAssignToMe} label="Mir zuweisen" />
          </div>
        </div>
      ) : (
        <div className="mt-3 max-h-72 space-y-1 overflow-y-auto">
          {existing.isLoading ? (
            <Skeleton className="h-24 w-full rounded-xl" />
          ) : existing.error ? (
            <p className="text-sm text-danger">{errorMessage(existing.error)}</p>
          ) : !existing.data?.length ? (
            <p className="py-4 text-sm text-muted">Keine offenen Tickets für diesen Kunden gefunden.</p>
          ) : (
            existing.data.map((t) => (
              <label
                key={t.id}
                className={cn('flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2', ticketId === t.id ? 'border-primary bg-primary-soft/50' : 'border-border hover:bg-hover')}
              >
                <input type="radio" className="mt-1" checked={ticketId === t.id} onChange={() => setTicketId(t.id)} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2 text-sm">
                    <span className="text-xs tabular-nums text-subtle">#{t.number}</span>
                    <span className="truncate font-medium">{t.title}</span>
                  </span>
                  <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
                    <StateBadge ticket={t} />
                    {t.group && <span>{t.group}</span>}
                    <span>· {ago(t.updatedAt)}</span>
                  </span>
                </span>
              </label>
            ))
          )}
        </div>
      )}

      <div className="mt-4 space-y-2 border-t border-border pt-3">
        {message.hasAttachments && <Checkbox checked={attachments} onChange={setAttachments} label="Anhänge der Mail übernehmen" />}
        <Checkbox checked={asNote} onChange={setAsNote} label="Als interne Notiz statt als Kunden-Mail ablegen" />
        <p className="text-xs text-muted">
          {asNote
            ? 'Die Mail landet mit Absender, Empfänger und Datum als interne Notiz im Ticket.'
            : 'Die Mail landet als eingehende E-Mail des Kunden im Ticket (Zammad verschickt dabei nichts). Antworten des Kunden auf diese Mail ordnet Zammad dem Ticket zu.'}
        </p>
      </div>
    </Modal>
  );
}
