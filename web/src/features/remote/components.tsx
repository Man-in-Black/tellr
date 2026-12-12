/**
 * Fernwartung: Abschnitt auf der Firmenseite (Geräte, Verbinden, eigene Sitzungen), Knopf auf der Anrufkarte und
 * die Leiste der laufenden Sitzung (unten mittig) mit „Beenden“.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { MonitorSmartphone, MoreHorizontal, Pencil, Plus, Square, Trash2 } from 'lucide-react';
import { formatAnydeskId, normalizeAnydeskId, type RemoteDevice } from '@tellr/shared';
import { Button, Dropdown, Field, IconButton, Input, Modal, Spinner, Textarea, useConfirm } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import type { CompanyExtensionProps } from '@/modules/types';
import { CompanyCard } from '@/features/companies/CompanyCard';
import { formatDuration, useActiveSession, useDevices, useRemoteActions, useSessions } from './api';

/* ───────────── Firmenseite ───────────── */

export function RemotePanel({ domain, name }: CompanyExtensionProps) {
  const { data: devices, isLoading, error } = useDevices(domain);
  const { data: sessions } = useSessions(domain);
  const a = useRemoteActions();
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState<RemoteDevice | 'new' | null>(null);
  const list = devices ?? [];

  const remove = async (d: RemoteDevice) => {
    if (!(await confirm(`Gerät „${d.label}“ entfernen? Es verschwindet für alle.`, { danger: true }))) return;
    try {
      await a.deleteDevice(d.id);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <CompanyCard
      title="Fernwartung"
      icon={<MonitorSmartphone />}
      count={list.length}
      loading={isLoading}
      actions={
        <Button size="sm" variant="ghost" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditing('new')}>
          Gerät
        </Button>
      }
    >
      {error ? (
        <p className="text-sm text-danger">{errorMessage(error)}</p>
      ) : !list.length ? (
        <p className="py-1 text-sm text-muted">Noch keine Geräte. Lege die AnyDesk-IDs der Rechner dieser Firma an – dann verbindest du dich mit einem Klick.</p>
      ) : (
        <ul className="-mx-2 divide-y divide-border">
          {list.map((d) => (
            <li key={d.id} className="flex items-center gap-2.5 px-2 py-1.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">{d.label}</div>
                <div className="truncate text-xs text-muted">
                  <span className="font-mono">{formatAnydeskId(d.anydeskId)}</span>
                  {d.contactEmail ? ` · ${d.contactEmail}` : ''}
                  {d.lastSessionAt ? ` · zuletzt ${format(new Date(d.lastSessionAt), 'd. MMM', { locale: de })}` : ''}
                </div>
                {d.notes && <div className="line-clamp-2 text-xs text-muted">{d.notes}</div>}
              </div>
              <Button size="sm" variant="outline" onClick={() => void a.connect(d, name)}>
                Verbinden
              </Button>
              <Dropdown
                align="right"
                trigger={
                  <IconButton label="Weitere Aktionen" size="icon-sm">
                    <MoreHorizontal className="h-4 w-4" />
                  </IconButton>
                }
                items={[
                  { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(d) },
                  { label: 'Entfernen', icon: <Trash2 />, danger: true, onClick: () => void remove(d) },
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      {!!sessions?.length && (
        <div className="mt-3 border-t border-border pt-2">
          <div className="mb-1 text-xs font-medium text-muted">Deine letzten Sitzungen</div>
          <ul className="space-y-0.5 text-xs">
            {sessions.map((s) => (
              <li key={s.id} className="flex gap-2">
                <span className="w-28 shrink-0 tabular-nums text-muted">{format(new Date(s.startedAt), 'd. MMM, HH:mm', { locale: de })}</span>
                <span className="min-w-0 flex-1 truncate">{s.label}</span>
                <span className={cn('shrink-0 tabular-nums', !s.endedAt && 'font-medium text-primary')}>{s.endedAt ? formatDuration(s.startedAt, s.endedAt) : 'läuft'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <DeviceDialog domain={domain} device={editing === 'new' ? null : editing} open={editing !== null} onClose={() => setEditing(null)} />
      {dialog}
    </CompanyCard>
  );
}

function DeviceDialog({ domain, device, open, onClose }: { domain: string; device: RemoteDevice | null; open: boolean; onClose: () => void }) {
  const a = useRemoteActions();
  const [label, setLabel] = useState('');
  const [anydeskId, setAnydeskId] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLabel(device?.label ?? '');
    setAnydeskId(device ? formatAnydeskId(device.anydeskId) : '');
    setContactEmail(device?.contactEmail ?? '');
    setNotes(device?.notes ?? '');
  }, [open, device]);

  const idOk = !!normalizeAnydeskId(anydeskId);
  const valid = label.trim() && idOk;
  const save = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      await a.saveDevice({ domain, label: label.trim(), anydeskId, contactEmail: contactEmail.trim() || null, notes }, device?.id);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={device ? 'Gerät bearbeiten' : 'Gerät hinzufügen'}
      description="Gilt für alle in deinem Team – die Sitzungen bleiben persönlich."
      footer={
        <>
          <Button onClick={onClose} disabled={busy}>
            Abbrechen
          </Button>
          <Button variant="primary" onClick={() => void save()} disabled={!valid || busy} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Bezeichnung">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="z. B. Empfang PC, Server DC01" maxLength={120} autoFocus />
        </Field>
        <Field label="AnyDesk-ID oder Alias" error={anydeskId && !idOk ? 'Ziffern (z. B. 123 456 789) oder Alias wie name@ad' : undefined}>
          <Input value={anydeskId} onChange={(e) => setAnydeskId(e.target.value)} placeholder="123 456 789" className="font-mono" maxLength={130} />
        </Field>
        <Field label="Ansprechpartner (optional)" hint="Mit Adresse erscheint das Gerät auf der Anrufkarte dieser Person zuerst.">
          <Input type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} placeholder="name@firma.de" />
        </Field>
        <Field label="Notizen (optional)">
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={2000} placeholder="z. B. Passwort für unbeaufsichtigten Zugriff steht im Tresor unter …" />
        </Field>
      </div>
    </Modal>
  );
}

/* ───────────── Anrufkarte ───────────── */

/** Kompakter Knopf „Fernwartung“ mit den Geräten der Firma (nur auf der Anrufkarte) */
export function RemoteCallAction({ domain, name, compact }: CompanyExtensionProps) {
  const { data } = useDevices(domain, { enabled: !!compact });
  const a = useRemoteActions();
  if (!compact || !data?.length) return null;
  return (
    <Dropdown
      align="right"
      trigger={
        <button type="button" className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-muted hover:bg-hover hover:text-fg" title="Fernwartung starten">
          <MonitorSmartphone className="h-3.5 w-3.5" /> Fernwartung
        </button>
      }
      items={data.map((d) => ({ label: `${d.label} (${formatAnydeskId(d.anydeskId)})`, icon: <MonitorSmartphone />, onClick: () => void a.connect(d, name) }))}
    />
  );
}

/* ───────────── Laufende Sitzung ───────────── */

export function ActiveSessionBar() {
  const { data: s } = useActiveSession();
  const a = useRemoteActions();
  const timetrack = useFeature('timetrack');
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!s) return;
    const t = setInterval(() => tick((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, [s]);
  if (!s) return null;

  const end = async () => {
    setBusy(true);
    try {
      const done = await a.end(s);
      toast.success(`Fernwartung beendet (${formatDuration(done.startedAt, done.endedAt)})`, {
        description: timetrack ? 'Sie steht als Vorschlag im Tagesabschluss der Zeiterfassung.' : undefined,
      });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    // Unten mittig (rechts unten stehen die Hinweise)
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex justify-center px-4">
    <div className="pointer-events-auto flex max-w-full animate-scale-in items-center gap-2 rounded-xl border border-border bg-surface py-1.5 pl-3 pr-1.5 text-sm shadow-pop">
      <MonitorSmartphone className="h-4 w-4 shrink-0 text-primary" />
      <Link to={`/companies/${encodeURIComponent(s.domain)}`} className="min-w-0 truncate hover:underline" title="Firmenseite öffnen">
        <span className="font-medium">{s.label}</span>
        {s.companyName ? <span className="text-muted"> · {s.companyName}</span> : null}
      </Link>
      <span className="shrink-0 tabular-nums text-muted">{formatDuration(s.startedAt, null)}</span>
      <Button size="sm" variant="outline" onClick={() => void end()} disabled={busy} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : <Square className="h-3 w-3" />}>
        Beenden
      </Button>
    </div>
    </div>
  );
}
