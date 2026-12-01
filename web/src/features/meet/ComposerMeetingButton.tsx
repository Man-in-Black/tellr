/**
 * „Tellr-Anruf einfügen“ im Verfassen-Fenster: legt ein Meeting mit festem Link an (wie im Termin-Dialog),
 * fügt Zeitpunkt und Teilnahmelink an der Cursorposition ein und trägt den Termin auf Wunsch im eigenen Kalender ein.
 * Gäste ohne Konto klopfen über den Link an und werden aus Tellr zugelassen.
 */
import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addHours, addMinutes, format, startOfHour } from 'date-fns';
import { Video } from 'lucide-react';
import type { CalendarInfo, MeetMeeting } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { escapeHtml, safeHttpUrl } from '@/lib/utils';
import { Button, Checkbox, Field, Input, Modal, Select } from '@/components/ui';
import type { ComposerExtensionProps } from '@/features/mail/extension-types';
import { calKeyOf, createEvent, invalidateEvents, useCalendars } from '@/features/calendar/api';

const DURATIONS = [15, 30, 45, 60, 90, 120];

export function ComposerMeetingButton(props: ComposerExtensionProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="h-7 gap-1 px-2"
        title="Tellr-Anruf einfügen (Link für alle, auch Gäste ohne Konto)"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setOpen(true)}
      >
        <Video className="h-4 w-4" />
        <span className="hidden sm:inline">Tellr</span>
      </Button>
      {open && <TellrMeetingDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function TellrMeetingDialog({ draft, insertHtml, onClose }: ComposerExtensionProps & { onClose: () => void }) {
  const qc = useQueryClient();
  const defaultStart = useMemo(() => addHours(startOfHour(new Date()), 1), []);
  const [subject, setSubject] = useState(draft.message.subject.replace(/^((AW|RE|WG|FW|FWD):\s*)+/i, '') || 'Besprechung');
  const [date, setDate] = useState(format(defaultStart, 'yyyy-MM-dd'));
  const [time, setTime] = useState(format(defaultStart, 'HH:mm'));
  const [duration, setDuration] = useState(30);
  const [busy, setBusy] = useState(false);

  // Eigener Kalender für den Eintrag: Standardkalender des Absenderkontos, sonst irgendein beschreibbarer
  const { data: calData } = useCalendars();
  const writable = useMemo(() => (calData?.calendars ?? []).filter((c) => !c.readOnly), [calData]);
  const defaultCal = useMemo<CalendarInfo | undefined>(
    () =>
      writable.find((c) => c.accountId === draft.accountId && c.isDefault) ??
      writable.find((c) => c.accountId === draft.accountId) ??
      writable.find((c) => c.isDefault) ??
      writable[0],
    [writable, draft.accountId],
  );
  const [calKey, setCalKey] = useState('');
  const calendar = writable.find((c) => calKeyOf(c) === calKey) ?? defaultCal;
  const [toCalendar, setToCalendar] = useState(true);
  const [invite, setInvite] = useState(false);
  const recipients = [...draft.message.to, ...(draft.message.cc ?? [])].filter((a) => a.address);

  const create = async () => {
    const start = new Date(`${date}T${time}`);
    if (Number.isNaN(start.getTime())) return toast.error('Ungültiger Zeitpunkt');
    const end = addMinutes(start, duration);
    const title = subject.trim() || 'Besprechung';
    setBusy(true);
    try {
      const m = await api<MeetMeeting>('/meet/meetings', { method: 'POST', body: { title } });
      const url = safeHttpUrl(m.url);
      insertHtml(
        `<p><b>Tellr-Anruf</b><br>${escapeHtml(format(start, "EEEE, dd.MM.yyyy 'um' HH:mm"))} – ${escapeHtml(format(end, 'HH:mm'))}${
          url ? `<br><a href="${escapeHtml(url)}">Jetzt an der Besprechung teilnehmen</a>` : ''
        }<br>Ohne Tellr-Konto einfach den Link öffnen und den Namen eingeben – Sie werden dann zugelassen.</p>`,
      );
      if (toCalendar && calendar) {
        try {
          await createEvent(calendar.accountId, calendar.id, {
            title,
            start: start.toISOString(),
            end: end.toISOString(),
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            location: m.url,
            description: `Tellr-Anruf: ${m.url}`,
            ...(invite && recipients.length ? { attendees: recipients.map((a) => ({ name: a.name, address: a.address, type: 'required' as const })) } : {}),
          });
          await invalidateEvents(qc);
          toast.success(invite && recipients.length ? 'Tellr-Anruf eingefügt, Termin angelegt und Einladungen verschickt' : 'Tellr-Anruf eingefügt und im Kalender eingetragen');
        } catch (err) {
          toast.warning('Tellr-Anruf eingefügt, aber der Kalendereintrag ist fehlgeschlagen', { description: errorMessage(err) });
        }
      } else toast.success('Tellr-Anruf eingefügt');
      onClose();
    } catch (err) {
      toast.error(`Tellr-Anruf konnte nicht angelegt werden: ${errorMessage(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="md"
      title="Tellr-Anruf einfügen"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={busy} onClick={() => void create()}>
            Erstellen & einfügen
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Titel">
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} autoFocus />
        </Field>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Datum">
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Beginn">
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
          <Field label="Dauer">
            <Select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {DURATIONS.map((d) => (
                <option key={d} value={d}>
                  {d < 60 ? `${d} Min.` : `${d / 60} Std.`.replace('.5 ', ',5 ')}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {defaultCal && (
          <div className="space-y-2 rounded-md border border-border bg-surface-2 px-3 py-2">
            <Checkbox checked={toCalendar} onChange={setToCalendar} label="Im Kalender eintragen" />
            {toCalendar && writable.length > 1 && (
              <Select value={calendar ? calKeyOf(calendar) : ''} onChange={(e) => setCalKey(e.target.value)}>
                {writable.map((c) => (
                  <option key={calKeyOf(c)} value={calKeyOf(c)}>
                    {c.name}
                  </option>
                ))}
              </Select>
            )}
            {toCalendar && recipients.length > 0 && (
              <Checkbox
                checked={invite}
                onChange={setInvite}
                label={`Empfänger einladen (${recipients.length === 1 ? recipients[0]!.address : `${recipients.length} Personen`})`}
              />
            )}
          </div>
        )}
        <p className="text-xs text-muted">Der Teilnahmelink wird an der Cursorposition eingefügt. Er gilt, bis das Meeting gelöscht wird.</p>
      </div>
    </Modal>
  );
}
