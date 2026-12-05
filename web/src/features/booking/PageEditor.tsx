/**
 * Dialog zum Anlegen/Ändern einer Buchungsseite: Titel, Beschreibung, Adresse, Dauer(n), Ort, Zeitzone,
 * wöchentliche Verfügbarkeit, Puffer/Vorlauf/Grenzen, Kalender (Belegung + Eintrag) und Fragen an Besucher.
 */
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Trash2, Wand2 } from 'lucide-react';
import {
  BOOKING_LOCATION_LABELS,
  BOOKING_SLUG_NAME_MAX,
  bookingSlugName,
  type BookingCalendarRef,
  type BookingLocationKind,
  type BookingPage,
  type BookingPageInput,
  type BookingQuestion,
  type BookingWindow,
  type CalendarInfo,
} from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { useAccountMap, useAppInfo } from '@/lib/queries';
import { Button, Checkbox, Field, IconButton, Input, Modal, Select, Switch, Textarea } from '@/components/ui';
import { calKey, calKeyOf, useCalendars } from '@/features/calendar/api';
import { allTimeZones, bookingApi, browserTimeZone, formatDuration, WEEKDAY_LABELS } from './api';

const DURATION_CHOICES = [10, 15, 20, 30, 45, 60, 90, 120];
const NOTICE_CHOICES: [number, string][] = [
  [0, 'kein Vorlauf'],
  [30, '30 Minuten'],
  [60, '1 Stunde'],
  [120, '2 Stunden'],
  [240, '4 Stunden'],
  [720, '12 Stunden'],
  [1440, '1 Tag'],
  [2880, '2 Tage'],
  [10080, '1 Woche'],
];
const INTERVAL_CHOICES: [number, string][] = [
  [0, 'wie die Dauer'],
  [10, 'alle 10 Minuten'],
  [15, 'alle 15 Minuten'],
  [30, 'alle 30 Minuten'],
  [60, 'stündlich'],
];
/** Montag zuerst */
const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];

/** Adresse aus dem eigenen Namen und dem Titel, z. B. „max-muster-beratung“ */
const autoSlug = (userName: string | undefined, title: string) => bookingSlugName(`${userName ?? ''} ${title}`);

function defaults(meetAvailable: boolean, target: CalendarInfo | undefined, userName: string | undefined): BookingPageInput {
  const ref = target ? { accountId: target.accountId, calendarId: target.id } : null;
  return {
    title: 'Besprechung',
    description: '',
    slugName: autoSlug(userName, 'Besprechung'),
    active: true,
    durations: [30],
    location: { kind: meetAvailable ? 'tellr' : 'phone' },
    timeZone: browserTimeZone(),
    windows: [1, 2, 3, 4, 5].map((day) => ({ day, start: '09:00', end: '17:00' })),
    bufferBefore: 0,
    bufferAfter: 0,
    minNotice: 240,
    maxDaysAhead: 60,
    maxPerDay: 0,
    slotInterval: 0,
    checkCalendars: ref ? [ref] : [],
    targetCalendar: ref,
    notesField: true,
    questions: [],
  };
}

function toInput(p: BookingPage): BookingPageInput {
  const { id: _i, slug: _s, url: _u, createdAt: _c, updatedAt: _up, upcoming: _n, ...input } = p;
  return input;
}

const sameRef = (a: BookingCalendarRef | null, b: BookingCalendarRef) => !!a && a.accountId === b.accountId && a.calendarId === b.calendarId;
const num = (v: string, min: number, max: number) => Math.min(max, Math.max(min, Math.trunc(Number(v) || 0)));

export function PageEditor({ page, meetAvailable, onClose, onSaved }: { page: BookingPage | null; meetAvailable: boolean; onClose: () => void; onSaved: () => void }) {
  const { data: calData } = useCalendars();
  const { data: app } = useAppInfo();
  const accountMap = useAccountMap();
  const userName = app?.user?.name;
  // Neue Seite: Adresse folgt Name + Titel, bis sie von Hand geändert wird
  const [slugAuto, setSlugAuto] = useState(!page);
  const calendars = useMemo(() => calData?.calendars ?? [], [calData]);
  const writable = useMemo(() => calendars.filter((c) => !c.readOnly), [calendars]);
  const [draft, setDraft] = useState<BookingPageInput | null>(() => (page ? toInput(page) : null));
  const [busy, setBusy] = useState(false);

  // Neue Seite: Vorgaben, sobald die Kalender geladen sind (Standardkalender als Ziel)
  const d = draft ?? (calData ? defaults(meetAvailable, writable.find((c) => c.isDefault) ?? writable[0], userName) : null);
  const set = <K extends keyof BookingPageInput>(k: K, v: BookingPageInput[K]) => setDraft({ ...d!, [k]: v });
  const zones = useMemo(() => allTimeZones(d?.timeZone ?? browserTimeZone()), [d?.timeZone]);

  if (!d) {
    return (
      <Modal open onClose={onClose} size="lg" title={page ? 'Buchungsseite bearbeiten' : 'Neue Buchungsseite'}>
        <div className="py-8 text-center text-sm text-muted">Kalender werden geladen …</div>
      </Modal>
    );
  }

  /** Kontoname zum Kalender (bei mehreren Konten zur Unterscheidung) */
  const accountLabel = (c: CalendarInfo) => {
    const acc = accountMap.get(c.accountId);
    return acc ? (acc.email && acc.email !== acc.name ? `${acc.name} · ${acc.email}` : acc.name) : '';
  };
  const suggestedSlug = autoSlug(userName, d.title);

  const targetInfo = d.targetCalendar ? calendars.find((c) => c.accountId === d.targetCalendar!.accountId && c.id === d.targetCalendar!.calendarId) : undefined;

  const setWindows = (day: number, list: BookingWindow[]) => set('windows', [...d.windows.filter((w) => w.day !== day), ...list]);
  const toggleDuration = (min: number, on: boolean) => {
    const next = on ? [...d.durations, min] : d.durations.filter((x) => x !== min);
    set('durations', [...new Set(next)].sort((a, b) => a - b));
  };
  const setQuestion = (i: number, patch: Partial<BookingQuestion>) => set('questions', d.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)));

  const save = async () => {
    if (!d.title.trim()) return toast.error('Bitte einen Titel angeben');
    if (!d.durations.length) return toast.error('Bitte mindestens eine Dauer wählen');
    const input = { ...d, questions: d.questions.filter((q) => q.label.trim()) };
    setBusy(true);
    try {
      if (page) await bookingApi.update(page.id, input);
      else await bookingApi.create(input);
      toast.success(page ? 'Buchungsseite gespeichert' : 'Buchungsseite angelegt');
      onSaved();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const slugPreview = page && page.slugName === d.slugName ? page.url : `${app?.publicUrl ?? window.location.origin}/book/${d.slugName || 'name'}-${page ? page.slug.slice(-8) : 'xxxxxxxx'}`;

  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      title={page ? 'Buchungsseite bearbeiten' : 'Neue Buchungsseite'}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            {page ? 'Speichern' : 'Anlegen'}
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        {/* Allgemein */}
        <section className="space-y-3">
          <Field label="Titel">
            <Input
              value={d.title}
              maxLength={120}
              onChange={(e) => setDraft({ ...d, title: e.target.value, ...(slugAuto ? { slugName: autoSlug(userName, e.target.value) } : {}) })}
              autoFocus
            />
          </Field>
          <Field label="Beschreibung" hint="Erscheint auf der Buchungsseite (z. B. Ablauf, was vorzubereiten ist).">
            <Textarea rows={3} value={d.description} maxLength={2000} onChange={(e) => set('description', e.target.value)} />
          </Field>
          <Field
            label="Adresse"
            hint={
              <span className="break-all">
                {slugPreview}
                {slugAuto && ' · wird aus deinem Namen und dem Titel gebildet'}
              </span>
            }
          >
            <div className="flex items-center gap-2">
              <Input
                className="min-w-0 flex-1"
                value={d.slugName}
                maxLength={BOOKING_SLUG_NAME_MAX}
                placeholder="z. B. max-muster-beratung"
                onChange={(e) => {
                  setSlugAuto(false);
                  set('slugName', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'));
                }}
              />
              {suggestedSlug && d.slugName !== suggestedSlug && (
                <IconButton
                  label="Aus Name und Titel bilden"
                  onClick={() => {
                    setSlugAuto(!page);
                    set('slugName', suggestedSlug);
                  }}
                >
                  <Wand2 className="h-4 w-4" />
                </IconButton>
              )}
            </div>
          </Field>
          <Switch checked={d.active} onChange={(v) => set('active', v)} label="Seite ist aktiv (öffentlich buchbar)" />
        </section>

        {/* Dauer & Ort */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Dauer und Ort</h3>
          <div className="flex flex-wrap gap-2">
            {DURATION_CHOICES.map((m) => (
              <Checkbox key={m} checked={d.durations.includes(m)} onChange={(v) => toggleDuration(m, v)} label={formatDuration(m)} className="rounded-lg border border-border px-2 py-1" />
            ))}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Ort">
              <Select value={d.location.kind} onChange={(e) => set('location', { kind: e.target.value as BookingLocationKind })}>
                {(Object.keys(BOOKING_LOCATION_LABELS) as BookingLocationKind[]).map((k) => (
                  <option key={k} value={k} disabled={k === 'tellr' && !meetAvailable}>
                    {BOOKING_LOCATION_LABELS[k]}
                    {k === 'tellr' && !meetAvailable ? ' (nicht eingerichtet)' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            {d.location.kind === 'inperson' && (
              <Field label="Adresse">
                <Input value={d.location.address ?? ''} maxLength={300} onChange={(e) => set('location', { kind: 'inperson', address: e.target.value })} />
              </Field>
            )}
            {d.location.kind === 'phone' && (
              <Field label="Deine Telefonnummer" hint="Leer lassen: Besucher geben ihre Nummer an und werden angerufen.">
                <Input value={d.location.phone ?? ''} maxLength={40} onChange={(e) => set('location', { kind: 'phone', phone: e.target.value })} />
              </Field>
            )}
          </div>
          {d.location.kind === 'tellr' && <p className="text-xs text-muted">Je Buchung entsteht ein Tellr-Anruf mit festem Link; Gäste ohne Konto klopfen an und werden zugelassen.</p>}
          {d.location.kind === 'online' && (
            <p className="text-xs text-muted">Die Teams- bzw. Google-Meet-Besprechung legt der Zielkalender an – dafür muss er zu einem Microsoft- oder Google-Konto gehören.</p>
          )}
        </section>

        {/* Verfügbarkeit */}
        <section className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <h3 className="text-sm font-semibold">Verfügbarkeit</h3>
            <div className="w-64 max-w-full">
              <Select value={d.timeZone} onChange={(e) => set('timeZone', e.target.value)} aria-label="Zeitzone">
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="divide-y divide-border rounded-xl border border-border">
            {DAY_ORDER.map((day) => {
              const list = d.windows.filter((w) => w.day === day).sort((a, b) => a.start.localeCompare(b.start));
              return (
                <div key={day} className="flex flex-wrap items-start gap-3 px-3 py-2">
                  <div className="w-32 pt-1.5">
                    <Checkbox
                      checked={list.length > 0}
                      onChange={(v) => setWindows(day, v ? [{ day, start: '09:00', end: '17:00' }] : [])}
                      label={WEEKDAY_LABELS[day]}
                    />
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    {list.length === 0 && <div className="pt-1.5 text-sm text-muted">nicht verfügbar</div>}
                    {list.map((w, i) => (
                      <div key={i} className="flex items-center gap-2">
                        <Input
                          type="time"
                          className="w-28"
                          value={w.start}
                          onChange={(e) => setWindows(day, list.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))}
                        />
                        <span className="text-muted">–</span>
                        <Input
                          type="time"
                          className="w-28"
                          value={w.end}
                          onChange={(e) => setWindows(day, list.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))}
                        />
                        <IconButton label="Zeitraum entfernen" size="icon-sm" onClick={() => setWindows(day, list.filter((_, j) => j !== i))}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </IconButton>
                        {i === list.length - 1 && (
                          <IconButton label="Zeitraum hinzufügen" size="icon-sm" onClick={() => setWindows(day, [...list, { day, start: w.end < '23:00' ? w.end : '18:00', end: '23:59' }])}>
                            <Plus className="h-3.5 w-3.5" />
                          </IconButton>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Puffer davor (Min.)">
              <Input type="number" min={0} max={240} value={d.bufferBefore} onChange={(e) => set('bufferBefore', num(e.target.value, 0, 240))} />
            </Field>
            <Field label="Puffer danach (Min.)">
              <Input type="number" min={0} max={240} value={d.bufferAfter} onChange={(e) => set('bufferAfter', num(e.target.value, 0, 240))} />
            </Field>
            <Field label="Mindestvorlauf">
              <Select value={d.minNotice} onChange={(e) => set('minNotice', Number(e.target.value))}>
                {(NOTICE_CHOICES.some(([v]) => v === d.minNotice) ? NOTICE_CHOICES : [...NOTICE_CHOICES, [d.minNotice, `${d.minNotice} Minuten`] as [number, string]]).map(
                  ([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ),
                )}
              </Select>
            </Field>
            <Field label="Höchstens Tage im Voraus">
              <Input type="number" min={1} max={365} value={d.maxDaysAhead} onChange={(e) => set('maxDaysAhead', num(e.target.value, 1, 365))} />
            </Field>
            <Field label="Höchstens Buchungen pro Tag" hint="0 = unbegrenzt">
              <Input type="number" min={0} max={100} value={d.maxPerDay} onChange={(e) => set('maxPerDay', num(e.target.value, 0, 100))} />
            </Field>
            <Field label="Startzeiten">
              <Select value={d.slotInterval} onChange={(e) => set('slotInterval', Number(e.target.value))}>
                {INTERVAL_CHOICES.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
        </section>

        {/* Kalender */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Kalender</h3>
          <Field label="Gebuchte Termine eintragen in">
            <Select
              value={d.targetCalendar ? calKey(d.targetCalendar) : ''}
              onChange={(e) => {
                const c = writable.find((x) => calKeyOf(x) === e.target.value);
                set('targetCalendar', c ? { accountId: c.accountId, calendarId: c.id } : null);
              }}
            >
              <option value="">– bitte wählen –</option>
              {writable.map((c) => (
                <option key={calKeyOf(c)} value={calKeyOf(c)}>
                  {c.name}
                  {c.owner ? ` (${c.owner})` : ''}
                  {accountLabel(c) ? ` – ${accountLabel(c)}` : ''}
                </option>
              ))}
            </Select>
          </Field>
          {targetInfo && d.location.kind === 'online' && !targetInfo.canOnlineMeeting && (
            <p className="text-xs text-warning">Dieser Kalender meldet keine Online-Besprechungen – der Link fehlt dann evtl. im Termin.</p>
          )}
          <div>
            <div className="mb-1.5 text-sm font-medium">Auf Belegung prüfen</div>
            <p className="mb-2 text-xs text-muted">Termine in diesen Kalendern blockieren Zeiten (ausgenommen „frei“ markierte). Der Zielkalender zählt immer mit.</p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {calendars.map((c) => {
                const ref = { accountId: c.accountId, calendarId: c.id };
                const isTarget = sameRef(d.targetCalendar, ref);
                const on = isTarget || d.checkCalendars.some((r) => sameRef(r, ref));
                return (
                  <Checkbox
                    key={calKeyOf(c)}
                    checked={on}
                    disabled={isTarget}
                    className="min-w-0"
                    onChange={(v) => set('checkCalendars', v ? [...d.checkCalendars, ref] : d.checkCalendars.filter((r) => !sameRef(r, ref)))}
                    label={
                      <span className="flex min-w-0 flex-col leading-tight">
                        <span className="truncate">
                          {c.name}
                          {c.owner ? <span className="text-muted"> ({c.owner})</span> : null}
                        </span>
                        {accountLabel(c) && <span className="truncate text-xs text-muted">{accountLabel(c)}</span>}
                      </span>
                    }
                  />
                );
              })}
            </div>
          </div>
        </section>

        {/* Fragen */}
        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Angaben der Besucher</h3>
          <p className="text-xs text-muted">Name und E-Mail-Adresse sind immer Pflicht{d.location.kind === 'phone' && !d.location.phone ? ', ebenso die Telefonnummer' : ''}.</p>
          <Checkbox checked={d.notesField} onChange={(v) => set('notesField', v)} label="Freies Notizfeld anbieten" />
          {d.questions.map((q, i) => (
            <div key={q.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-border p-2">
              <Input className="min-w-0 flex-[1_1_14rem]" value={q.label} maxLength={200} placeholder="Frage" onChange={(e) => setQuestion(i, { label: e.target.value })} />
              <Checkbox checked={q.required} onChange={(v) => setQuestion(i, { required: v })} label="Pflicht" />
              <Checkbox checked={q.multiline} onChange={(v) => setQuestion(i, { multiline: v })} label="mehrzeilig" />
              <IconButton label="Frage entfernen" size="icon-sm" onClick={() => set('questions', d.questions.filter((_, j) => j !== i))}>
                <Trash2 className="h-3.5 w-3.5" />
              </IconButton>
            </div>
          ))}
          {d.questions.length < 10 && (
            <Button
              size="sm"
              onClick={() => set('questions', [...d.questions, { id: `q${Date.now().toString(36)}`, label: '', required: false, multiline: false }])}
            >
              <Plus className="h-3.5 w-3.5" /> Frage hinzufügen
            </Button>
          )}
        </section>
      </div>
    </Modal>
  );
}
