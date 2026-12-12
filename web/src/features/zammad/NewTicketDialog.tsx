/** Dialog „Neues Ticket“: Kunde, Gruppe, Priorität, Status, erster Artikel (Notiz, Telefonnotiz oder E-Mail an den Kunden) */
import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Paperclip, X } from 'lucide-react';
import type { UploadInfo, ZammadCreateInput, ZammadTicket } from '@tellr/shared';
import { errorMessage, uploadFile } from '@/lib/api';
import { cn, isValidEmail, textToHtml } from '@/lib/utils';
import { Button, Checkbox, Field, Input, Modal, Select, Textarea } from '@/components/ui';
import { refreshZammad, useZammadMeta, zammadApi } from './api';
import { priorityLabel, stateLabel, UserSearchInput } from './components';

export function NewTicketDialog({ open, onClose, onCreated, initial }: { open: boolean; onClose: () => void; onCreated?: (t: ZammadTicket) => void; initial?: { customer?: string; title?: string; text?: string } }) {
  const meta = useZammadMeta(open);
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [customer, setCustomer] = useState('');
  const [groupId, setGroupId] = useState('');
  const [priorityId, setPriorityId] = useState('');
  const [stateId, setStateId] = useState('');
  const [kind, setKind] = useState<ZammadCreateInput['kind']>('note');
  const [text, setText] = useState('');
  const [assignToMe, setAssignToMe] = useState(true);
  const [files, setFiles] = useState<{ name: string; upload?: UploadInfo; error?: string }[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(initial?.title ?? '');
    setCustomer(initial?.customer ?? '');
    setText(initial?.text ?? '');
    setFiles([]);
    setKind('note');
  }, [open, initial?.title, initial?.customer, initial?.text]);

  // Vorgaben aus den Stammdaten: erste Gruppe, Priorität „normal“, Status „offen“
  useEffect(() => {
    const m = meta.data;
    if (!m) return;
    if (!groupId && m.groups[0]) setGroupId(String(m.groups[0].id));
    if (!priorityId) setPriorityId(String((m.priorities.find((p) => /normal/i.test(p.name)) ?? m.priorities[1] ?? m.priorities[0])?.id ?? ''));
    if (!stateId) setStateId(String((m.states.find((s) => s.type === 'open') ?? m.states[0])?.id ?? ''));
  }, [meta.data, groupId, priorityId, stateId]);

  const uploading = files.some((f) => !f.upload && !f.error);
  const valid = title.trim() && isValidEmail(customer.trim()) && groupId && text.trim() && !uploading;

  const addFiles = (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      const entry = { name: file.name };
      setFiles((f) => [...f, entry]);
      uploadFile(file, file.name)
        .then((up) => setFiles((f) => f.map((x) => (x === entry ? { ...x, upload: up } : x))))
        .catch((err) => setFiles((f) => f.map((x) => (x === entry ? { ...x, error: errorMessage(err) } : x))));
    }
  };

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const body: ZammadCreateInput = {
        title: title.trim(),
        customer: customer.trim(),
        groupId: Number(groupId),
        ...(priorityId ? { priorityId: Number(priorityId) } : {}),
        ...(stateId ? { stateId: Number(stateId) } : {}),
        assignToMe,
        kind,
        html: textToHtml(text),
        uploadIds: files.map((f) => f.upload?.id).filter((x): x is string => !!x),
      };
      const t = await zammadApi<ZammadTicket>('/zammad/tickets', { method: 'POST', body });
      toast.success(`Ticket #${t.number} angelegt`);
      refreshZammad(qc);
      onCreated?.(t);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const m = meta.data;
  return (
    <Modal
      open={open}
      onClose={onClose}
      size="lg"
      title="Neues Zammad-Ticket"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>
            Ticket anlegen
          </Button>
        </>
      }
    >
      {meta.error && <p className="mb-3 text-sm text-danger">{errorMessage(meta.error)}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Titel" className="sm:col-span-2">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} autoFocus />
        </Field>
        <Field label="Kunde" hint="Name oder Adresse suchen – unbekannte Adressen legt Zammad als neuen Kunden an" className="sm:col-span-2">
          <UserSearchInput value={customer} onChange={setCustomer} onPick={(u) => u.email && setCustomer(u.email)} placeholder="kunde@example.com" />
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
        <Field label="Art">
          <Select value={kind} onChange={(e) => setKind(e.target.value as ZammadCreateInput['kind'])}>
            <option value="note">Notiz</option>
            <option value="phone">Telefonnotiz</option>
            <option value="email">E-Mail an den Kunden senden</option>
          </Select>
        </Field>
        <Field label="Text" className="sm:col-span-2">
          <Textarea rows={7} value={text} onChange={(e) => setText(e.target.value)} placeholder={kind === 'email' ? 'Nachricht an den Kunden …' : 'Beschreibung …'} />
        </Field>
      </div>
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <span key={i} className={cn('inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs', f.error ? 'border-danger text-danger' : 'border-border')} title={f.error}>
              <Paperclip className="h-3.5 w-3.5" />
              <span className="max-w-[200px] truncate">{f.name}</span>
              {!f.upload && !f.error && <span className="text-subtle">…</span>}
              <button type="button" aria-label="Entfernen" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-sm text-muted hover:bg-hover hover:text-fg">
          <Paperclip className="h-4 w-4" /> Anhang
          <input type="file" multiple className="hidden" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
        </label>
        <Checkbox checked={assignToMe} onChange={setAssignToMe} label="Mir zuweisen" />
      </div>
      {kind === 'email' && <p className="mt-2 text-xs text-muted">Zammad versendet die Nachricht über das E-Mail-Konto der gewählten Gruppe an den Kunden.</p>}
    </Modal>
  );
}
