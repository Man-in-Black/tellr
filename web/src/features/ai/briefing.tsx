/**
 * KI-Briefing vor Terminen: Karte im Termin-Detail, Dialog zum Lesen (Aktualisieren, Fragen im KI-Chat) und
 * die Erinnerung kurz vor Beginn. Der Server erstellt Briefings für Termine mit externen Teilnehmenden etwa
 * eine Stunde vorher selbst (Einstellungen → KI-Assistent) und meldet Fortschritt per „ai.briefing“.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { de } from 'date-fns/locale';
import { AlertTriangle, BotMessageSquare, ExternalLink, RefreshCw, Sparkles } from 'lucide-react';
import type { CalendarEvent, MeetingBriefing, MeetingBriefingEvent, MeetingBriefingInfo, MeetingBriefingRef } from '@tellr/shared';
import { Button, Modal, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useServerEvent } from '@/lib/events';
import { browserTz, useFeature, useSettings } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { eventDescription } from '@/features/calendar/utils';
import { pushActiveHere, showSystemNotification } from '@/features/notifications/push';
import { useExternalAttendees } from '@/features/timeline/MeetingPrep';
import { AiMarkdown } from './AiMarkdown';
import { openAiChat } from './chat-store';
import { SourceIcon, SourceLink, linkTarget } from './sources';

/* ───────────────────────────── Daten ───────────────────────────── */

const refOf = (e: MeetingBriefingRef): MeetingBriefingRef => ({ accountId: e.accountId, calendarId: e.calendarId, eventId: e.eventId, start: e.start });
const briefingKey = (r: MeetingBriefingRef) => ['ai', 'briefing', r.accountId, r.calendarId, r.eventId, r.start] as const;

/** Termin aus dem Kalender → Angaben für das Briefing */
export function briefingEventOf(ev: CalendarEvent): MeetingBriefingEvent {
  const description = eventDescription(ev).trim();
  return {
    accountId: ev.accountId,
    calendarId: ev.calendarId,
    eventId: ev.id,
    start: ev.start,
    end: ev.end,
    title: ev.title || '(Ohne Titel)',
    location: ev.location ?? null,
    description: description ? description.slice(0, 8000) : null,
    organizer: ev.organizer ?? null,
    attendees: (ev.attendees ?? []).map((a) => ({ name: a.name, address: a.address, type: a.type })),
  };
}

/** Link auf den Termin, der das Briefing gleich öffnet */
export function briefingUrl(r: MeetingBriefingRef): string {
  return `/calendar?${new URLSearchParams({ event: r.eventId, acc: r.accountId, cal: r.calendarId, date: r.start, briefing: '1' }).toString()}`;
}

export function useBriefing(ref: MeetingBriefingRef | null, enabled = true) {
  const ai = useFeature('ai');
  return useQuery({
    queryKey: ref ? briefingKey(ref) : ['ai', 'briefing', 'none'],
    queryFn: () => api<MeetingBriefing | null>('/ai/briefings/by-event', { query: { ...refOf(ref!) } }),
    enabled: ai && enabled && !!ref,
    staleTime: 60_000,
    retry: false,
  });
}

/** Erstellen bzw. aktualisieren – läuft auf dem Server weiter, auch wenn der Dialog zugeht */
async function startBriefing(qc: ReturnType<typeof useQueryClient>, ev: MeetingBriefingEvent) {
  try {
    const info = await api<MeetingBriefingInfo>('/ai/briefings', { method: 'POST', body: { event: ev, timeZone: browserTz() } });
    qc.setQueryData<MeetingBriefing | null>(briefingKey(ev), (old) =>
      old ? { ...old, ...info } : { ...info, content: null, sources: [], failed: [], people: [] },
    );
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

async function askAboutBriefing(b: MeetingBriefingInfo) {
  try {
    const ctx = await api<{ title: string; text: string }>(`/ai/briefings/${encodeURIComponent(b.id)}/chat-context`);
    openAiChat({ key: `briefing|${b.id}`, context: { kind: 'briefing', title: ctx.title, text: ctx.text } });
    closeBriefing();
  } catch (err) {
    toast.error(errorMessage(err));
  }
}

/* ───────────────────────────── Dialog (global) ───────────────────────────── */

let current: MeetingBriefingEvent | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openBriefing(ev: MeetingBriefingEvent) {
  current = ev;
  emit();
}

export function closeBriefing() {
  current = null;
  emit();
}

function useBriefingDialog() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

function BriefingDialog() {
  const ev = useBriefingDialog();
  if (!ev) return null;
  return (
    <Modal
      open
      size="lg"
      onClose={closeBriefing}
      title={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Sparkles className="h-4 w-4 shrink-0 text-primary" />
          <span className="truncate">Briefing: {ev.title}</span>
        </span>
      }
      className="sm:max-h-[85vh]"
    >
      <BriefingView key={briefingKey(ev).join('|')} event={ev} />
    </Modal>
  );
}

function BriefingView({ event }: { event: MeetingBriefingEvent }) {
  const qc = useQueryClient();
  const { data: b, isLoading } = useBriefing(event);
  const [showSources, setShowSources] = useState(false);
  const running = b?.status === 'running';

  if (isLoading) {
    return (
      <div className="flex items-center gap-2 py-10 text-sm text-muted">
        <Spinner className="h-4 w-4" /> Lade Briefing …
      </div>
    );
  }
  if (!b || (!b.content && b.status === 'failed')) {
    return (
      <div className="space-y-3 py-4 text-sm">
        {b?.error && (
          <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-3 text-danger">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {b.error}
          </div>
        )}
        <p className="text-muted">
          Tellr sammelt Mails, Chats, Notizen, Aufgaben, Anrufe, Dokumente und frühere Termine zu den Teilnehmenden und lässt die KI
          daraus ein kurzes Briefing schreiben.
        </p>
        <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => void startBriefing(qc, event)}>
          {b ? 'Erneut versuchen' : 'Briefing erstellen'}
        </Button>
      </div>
    );
  }
  if (!b.content) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted">
        <Spinner className="h-6 w-6" />
        <div>
          Sammle Mails, Chats, Notizen und Aufgaben
          <br />
          und schreibe das Briefing … das dauert meist unter einer Minute.
        </div>
        <div className="text-xs">Du kannst den Dialog schließen – das Briefing liegt danach beim Termin bereit.</div>
      </div>
    );
  }

  const cite = (n: number) => {
    const s = b.sources.find((x) => x.n === n);
    if (!s) return <span className="text-xs text-muted">[{n}]</span>;
    return (
      <SourceLink
        url={s.url}
        onNavigate={closeBriefing}
        title={`${s.title} – ${s.source}`}
        className="mx-px inline-flex h-4 min-w-4 -translate-y-px items-center justify-center rounded bg-primary-soft px-1 align-middle text-[10px] font-semibold text-primary no-underline hover:bg-primary hover:text-primary-fg"
      >
        {n}
      </SourceLink>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
        {b.generatedAt && (
          <span>
            Stand {formatDistanceToNow(new Date(b.generatedAt), { addSuffix: true, locale: de })}
            {b.auto ? ' · automatisch erstellt' : ''}
          </span>
        )}
        {b.people.length > 0 && <span className="truncate">Zu: {b.people.map((p) => p.name || p.address).join(', ')}</span>}
      </div>
      {running && (
        <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary-soft/50 px-3 py-2 text-xs text-primary">
          <Spinner className="h-3.5 w-3.5" /> Wird aktualisiert …
        </div>
      )}
      {b.status === 'failed' && b.error && (
        <div className="flex items-start gap-2 rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 text-xs text-warning">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" /> Aktualisieren fehlgeschlagen: {b.error}
        </div>
      )}
      <div className="text-sm leading-relaxed">
        <AiMarkdown text={b.content} cite={cite} />
      </div>

      {(b.sources.length > 0 || b.failed.length > 0) && (
        <div className="rounded-lg border border-border bg-surface-2/60 text-xs">
          <button type="button" onClick={() => setShowSources((o) => !o)} className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-muted hover:text-fg">
            <span className="min-w-0 flex-1 truncate">
              {b.sources.length} Quellen{b.failed.length ? ` · nicht erreichbar: ${b.failed.join(', ')}` : ''}
            </span>
            <span className="shrink-0">{showSources ? 'ausblenden' : 'anzeigen'}</span>
          </button>
          {showSources && (
            <ol className="max-h-64 space-y-0.5 overflow-auto border-t border-border px-1.5 py-1.5">
              {b.sources.map((s) => {
                const target = linkTarget(s.url);
                return (
                  <li key={s.n}>
                    <SourceLink url={s.url} onNavigate={closeBriefing} className="flex items-baseline gap-2 rounded-md px-1.5 py-1 hover:bg-hover">
                      <span className="w-5 shrink-0 text-right font-semibold text-success">{s.n}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-fg">{s.title}</span>
                        <span className="flex items-center gap-1 truncate text-muted">
                          <SourceIcon icon={s.icon} className="h-3 w-3 shrink-0" />
                          <span className="truncate">{[s.source, s.location].filter(Boolean).join(' · ')}</span>
                        </span>
                      </span>
                      {target && 'external' in target && <ExternalLink className="h-3 w-3 shrink-0 self-center text-subtle" />}
                    </SourceLink>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">
        <Button size="sm" variant="secondary" icon={<RefreshCw className={cn('h-4 w-4', running && 'animate-spin')} />} disabled={running} onClick={() => void startBriefing(qc, event)}>
          Aktualisieren
        </Button>
        <Button size="sm" variant="primary" icon={<BotMessageSquare className="h-4 w-4" />} onClick={() => void askAboutBriefing(b)}>
          Fragen stellen
        </Button>
      </div>
    </div>
  );
}

/* ───────────────────────────── Karte im Termin ───────────────────────────── */

/** Prominente Karte „KI-Briefing“ im Termin-Detail (nur mit externen Teilnehmenden oder vorhandenem Briefing) */
export function BriefingCard({ event, autoOpen }: { event: CalendarEvent; autoOpen?: boolean }) {
  const ai = useFeature('ai');
  const qc = useQueryClient();
  const externals = useExternalAttendees(event);
  const usable = ai && !event.busyOnly && event.status !== 'cancelled';
  const bev = briefingEventOf(event);
  const { data: b, isLoading } = useBriefing(bev, usable);

  useEffect(() => {
    if (autoOpen && usable) openBriefing(briefingEventOf(event));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoOpen, event.id, event.start]);

  if (!usable || (!externals.length && !b)) return null;
  const running = b?.status === 'running';
  const ended = Date.parse(event.end) < Date.now();

  const status = isLoading
    ? 'Lade …'
    : running
      ? b?.content
        ? 'Wird aktualisiert …'
        : 'Wird erstellt …'
      : b?.content
        ? `Bereit · Stand ${formatDistanceToNow(new Date(b.generatedAt ?? b.updatedAt), { addSuffix: true, locale: de })}`
        : b?.status === 'failed'
          ? 'Fehlgeschlagen – erneut versuchen'
          : ended
            ? 'Kein Briefing erstellt'
            : 'Mails, Chats, Notizen und Aufgaben zusammenfassen';

  return (
    <section className="rounded-xl border border-primary/30 bg-primary-soft/40 p-3">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-fg">
          {running ? <Spinner className="h-3.5 w-3.5" /> : <Sparkles className="h-4 w-4" />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">KI-Briefing</div>
          <div className={cn('text-xs', b?.status === 'failed' && !b.content ? 'text-danger' : 'text-muted')}>{status}</div>
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {b?.content ? (
          <>
            <Button size="sm" variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => openBriefing(bev)}>
              Briefing öffnen
            </Button>
            <Button size="sm" variant="secondary" icon={<BotMessageSquare className="h-4 w-4" />} onClick={() => void askAboutBriefing(b)}>
              Fragen
            </Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw className={cn('h-4 w-4', running && 'animate-spin')} />} disabled={running} onClick={() => void startBriefing(qc, bev)}>
              Aktualisieren
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="primary"
            icon={<Sparkles className="h-4 w-4" />}
            loading={running}
            disabled={isLoading}
            onClick={() => {
              if (!running) void startBriefing(qc, bev);
              openBriefing(bev);
            }}
          >
            {running ? 'Wird erstellt …' : 'Mit KI vorbereiten'}
          </Button>
        )}
      </div>
    </section>
  );
}

/* ───────────────────────────── Ereignisse + Erinnerung ───────────────────────────── */

/** Dialog-Host, Aktualisierung bei Server-Ereignissen und Erinnerung vor Beginn (Dienst des KI-Moduls) */
export function BriefingService() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { settings } = useSettings();

  useServerEvent('ai.briefing', (e) => {
    const key = briefingKey(e.briefing);
    // Laufend: Status sofort übernehmen; fertig/fehlgeschlagen: ganzes Briefing neu laden
    qc.setQueryData<MeetingBriefing | null>(key, (old) => (old ? { ...old, ...e.briefing } : old));
    if (e.briefing.status !== 'running') void qc.invalidateQueries({ queryKey: key });
  });

  useServerEvent('ai.briefing.reminder', (e) => {
    const ev = e.event;
    const b = e.briefing;
    const ready = !!b?.hasContent;
    const when = e.minutesBefore > 0 ? `in ${e.minutesBefore} Min.` : 'jetzt';
    const body = ready ? `Beginnt ${when} – das Briefing liegt bereit.` : b?.status === 'running' ? `Beginnt ${when} – das Briefing wird gerade erstellt.` : `Beginnt ${when} – jetzt mit KI vorbereiten?`;
    const open = () => {
      if (!ready && b?.status !== 'running') void startBriefing(qc, ev);
      openBriefing(ev);
    };
    toast(`Vorbereitung: ${ev.title}`, {
      description: body,
      duration: 60_000,
      icon: <Sparkles className="h-4 w-4 text-primary" />,
      action: { label: ready ? 'Briefing öffnen' : 'Vorbereiten', onClick: open },
    });
    void (async () => {
      if (!settings.notifications.desktop || !document.hidden || (await pushActiveHere())) return;
      const url = briefingUrl(ev);
      await showSystemNotification(`Vorbereitung: ${ev.title}`, { body, tag: `briefing-${ev.eventId}` }, url, () => navigate(url));
    })();
  });

  return <BriefingDialog />;
}
