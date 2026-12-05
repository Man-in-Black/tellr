/**
 * Öffentliche Seiten der Terminbuchung (ohne Anmeldung, außerhalb der App-Shell):
 *  - /book/<slug>: Dauer wählen, freien Termin wählen (Anzeige in der Zeitzone des Besuchers), Angaben machen, buchen
 *  - /book/cancel/<token>: gebuchten Termin ansehen und stornieren
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CalendarCheck, CalendarX, ChevronLeft, ChevronRight, Clock, Download, Globe, MapPin, Phone, User, Video } from 'lucide-react';
import {
  BOOKING_LOCATION_LABELS,
  type BookingLocationKind,
  type PublicBookingCancelInfo,
  type PublicBookingPage,
  type PublicBookingResult,
  type PublicBookingSlots,
} from '@tellr/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { cn, safeHttpUrl } from '@/lib/utils';
import { Button, Field, Input, Select, Spinner, Textarea } from '@/components/ui';
import { BrandMark } from '@/pages/AuthLayout';
import { allTimeZones, browserTimeZone, formatDuration } from './api';

const DAY = 86_400_000;
const WEEK = 7 * DAY;

export const bookingSlug = (pathname: string) => pathname.match(/^\/book\/([a-z0-9-]{10,80})\/?$/)?.[1] ?? null;
export const bookingCancelToken = (pathname: string) => pathname.match(/^\/book\/cancel\/([\w-]{32,64})\/?$/)?.[1] ?? null;

const LOCATION_ICONS: Record<BookingLocationKind, typeof Video> = { tellr: Video, online: Video, phone: Phone, inperson: MapPin };

export default function PublicBookingRoute({ pathname }: { pathname: string }) {
  const token = bookingCancelToken(pathname);
  if (token) return <CancelPage token={token} />;
  const slug = bookingSlug(pathname);
  if (slug) return <BookingPage slug={slug} />;
  return <NotFound />;
}

function Shell({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="auth-backdrop flex min-h-full items-start justify-center overflow-auto p-4 sm:items-center">
      <div className={cn('w-full py-6', wide ? 'max-w-[640px]' : 'max-w-[460px]')}>
        <div className="rounded-2xl border border-border/80 bg-surface/95 p-5 shadow-pop backdrop-blur-xl sm:p-7">{children}</div>
        <div className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
          <BrandMark className="h-4 w-4" /> Terminbuchung mit Tellr
        </div>
      </div>
    </div>
  );
}

function NotFound({ text }: { text?: string }) {
  return (
    <Shell>
      <h1 className="text-lg font-semibold">Seite nicht gefunden</h1>
      <p className="mt-2 text-sm text-muted">{text ?? 'Der Link ist ungültig oder die Buchungsseite ist nicht mehr verfügbar.'}</p>
    </Shell>
  );
}

/* ───────────────────────────── Formatierung ───────────────────────────── */

const fmt = (iso: string, tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('de-DE', { timeZone: tz, ...o }).format(new Date(iso));
const fmtTime = (iso: string, tz: string) => fmt(iso, tz, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fmtDayLong = (iso: string, tz: string) => fmt(iso, tz, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const dayKey = (iso: string, tz: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const fmtRange = (start: string, end: string, tz: string) => `${fmtDayLong(start, tz)}, ${fmtTime(start, tz)}–${fmtTime(end, tz)} Uhr`;

function LocationLine({ kind, location, meetingUrl }: { kind: BookingLocationKind; location?: string | null; meetingUrl?: string | null }) {
  const Icon = LOCATION_ICONS[kind];
  const url = safeHttpUrl(meetingUrl);
  return (
    <div className="flex items-start gap-2 text-sm">
      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
      <div className="min-w-0">
        <div>{BOOKING_LOCATION_LABELS[kind]}</div>
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer" className="break-all text-primary hover:underline">
            {url}
          </a>
        ) : (
          location && <div className="break-words text-muted">{location}</div>
        )}
      </div>
    </div>
  );
}

/** Kalenderdatei für den eigenen Kalender (ohne Server) */
function downloadIcs(r: PublicBookingResult) {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const d = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const url = safeHttpUrl(r.meetingUrl);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Tellr//Terminbuchung//DE',
    'BEGIN:VEVENT',
    `UID:${crypto.randomUUID()}@tellr-booking`,
    `DTSTAMP:${d(new Date().toISOString())}`,
    `DTSTART:${d(r.start)}`,
    `DTEND:${d(r.end)}`,
    `SUMMARY:${esc(`${r.title} – ${r.ownerName}`)}`,
    ...(r.location ? [`LOCATION:${esc(r.location)}`] : []),
    `DESCRIPTION:${esc([url ? `Teilnehmen: ${url}` : '', `Absagen: ${r.cancelUrl}`].filter(Boolean).join('\n'))}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'termin.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ───────────────────────────── Buchen ───────────────────────────── */

function BookingPage({ slug }: { slug: string }) {
  const base = `/booking/public/pages/${encodeURIComponent(slug)}`;
  const { data: page, error, isLoading } = useQuery({ queryKey: ['booking-public', slug], queryFn: () => api<PublicBookingPage>(base), retry: false });
  const [tz, setTz] = useState(browserTimeZone);
  const [duration, setDuration] = useState<number | null>(null);
  const [week, setWeek] = useState(0);
  const [slot, setSlot] = useState<string | null>(null);
  const [result, setResult] = useState<PublicBookingResult | null>(null);
  const zones = useMemo(() => allTimeZones(tz), [tz]);

  useEffect(() => {
    if (page && duration === null) setDuration(page.durations[0] ?? null);
  }, [page, duration]);

  // Zeitraum: Woche ab jetzt (in 7-Tage-Schritten) – der Server rechnet in der Zone des Inhabers und liefert UTC-Zeitpunkte
  const range = useMemo(() => {
    const start = Math.floor(Date.now() / 60_000) * 60_000 + week * WEEK;
    return { start: new Date(start).toISOString(), end: new Date(start + WEEK).toISOString() };
  }, [week]);
  const maxWeek = page ? Math.max(0, Math.ceil(page.maxDaysAhead / 7) - 1) : 0;

  const slots = useQuery({
    queryKey: ['booking-public', slug, 'slots', duration, range.start],
    queryFn: () => api<PublicBookingSlots>(`${base}/slots`, { query: { duration: duration!, start: range.start, end: range.end } }),
    enabled: !!page && duration !== null && !result,
    retry: false,
    staleTime: 30_000,
  });

  const grouped = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const s of slots.data?.slots ?? []) {
      const k = dayKey(s, tz);
      m.set(k, [...(m.get(k) ?? []), s]);
    }
    return [...m.entries()];
  }, [slots.data, tz]);

  if (isLoading) {
    return (
      <Shell>
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      </Shell>
    );
  }
  if (error || !page) return error instanceof ApiError && error.status === 404 ? <NotFound /> : <NotFound text={errorMessage(error)} />;

  if (result) return <BookingDone result={result} tz={tz} />;

  const LocIcon = LOCATION_ICONS[page.location.kind];

  return (
    <Shell wide>
      <div className="mb-5 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
          <CalendarCheck className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold leading-tight">{page.title}</h1>
          <p className="mt-0.5 flex items-center gap-1.5 text-sm text-muted">
            <User className="h-3.5 w-3.5" /> {page.ownerName}
          </p>
        </div>
      </div>
      {page.description && <p className="mb-4 whitespace-pre-wrap text-sm leading-relaxed">{page.description}</p>}
      <div className="mb-5 flex flex-wrap gap-x-4 gap-y-1.5 text-sm text-muted">
        <span className="inline-flex items-center gap-1.5">
          <LocIcon className="h-4 w-4" />
          {BOOKING_LOCATION_LABELS[page.location.kind]}
          {page.location.address ? `: ${page.location.address}` : ''}
        </span>
      </div>

      {slot && duration ? (
        <BookingForm
          base={base}
          page={page}
          slot={slot}
          duration={duration}
          tz={tz}
          onBack={() => setSlot(null)}
          onDone={setResult}
          onTaken={() => {
            setSlot(null);
            void slots.refetch();
          }}
        />
      ) : (
        <div className="space-y-4">
          {page.durations.length > 1 && (
            <div>
              <div className="mb-1.5 text-sm font-medium">Dauer</div>
              <div className="flex flex-wrap gap-2">
                {page.durations.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setDuration(m)}
                    className={cn(
                      'inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-sm transition-colors',
                      duration === m ? 'border-primary bg-primary-soft text-primary' : 'border-border hover:bg-hover',
                    )}
                  >
                    <Clock className="h-3.5 w-3.5" /> {formatDuration(m)}
                  </button>
                ))}
              </div>
            </div>
          )}
          {page.durations.length === 1 && (
            <div className="inline-flex items-center gap-1.5 text-sm text-muted">
              <Clock className="h-4 w-4" /> {formatDuration(page.durations[0]!)}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <div className="flex items-center gap-1">
              <Button size="sm" variant="ghost" disabled={week === 0} onClick={() => setWeek((w) => w - 1)} aria-label="Frühere Termine">
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <span className="text-sm font-medium tabular-nums">
                {fmt(range.start, tz, { day: '2-digit', month: '2-digit' })} – {fmt(new Date(Date.parse(range.end) - 1).toISOString(), tz, { day: '2-digit', month: '2-digit', year: 'numeric' })}
              </span>
              <Button size="sm" variant="ghost" disabled={week >= maxWeek} onClick={() => setWeek((w) => w + 1)} aria-label="Spätere Termine">
                <ChevronRight className="h-4 w-4" />
              </Button>
            </div>
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <Globe className="h-3.5 w-3.5" />
              <Select className="h-8 w-52! text-xs" value={tz} onChange={(e) => setTz(e.target.value)} aria-label="Zeitzone">
                {zones.map((z) => (
                  <option key={z} value={z}>
                    {z}
                  </option>
                ))}
              </Select>
            </label>
          </div>

          {slots.isLoading ? (
            <div className="flex justify-center py-8">
              <Spinner />
            </div>
          ) : slots.error ? (
            <p className="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{errorMessage(slots.error)}</p>
          ) : grouped.length === 0 ? (
            <div className="rounded-xl border border-border bg-surface-2 px-4 py-6 text-center text-sm text-muted">
              Keine freien Termine in diesem Zeitraum.
              {week < maxWeek && (
                <div className="mt-2">
                  <Button size="sm" onClick={() => setWeek((w) => w + 1)}>
                    Nächste Woche ansehen
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              {grouped.map(([day, list]) => (
                <div key={day}>
                  <div className="mb-1.5 text-sm font-medium">{fmtDayLong(list[0]!, tz)}</div>
                  <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
                    {list.map((s) => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => setSlot(s)}
                        className="h-9 rounded-lg border border-primary/40 text-sm font-medium tabular-nums text-primary transition-colors hover:bg-primary-soft"
                      >
                        {fmtTime(s, tz)}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </Shell>
  );
}

function BookingForm({
  base,
  page,
  slot,
  duration,
  tz,
  onBack,
  onDone,
  onTaken,
}: {
  base: string;
  page: PublicBookingPage;
  slot: string;
  duration: number;
  tz: string;
  onBack: () => void;
  onDone: (r: PublicBookingResult) => void;
  onTaken: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [notes, setNotes] = useState('');
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [website, setWebsite] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const end = new Date(Date.parse(slot) + duration * 60_000).toISOString();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      const r = await api<PublicBookingResult>(`${base}/book`, {
        method: 'POST',
        body: { duration, start: slot, name, email, phone: phone || undefined, notes: notes || undefined, answers, timeZone: tz, website },
      });
      onDone(r);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'slot_taken') {
        onTaken();
        return;
      }
      setErr(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="space-y-3" onSubmit={(e) => void submit(e)}>
      <div className="rounded-xl border border-primary/30 bg-primary-soft/50 px-3 py-2 text-sm">
        <div className="font-medium">{fmtRange(slot, end, tz)}</div>
        <div className="text-xs text-muted">{tz}</div>
      </div>
      <Field label="Name">
        <Input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} autoComplete="name" autoFocus />
      </Field>
      <Field label="E-Mail-Adresse">
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required maxLength={254} autoComplete="email" />
      </Field>
      {page.phoneRequired && (
        <Field label="Telefonnummer" hint="Unter dieser Nummer wirst du angerufen.">
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} required maxLength={40} autoComplete="tel" />
        </Field>
      )}
      {page.questions.map((q) => (
        <Field key={q.id} label={`${q.label}${q.required ? '' : ' (optional)'}`}>
          {q.multiline ? (
            <Textarea rows={3} maxLength={2000} required={q.required} value={answers[q.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
          ) : (
            <Input maxLength={2000} required={q.required} value={answers[q.id] ?? ''} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />
          )}
        </Field>
      ))}
      {page.notesField && (
        <Field label="Notiz (optional)">
          <Textarea rows={3} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      )}
      {/* Honeypot: für Menschen unsichtbar, Bots füllen es aus */}
      <div aria-hidden="true" style={{ position: 'absolute', left: '-10000px', top: 'auto', width: 1, height: 1, overflow: 'hidden' }}>
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(e) => setWebsite(e.target.value)} />
        </label>
      </div>
      {err && <p className="rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</p>}
      <div className="flex flex-wrap justify-between gap-2 pt-1">
        <Button type="button" onClick={onBack}>
          <ChevronLeft className="h-4 w-4" /> Andere Zeit
        </Button>
        <Button type="submit" variant="primary" loading={busy}>
          Termin buchen
        </Button>
      </div>
      <p className="text-xs text-muted">Deine Angaben gehen nur an {page.ownerName} und werden für diesen Termin verwendet.</p>
    </form>
  );
}

function BookingDone({ result: r, tz }: { result: PublicBookingResult; tz: string }) {
  return (
    <Shell>
      <div className="mb-4 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-success/10 text-success">
          <CalendarCheck className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">Termin gebucht</h1>
          <p className="text-sm text-muted">
            {r.title} mit {r.ownerName}
          </p>
        </div>
      </div>
      <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-3">
        <div className="flex items-start gap-2 text-sm">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <div>
            <div>{fmtRange(r.start, r.end, tz)}</div>
            <div className="text-xs text-muted">{tz}</div>
          </div>
        </div>
        <LocationLine kind={r.locationKind} location={r.location} meetingUrl={r.meetingUrl} />
      </div>
      <p className="mt-4 text-sm text-muted">
        {r.confirmationSent ? 'Du erhältst eine Bestätigung per E-Mail.' : 'Bitte notiere dir den Termin – eine Bestätigung per E-Mail ist nicht möglich.'} Über den
        folgenden Link kannst du den Termin bei Bedarf absagen:
      </p>
      <a href={safeHttpUrl(r.cancelUrl) ?? undefined} className="mt-1 block break-all text-sm text-primary hover:underline">
        {r.cancelUrl}
      </a>
      <div className="mt-4">
        <Button onClick={() => downloadIcs(r)}>
          <Download className="h-4 w-4" /> In den Kalender (.ics)
        </Button>
      </div>
    </Shell>
  );
}

/* ───────────────────────────── Stornieren ───────────────────────────── */

function CancelPage({ token }: { token: string }) {
  const path = `/booking/public/cancel/${encodeURIComponent(token)}`;
  const { data, error, isLoading, refetch } = useQuery({ queryKey: ['booking-cancel', token], queryFn: () => api<PublicBookingCancelInfo>(path), retry: false });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  const tz = browserTimeZone();

  if (isLoading) {
    return (
      <Shell>
        <div className="flex justify-center py-10">
          <Spinner />
        </div>
      </Shell>
    );
  }
  if (error || !data) return <NotFound text={error instanceof ApiError && error.status === 404 ? 'Diese Buchung gibt es nicht (mehr).' : errorMessage(error)} />;

  const cancel = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api(path, { method: 'POST', body: {} });
      await refetch();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const cancelled = data.status === 'cancelled';
  return (
    <Shell>
      <div className="mb-4 flex items-start gap-3">
        <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', cancelled ? 'bg-danger/10 text-danger' : 'bg-primary/10 text-primary')}>
          {cancelled ? <CalendarX className="h-5 w-5" /> : <CalendarCheck className="h-5 w-5" />}
        </span>
        <div className="min-w-0">
          <h1 className="text-lg font-semibold">{cancelled ? 'Termin abgesagt' : 'Dein Termin'}</h1>
          <p className="text-sm text-muted">
            {data.title} mit {data.ownerName}
          </p>
        </div>
      </div>
      <div className={cn('space-y-3 rounded-xl border border-border bg-surface-2 p-3', cancelled && 'opacity-70')}>
        <div className="flex items-start gap-2 text-sm">
          <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted" />
          <div>
            <div className={cn(cancelled && 'line-through')}>{fmtRange(data.start, data.end, tz)}</div>
            <div className="text-xs text-muted">{tz}</div>
          </div>
        </div>
        {!cancelled && <LocationLine kind={data.locationKind} location={data.location} meetingUrl={data.meetingUrl} />}
      </div>
      {err && <p className="mt-3 rounded-xl border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</p>}
      {!cancelled && !data.past && (
        <div className="mt-4">
          {ask ? (
            <div className="space-y-2 rounded-xl border border-danger/40 bg-danger/5 p-3">
              <p className="text-sm">Termin wirklich absagen? {data.ownerName} wird benachrichtigt.</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" loading={busy} onClick={() => void cancel()}>
                  Ja, absagen
                </Button>
                <Button onClick={() => setAsk(false)}>Nein</Button>
              </div>
            </div>
          ) : (
            <Button onClick={() => setAsk(true)}>
              <CalendarX className="h-4 w-4" /> Termin absagen
            </Button>
          )}
        </div>
      )}
      {!cancelled && data.past && <p className="mt-4 text-sm text-muted">Der Termin liegt in der Vergangenheit.</p>}
    </Shell>
  );
}
