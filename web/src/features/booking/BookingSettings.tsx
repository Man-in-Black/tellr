/**
 * Einstellungen → Terminbuchung: eigene Buchungsseiten verwalten (anlegen, ändern, Link kopieren/erneuern,
 * löschen) und die Übersicht der eingegangenen Buchungen (anstehend, vergangen, storniert).
 */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CalendarCheck, Clock, ExternalLink, Link2, MapPin, Pencil, Phone, Plus, RefreshCw, Trash2, Video, X } from 'lucide-react';
import { BOOKING_LOCATION_LABELS, type Booking, type BookingLocationKind, type BookingPage } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { safeHttpUrl } from '@/lib/utils';
import { Badge, Button, CopyButton, EmptyState, IconButton, Skeleton, Spinner, Tabs, useConfirm } from '@/components/ui';
import { HelpBox, SectionHeader } from '@/features/settings/ui';
import { bookingApi, bookingKeys, formatDuration, useBookingPages, useBookings, WEEKDAY_SHORT, type BookingScope } from './api';
import { PageEditor } from './PageEditor';

export const LOCATION_ICONS: Record<BookingLocationKind, typeof Video> = { tellr: Video, online: Video, phone: Phone, inperson: MapPin };

export default function BookingSettings() {
  const [tab, setTab] = useState<'pages' | 'bookings'>('pages');
  return (
    <div className="space-y-5">
      <SectionHeader
        title="Terminbuchung"
        description="Buchungsseiten, über die andere ohne Anmeldung einen freien Termin in deinem Kalender buchen können – wie Calendly. Freie Zeiten ergeben sich aus deiner Verfügbarkeit minus belegten Terminen."
      />
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { value: 'pages', label: 'Buchungsseiten' },
          { value: 'bookings', label: 'Buchungen' },
        ]}
      />
      {tab === 'pages' ? <PagesTab /> : <BookingsTab />}
    </div>
  );
}

/* ───────────────────────────── Buchungsseiten ───────────────────────────── */

function availabilitySummary(p: BookingPage): string {
  const days = [...new Set(p.windows.map((w) => w.day))];
  if (!days.length) return 'keine Verfügbarkeit';
  const order = [1, 2, 3, 4, 5, 6, 0];
  return order
    .filter((d) => days.includes(d))
    .map((d) => WEEKDAY_SHORT[d])
    .join(', ');
}

function PagesTab() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useBookingPages();
  const [editing, setEditing] = useState<BookingPage | 'new' | null>(null);
  const { confirm, dialog } = useConfirm();
  const invalidate = () => qc.invalidateQueries({ queryKey: bookingKeys.pages });

  const remove = useMutation({
    mutationFn: (id: string) => bookingApi.remove(id),
    onSuccess: () => {
      toast.success('Buchungsseite gelöscht');
      void invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const newLink = useMutation({
    mutationFn: (id: string) => bookingApi.newLink(id),
    onSuccess: () => {
      toast.success('Neuer Link erzeugt – der bisherige funktioniert nicht mehr');
      void invalidate();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (isLoading) return <Skeleton className="h-40 w-full rounded-2xl" />;
  if (error || !data) return <HelpBox tone="danger">{errorMessage(error)}</HelpBox>;

  return (
    <div className="space-y-4">
      {!data.allowed && (
        <HelpBox tone="warning">Buchungsseiten sind in dieser Instanz von der Administration abgeschaltet. Bestehende Seiten sind öffentlich nicht erreichbar.</HelpBox>
      )}
      <div className="flex justify-end">
        <Button variant="primary" disabled={!data.allowed} onClick={() => setEditing('new')}>
          <Plus className="h-4 w-4" /> Neue Buchungsseite
        </Button>
      </div>
      {data.pages.length === 0 ? (
        <EmptyState icon={<CalendarCheck className="h-8 w-8" />} title="Noch keine Buchungsseite">
          Lege eine Seite an und teile den Link – Besucher wählen dann selbst einen freien Termin.
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {data.pages.map((p) => {
            const Icon = LOCATION_ICONS[p.location.kind];
            return (
              <section key={p.id} className="rounded-2xl border border-border bg-surface p-4 shadow-card">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-[1_1_16rem]">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="truncate text-sm font-semibold">{p.title}</h2>
                      {p.active && data.allowed ? <Badge tone="success">Aktiv</Badge> : <Badge tone="neutral">Inaktiv</Badge>}
                      {p.upcoming > 0 && <Badge tone="primary">{p.upcoming} anstehend</Badge>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5" />
                        {p.durations.map(formatDuration).join(' / ')}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Icon className="h-3.5 w-3.5" />
                        {BOOKING_LOCATION_LABELS[p.location.kind]}
                      </span>
                      <span>{availabilitySummary(p)}</span>
                      <span>{p.timeZone}</span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <IconButton label="Bearbeiten" onClick={() => setEditing(p)}>
                      <Pencil className="h-4 w-4" />
                    </IconButton>
                    <IconButton
                      label="Neuen Link erzeugen"
                      onClick={async () => {
                        if (await confirm('Neuen Link erzeugen? Der bisherige Link funktioniert danach nicht mehr (bestehende Buchungen bleiben).')) newLink.mutate(p.id);
                      }}
                    >
                      <RefreshCw className="h-4 w-4" />
                    </IconButton>
                    <IconButton
                      label="Löschen"
                      onClick={async () => {
                        if (await confirm(`Buchungsseite „${p.title}“ löschen? Der Link funktioniert danach nicht mehr; bereits gebuchte Termine bleiben bestehen.`, { danger: true }))
                          remove.mutate(p.id);
                      }}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-2 rounded-xl border border-border bg-surface-2 p-1.5 pl-3">
                  <Link2 className="h-3.5 w-3.5 shrink-0 text-muted" />
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">{p.url}</code>
                  <a
                    href={safeHttpUrl(p.url) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-surface px-2.5 text-xs font-medium hover:bg-hover"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-muted" /> Öffnen
                  </a>
                  <CopyButton value={p.url} label="Link kopieren" />
                </div>
              </section>
            );
          })}
        </div>
      )}
      {editing && (
        <PageEditor
          page={editing === 'new' ? null : editing}
          meetAvailable={data.meetAvailable}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void invalidate();
          }}
        />
      )}
      {dialog}
    </div>
  );
}

/* ───────────────────────────── Buchungen ───────────────────────────── */

const fmtDay = (iso: string) => new Intl.DateTimeFormat('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
const fmtTime = (iso: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

function BookingsTab() {
  const [scope, setScope] = useState<BookingScope>('upcoming');
  const { data, isLoading, error } = useBookings(scope);
  return (
    <div className="space-y-4">
      <Tabs
        value={scope}
        onChange={setScope}
        tabs={[
          { value: 'upcoming', label: 'Anstehend' },
          { value: 'past', label: 'Vergangen' },
          { value: 'cancelled', label: 'Storniert' },
        ]}
      />
      {isLoading ? (
        <div className="flex justify-center py-8">
          <Spinner />
        </div>
      ) : error || !data ? (
        <HelpBox tone="danger">{errorMessage(error)}</HelpBox>
      ) : data.length === 0 ? (
        <EmptyState icon={<CalendarCheck className="h-8 w-8" />} title={scope === 'upcoming' ? 'Keine anstehenden Buchungen' : 'Keine Buchungen'} />
      ) : (
        <div className="space-y-2">
          {data.map((b) => (
            <BookingRow key={b.id} booking={b} />
          ))}
        </div>
      )}
    </div>
  );
}

function BookingRow({ booking: b }: { booking: Booking }) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['booking'] });
  };
  const cancel = useMutation({
    mutationFn: () => bookingApi.cancel(b.id),
    onSuccess: () => {
      toast.success(b.invited || b.mailSent ? 'Buchung storniert – der Besucher wird benachrichtigt' : 'Buchung storniert');
      refresh();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const remove = useMutation({
    mutationFn: () => bookingApi.removeBooking(b.id),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  const upcoming = b.status === 'confirmed' && Date.parse(b.end) > Date.now();
  const meeting = safeHttpUrl(b.meetingUrl);
  const Icon = LOCATION_ICONS[b.locationKind];

  return (
    <section className="rounded-xl border border-border bg-surface px-4 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <button type="button" className="min-w-0 flex-[1_1_16rem] text-left" onClick={() => setOpen((v) => !v)}>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold tabular-nums">
              {fmtDay(b.start)}, {fmtTime(b.start)}–{fmtTime(b.end)}
            </span>
            <span className="truncate">{b.name}</span>
            {b.status === 'cancelled' && <Badge tone="danger">{b.cancelledBy === 'owner' ? 'Von dir storniert' : 'Vom Besucher storniert'}</Badge>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 text-xs text-muted">
            <span>{b.pageTitle}</span>
            <span>{b.email}</span>
            <span className="inline-flex items-center gap-1">
              <Icon className="h-3.5 w-3.5" />
              {BOOKING_LOCATION_LABELS[b.locationKind]}
            </span>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {meeting && upcoming && (
            <a href={meeting} target="_blank" rel="noopener noreferrer" className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border px-2.5 text-xs font-medium hover:bg-hover">
              <Video className="h-3.5 w-3.5" /> Teilnehmen
            </a>
          )}
          {upcoming ? (
            <Button
              size="sm"
              loading={cancel.isPending}
              onClick={async () => {
                if (await confirm(`Buchung von ${b.name} stornieren? Der Termin wird aus deinem Kalender gelöscht${b.invited || b.mailSent ? ' und der Besucher benachrichtigt' : ''}.`, { danger: true }))
                  cancel.mutate();
              }}
            >
              <X className="h-3.5 w-3.5" /> Stornieren
            </Button>
          ) : (
            <IconButton label="Aus der Liste entfernen" onClick={() => remove.mutate()}>
              <Trash2 className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>
      {open && (
        <dl className="mt-3 grid gap-x-4 gap-y-1 border-t border-border pt-3 text-xs sm:grid-cols-[10rem_1fr]">
          {b.phone && (
            <>
              <dt className="text-muted">Telefon</dt>
              <dd>{b.phone}</dd>
            </>
          )}
          {b.location && (
            <>
              <dt className="text-muted">Ort</dt>
              <dd className="break-all">{b.location}</dd>
            </>
          )}
          {b.answers.map((a, i) => (
            <div key={i} className="contents">
              <dt className="text-muted">{a.label}</dt>
              <dd className="whitespace-pre-wrap">{a.value}</dd>
            </div>
          ))}
          {b.notes && (
            <>
              <dt className="text-muted">Notiz</dt>
              <dd className="whitespace-pre-wrap">{b.notes}</dd>
            </>
          )}
          <dt className="text-muted">Benachrichtigung</dt>
          <dd>{b.invited ? 'Einladung über den Kalender' : b.mailSent ? 'Bestätigungsmail mit Kalenderdatei' : 'keine (kein Mailkonto bzw. Versand fehlgeschlagen)'}</dd>
          <dt className="text-muted">Gebucht am</dt>
          <dd>
            {fmtDay(b.createdAt)}, {fmtTime(b.createdAt)}
          </dd>
        </dl>
      )}
      {dialog}
    </section>
  );
}
