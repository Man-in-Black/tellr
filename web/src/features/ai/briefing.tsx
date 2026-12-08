/**
 * KI-Briefing vor Terminen: Karte im Termin-Detail, Dialog zum Lesen (Aktualisieren, Fragen im KI-Chat) und
 * die Erinnerung kurz vor Beginn. Der Server erstellt Briefings für Termine mit externen Teilnehmenden etwa
 * eine Stunde vorher selbst (Einstellungen → KI-Assistent) und meldet Fortschritt per „ai.briefing“.
 */
import { useEffect, useSyncExternalStore, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { de } from 'date-fns/locale';
import { AlertTriangle, BotMessageSquare, ExternalLink, FileText, Layers, MessageSquareText, RefreshCw, Sparkles, UserRound, X } from 'lucide-react';
import type { CalendarEvent, MeetingBriefing, MeetingBriefingEvent, MeetingBriefingInfo, MeetingBriefingRef } from '@tellr/shared';
import { Badge, Button, Card, IconButton, Modal, Skeleton, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useServerEvent } from '@/lib/events';
import { browserTz, useFeature, useSettings } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { eventDescription, formatEventRange } from '@/features/calendar/utils';
import { pushActiveHere, showSystemNotification } from '@/features/notifications/push';
import { PrepPerson, useExternalAttendees } from '@/features/timeline/MeetingPrep';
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
    <Modal open size="full" onClose={closeBriefing} className="sm:max-w-6xl">
      <BriefingView key={briefingKey(ev).join('|')} event={ev} />
    </Modal>
  );
}

/** Abschnitte mit Gesprächsvorschlägen – stehen als eigene Karte unter der Zusammenfassung */
const TALK_HEADING = /^(vorschl|für das gespräch|fürs gespräch|gesprächspunkte|ansprechen)/i;

/**
 * Briefing in Zusammenfassung und Gesprächspunkte teilen. Überschriften schreibt die KI als eigene fette Zeile
 * („**Offene Punkte**“), manchmal mit Text dahinter („**Worum es geht** – …“).
 */
export function splitBriefing(md: string): { summary: string; talk: string | null } {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const heading = (l: string) => /^\s*\*\*([^*]{2,80})\*\*\s*(?:[:–—-]\s*)?(.*)$/.exec(l);
  let from = -1;
  let to = lines.length;
  lines.forEach((l, i) => {
    const h = heading(l);
    if (!h) return;
    if (from < 0 && TALK_HEADING.test(h[1]!.trim())) from = i;
    else if (from >= 0 && i > from && to === lines.length) to = i;
  });
  if (from < 0) return { summary: md.trim(), talk: null };
  const first = heading(lines[from]!)![2]!.trim();
  const talk = [first, ...lines.slice(from + 1, to)].join('\n').trim();
  const summary = [...lines.slice(0, from), ...lines.slice(to)].join('\n').trim();
  return { summary, talk: talk || null };
}

function BriefingView({ event }: { event: MeetingBriefingEvent }) {
  const qc = useQueryClient();
  const { data: b, isLoading } = useBriefing(event);
  const running = b?.status === 'running';
  const timeline = useFeature('timeline');
  const externals = useExternalAttendees(event);
  const people = b?.people.length ? b.people : externals;
  const parts = b?.content ? splitBriefing(b.content) : null;

  const cite = (n: number) => {
    const s = b?.sources.find((x) => x.n === n);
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

  /* ── linke Spalte: Zusammenfassung bzw. Zustand ── */
  let left: ReactNode;
  if (isLoading) {
    left = <Skeleton className="h-72 w-full rounded-2xl" />;
  } else if (!b || (!b.content && b.status === 'failed')) {
    left = (
      <Card title="Zusammenfassung" icon={<FileText />}>
        <div className="space-y-3 text-sm">
          {b?.error && (
            <div className="flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/5 p-3 text-danger">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /> {b.error}
            </div>
          )}
          <p className="text-muted">
            Tellr sammelt Mails, Chats, Notizen, Aufgaben, Anrufe, Dokumente und frühere Termine zu den Teilnehmenden und lässt die KI
            daraus ein kurzes Briefing schreiben. Rechts siehst du schon jetzt, was es zu den Personen gibt.
          </p>
          <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} onClick={() => void startBriefing(qc, event)}>
            {b ? 'Erneut versuchen' : 'Briefing erstellen'}
          </Button>
        </div>
      </Card>
    );
  } else if (!parts) {
    left = (
      <Card title="Zusammenfassung" icon={<FileText />}>
        <div className="flex flex-col items-center gap-3 py-10 text-center text-sm text-muted">
          <Spinner className="h-6 w-6" />
          <div>
            Sammle Mails, Chats, Notizen und Aufgaben
            <br />
            und schreibe das Briefing … das dauert meist unter einer Minute.
          </div>
          <div className="text-xs">Du kannst das Fenster schließen – das Briefing liegt danach beim Termin bereit.</div>
        </div>
      </Card>
    );
  } else {
    left = (
      <>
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
        <Card title="Zusammenfassung" icon={<FileText />}>
          <div className="text-sm leading-relaxed">
            <AiMarkdown text={parts.summary} cite={cite} />
          </div>
        </Card>
        {parts.talk && (
          <Card title="Für das Gespräch" icon={<MessageSquareText />}>
            <div className="text-sm leading-relaxed">
              <AiMarkdown text={parts.talk} cite={cite} />
            </div>
          </Card>
        )}
      </>
    );
  }

  const meta = [formatEventRange({ start: event.start, end: event.end, allDay: false }), event.location].filter(Boolean).join(' · ');

  return (
    <div>
      {/* Kopf: Titel, Zeit, Aktionen */}
      <div className="mb-4 flex flex-wrap items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg">
          <Sparkles className="h-5 w-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold leading-snug">Briefing: {event.title}</h2>
          <div className="text-sm text-muted">{meta}</div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
            {b?.generatedAt && <Badge>Stand {formatDistanceToNow(new Date(b.generatedAt), { addSuffix: true, locale: de })}</Badge>}
            {b?.auto && <Badge>automatisch erstellt</Badge>}
            {!!b?.failed.length && <Badge color="#d97706">nicht erreichbar: {b.failed.join(', ')}</Badge>}
          </div>
        </div>
        {b?.content && (
          <div className="order-last flex w-full flex-wrap items-center gap-2 sm:order-none sm:w-auto">
            <Button size="sm" variant="secondary" icon={<RefreshCw className={cn('h-4 w-4', running && 'animate-spin')} />} disabled={running} onClick={() => void startBriefing(qc, event)}>
              Aktualisieren
            </Button>
            <Button size="sm" variant="primary" icon={<BotMessageSquare className="h-4 w-4" />} onClick={() => void askAboutBriefing(b)}>
              Mit KI besprechen
            </Button>
          </div>
        )}
        <IconButton label="Schließen" size="icon-sm" onClick={closeBriefing} className="shrink-0">
          <X className="h-4 w-4" />
        </IconButton>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">{left}</div>
        <div className="min-w-0 space-y-4">
          <Card title="Teilnehmende" icon={<UserRound />} bodyClassName="px-3 pb-3">
            {people.length === 0 ? (
              <p className="px-2 text-sm text-muted">Keine externen Teilnehmenden.</p>
            ) : timeline ? (
              <div className="space-y-1">
                {people.map((p, i) => (
                  <PrepPerson key={p.address} person={p} eventId={event.eventId} defaultOpen={i < 2} />
                ))}
              </div>
            ) : (
              <ul className="space-y-1 px-2 text-sm">
                {people.map((p) => (
                  <li key={p.address} className="truncate">
                    {p.name ? `${p.name} <${p.address}>` : p.address}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {!!b?.sources.length && (
            <Card title="Quellen" icon={<Layers />} bodyClassName="px-3 pb-3">
              <ol className="max-h-80 space-y-0.5 overflow-auto">
                {b.sources.map((s) => {
                  const target = linkTarget(s.url);
                  return (
                    <li key={s.n}>
                      <SourceLink url={s.url} onNavigate={closeBriefing} className="flex items-baseline gap-2 rounded-md px-1.5 py-1 text-xs hover:bg-hover">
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
            </Card>
          )}
        </div>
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
