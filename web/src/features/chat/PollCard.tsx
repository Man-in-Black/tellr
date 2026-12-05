/**
 * Umfragen und Terminabstimmungen im Tellr-Chat: Karte in der Nachricht (abstimmen, Live-Ergebnisse,
 * beenden, „Termin anlegen“) und Dialog zum Erstellen.
 */
import { lazy, Suspense, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addMinutes, format } from 'date-fns';
import { de } from 'date-fns/locale';
import { BarChart3, CalendarCheck, CalendarClock, Check, Lock, Plus, X } from 'lucide-react';
import { CHAT_POLL_MAX_OPTIONS, pollClosed, type ChatMessage, type ChatPoll, type ChatPollInput, type ChatUser } from '@tellr/shared';
import { Button, Checkbox, IconButton, Input, Modal, Select, Tabs, useConfirm } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { applyNewMessage, chatApi, upsertMessage, useIsGuest, userName } from './api';
import { useMinuteTick } from './status';

const PollEventDialog = lazy(() => import('./PollEventDialog'));

/** Terminvorschlag lesbar: „Mo., 8. Dez. · 10:00–11:00“ */
export function slotLabel(start: string, durationMin: number | null | undefined): string {
  const s = new Date(start);
  const e = addMinutes(s, durationMin ?? 60);
  const sameDay = s.toDateString() === e.toDateString();
  return `${format(s, 'EEE, d. MMM', { locale: de })} · ${format(s, 'HH:mm')}–${format(e, sameDay ? 'HH:mm' : 'd. MMM HH:mm', { locale: de })}`;
}

const optionLabel = (p: ChatPoll, o: ChatPoll['options'][number]) => (p.kind === 'schedule' && o.start ? slotLabel(o.start, p.durationMin) : o.label);

/** Option mit den meisten Stimmen (bei Gleichstand die erste) */
function leader(p: ChatPoll) {
  return p.options.reduce<ChatPoll['options'][number] | null>((best, o) => (o.votes > (best?.votes ?? 0) ? o : best), null);
}

export function PollCard({
  message: m,
  me,
  users,
  memberIds,
}: {
  message: ChatMessage;
  me: string | undefined;
  users: Map<string, ChatUser>;
  /** Mitglieder der Unterhaltung (Teilnehmende für „Termin anlegen“) */
  memberIds: string[];
}) {
  useMinuteTick();
  const qc = useQueryClient();
  const guest = useIsGuest();
  const { confirm, dialog } = useConfirm();
  const p = m.poll!;
  const closed = pollClosed(p);
  const mine = !!me && p.createdBy === me;
  const [busy, setBusy] = useState(false);
  const [eventFor, setEventFor] = useState<string | null>(null);
  const top = closed ? leader(p) : null;
  const max = Math.max(1, ...p.options.map((o) => o.votes));

  const vote = async (optionId: string) => {
    if (closed || busy) return;
    const has = p.myVotes.includes(optionId);
    const next = p.multiple ? (has ? p.myVotes.filter((x) => x !== optionId) : [...p.myVotes, optionId]) : has ? [] : [optionId];
    setBusy(true);
    // Sofort anzeigen, Server-Antwort ersetzt den Stand
    upsertMessage(qc, {
      ...m,
      poll: {
        ...p,
        myVotes: next,
        options: p.options.map((o) => {
          const before = p.myVotes.includes(o.id);
          const after = next.includes(o.id);
          return before === after ? o : { ...o, votes: o.votes + (after ? 1 : -1) };
        }),
      },
    });
    try {
      upsertMessage(qc, await chatApi.vote(m.id, next));
    } catch (err) {
      upsertMessage(qc, m);
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const close = async () => {
    if (!(await confirm('Umfrage beenden? Danach kann niemand mehr abstimmen.'))) return;
    try {
      upsertMessage(qc, await chatApi.closePoll(m.id));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const eventOption = p.options.find((o) => o.id === eventFor);

  return (
    <div className="min-w-0">
      <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted">
        {p.kind === 'schedule' ? <CalendarClock className="h-3.5 w-3.5" /> : <BarChart3 className="h-3.5 w-3.5" />}
        {p.kind === 'schedule' ? 'Terminabstimmung' : 'Umfrage'}
        {closed && (
          <span className="inline-flex items-center gap-0.5 rounded bg-surface-2 px-1 normal-case tracking-normal ring-1 ring-border">
            <Lock className="h-3 w-3" /> beendet
          </span>
        )}
      </div>
      <div className="mb-2 text-[15px] font-semibold leading-snug">{p.question}</div>
      <div className="mb-1 text-xs text-muted">
        {[p.multiple ? 'Mehrere Antworten möglich' : 'Eine Antwort', p.anonymous ? 'anonym' : null, p.kind === 'schedule' && p.durationMin ? `Dauer ${p.durationMin} Min.` : null]
          .filter(Boolean)
          .join(' · ')}
      </div>
      <div className="flex flex-col gap-1.5">
        {p.options.map((o) => {
          const selected = p.myVotes.includes(o.id);
          const pct = p.voterCount ? Math.round((o.votes / p.voterCount) * 100) : 0;
          const names = (o.voterIds ?? []).map((id) => userName(id, users, me));
          const winner = !!top && top.id === o.id && o.votes > 0;
          return (
            <div key={o.id} className="group/opt relative">
              <button
                type="button"
                disabled={closed || busy}
                onClick={() => void vote(o.id)}
                title={names.length ? names.join(', ') : undefined}
                className={cn(
                  'relative flex w-full items-center gap-2 overflow-hidden rounded-lg border px-2.5 py-1.5 text-left text-sm transition-colors',
                  selected ? 'border-primary/60' : 'border-border',
                  !closed && 'hover:border-primary/50 hover:bg-hover',
                  winner && 'border-success/60',
                )}
              >
                <span
                  className={cn('absolute inset-y-0 left-0 transition-[width]', winner ? 'bg-success/15' : 'bg-primary/10')}
                  style={{ width: `${(o.votes / max) * 100 * (p.voterCount ? 1 : 0)}%` }}
                  aria-hidden
                />
                <span
                  className={cn(
                    'relative flex h-4 w-4 shrink-0 items-center justify-center border',
                    p.multiple ? 'rounded' : 'rounded-full',
                    selected ? 'border-primary bg-primary text-primary-fg' : 'border-border-strong bg-surface',
                  )}
                >
                  {selected && <Check className="h-3 w-3" strokeWidth={3} />}
                </span>
                <span className="relative min-w-0 flex-1 break-words">{optionLabel(p, o)}</span>
                <span className="relative shrink-0 text-xs tabular-nums text-muted">
                  {o.votes} {p.voterCount > 0 && <span className="text-subtle">· {pct} %</span>}
                </span>
              </button>
              {!p.anonymous && names.length > 0 && (
                <div className="truncate px-1 pt-0.5 text-[11px] text-subtle">{names.join(', ')}</div>
              )}
              {p.kind === 'schedule' && o.start && mine && !guest && (
                <button
                  type="button"
                  onClick={() => setEventFor(o.id)}
                  className="absolute -right-1 -top-2 hidden rounded-md border border-border bg-surface p-1 text-muted shadow-soft hover:text-fg group-hover/opt:block"
                  title="Termin für diesen Vorschlag anlegen"
                  aria-label="Termin für diesen Vorschlag anlegen"
                >
                  <CalendarCheck className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted">
        <span className="min-w-0 flex-1">
          {p.voterCount === 1 ? '1 Person hat abgestimmt' : `${p.voterCount} Personen haben abgestimmt`}
          {!closed && p.endsAt && ` · endet ${format(new Date(p.endsAt), "d. MMM 'um' HH:mm", { locale: de })}`}
          {closed && p.closedAt && ` · beendet ${format(new Date(p.closedAt), "d. MMM 'um' HH:mm", { locale: de })}`}
        </span>
        {p.kind === 'schedule' && !guest && (closed || mine) && (top ?? leader(p)) && (
          <Button size="sm" variant={closed ? 'primary' : 'secondary'} icon={<CalendarCheck className="h-3.5 w-3.5" />} onClick={() => setEventFor((top ?? leader(p))!.id)}>
            Termin anlegen
          </Button>
        )}
        {mine && !closed && (
          <Button size="sm" onClick={() => void close()}>
            Beenden
          </Button>
        )}
      </div>
      {eventOption?.start && (
        <Suspense fallback={null}>
          <PollEventDialog
            title={p.question}
            start={new Date(eventOption.start)}
            durationMin={p.durationMin ?? 60}
            attendeeIds={memberIds.filter((id) => id !== me)}
            users={users}
            onClose={() => setEventFor(null)}
          />
        </Suspense>
      )}
      {dialog}
    </div>
  );
}

/* ───────────────────────────── Erstellen ───────────────────────────── */

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240, 480];
const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");

/** Nächste volle Stunde + n Tage, 10:00 Uhr – sinnvolle Vorbelegung für Terminvorschläge */
function suggestion(dayOffset: number): string {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(10, 0, 0, 0);
  return toLocalInput(d);
}

export function PollDialog({ conversationId, me, initialKind, onClose, onCreated }: { conversationId: string; me: string | undefined; initialKind: ChatPoll['kind']; onClose(): void; onCreated?(): void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<ChatPoll['kind']>(initialKind);
  const [question, setQuestion] = useState('');
  const [labels, setLabels] = useState<string[]>(['', '']);
  const [slots, setSlots] = useState<string[]>(() => [suggestion(1), suggestion(2)]);
  const [duration, setDuration] = useState(60);
  const [multiple, setMultiple] = useState(initialKind === 'schedule');
  const [anonymous, setAnonymous] = useState(false);
  const [hasEnd, setHasEnd] = useState(false);
  const [endsAt, setEndsAt] = useState(() => toLocalInput(addMinutes(new Date(), 24 * 60)));
  const [busy, setBusy] = useState(false);

  const list = kind === 'schedule' ? slots : labels;
  const setList = kind === 'schedule' ? setSlots : setLabels;
  const filled = useMemo(() => list.filter((x) => x.trim()).length, [list]);
  const valid = !!question.trim() && filled >= 2 && (!hasEnd || new Date(endsAt).getTime() > Date.now());

  const switchKind = (k: ChatPoll['kind']) => {
    setKind(k);
    setMultiple(k === 'schedule');
  };

  const submit = async () => {
    if (!valid) return;
    const input: ChatPollInput = {
      kind,
      question: question.trim(),
      options: kind === 'schedule' ? slots.filter(Boolean).map((s) => ({ start: new Date(s).toISOString() })) : labels.filter((l) => l.trim()).map((label) => ({ label: label.trim() })),
      multiple,
      anonymous,
      endsAt: hasEnd ? new Date(endsAt).toISOString() : null,
      durationMin: kind === 'schedule' ? duration : null,
    };
    setBusy(true);
    try {
      const msg = await chatApi.createPoll(conversationId, input);
      upsertMessage(qc, msg);
      applyNewMessage(qc, msg, me, false);
      onCreated?.();
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={kind === 'schedule' ? 'Terminabstimmung erstellen' : 'Umfrage erstellen'}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={busy} disabled={!valid} onClick={() => void submit()}>
            Erstellen
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Tabs
          value={kind}
          onChange={switchKind}
          tabs={[
            { value: 'poll', label: 'Umfrage' },
            { value: 'schedule', label: 'Terminabstimmung' },
          ]}
        />
        <label className="block text-sm">
          <span className="mb-1 block text-xs font-medium text-muted">{kind === 'schedule' ? 'Worum geht es?' : 'Frage'}</span>
          <Input autoFocus maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={kind === 'schedule' ? 'z. B. Projekt-Kickoff' : 'z. B. Wohin zum Teamessen?'} />
        </label>

        <div>
          <span className="mb-1 block text-xs font-medium text-muted">{kind === 'schedule' ? 'Terminvorschläge' : 'Antwortmöglichkeiten'}</span>
          <div className="flex flex-col gap-1.5">
            {list.map((v, i) => (
              <div key={`${kind}-${i}`} className="flex items-center gap-1.5">
                <Input
                  type={kind === 'schedule' ? 'datetime-local' : 'text'}
                  maxLength={200}
                  value={v}
                  placeholder={`Option ${i + 1}`}
                  onChange={(e) => setList((l) => l.map((x, j) => (j === i ? e.target.value : x)))}
                />
                {list.length > 2 && (
                  <IconButton label="Option entfernen" size="icon-sm" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>
                    <X className="h-4 w-4" />
                  </IconButton>
                )}
              </div>
            ))}
          </div>
          {list.length < CHAT_POLL_MAX_OPTIONS && (
            <Button
              size="sm"
              variant="ghost"
              className="mt-1.5"
              icon={<Plus className="h-4 w-4" />}
              onClick={() => setList((l) => [...l, kind === 'schedule' ? suggestion(l.length + 1) : ''])}
            >
              {kind === 'schedule' ? 'Vorschlag hinzufügen' : 'Option hinzufügen'}
            </Button>
          )}
        </div>

        {kind === 'schedule' && (
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-medium text-muted">Dauer</span>
            <Select value={duration} onChange={(e) => setDuration(Number(e.target.value))}>
              {DURATIONS.map((d) => (
                <option key={d} value={d}>
                  {d < 60 ? `${d} Minuten` : d % 60 ? `${Math.floor(d / 60)} Std. ${d % 60} Min.` : `${d / 60} ${d === 60 ? 'Stunde' : 'Stunden'}`}
                </option>
              ))}
            </Select>
          </label>
        )}

        <div className="flex flex-col gap-2">
          <Checkbox checked={multiple} onChange={setMultiple} label="Mehrere Antworten erlauben" />
          <Checkbox checked={anonymous} onChange={setAnonymous} label="Anonym (Namen werden nicht angezeigt)" />
          <div className="flex flex-wrap items-center gap-2">
            <Checkbox checked={hasEnd} onChange={setHasEnd} label="Endet automatisch am" />
            {hasEnd && <Input type="datetime-local" className="w-auto!" value={endsAt} min={toLocalInput(new Date())} onChange={(e) => setEndsAt(e.target.value)} />}
          </div>
        </div>
      </div>
    </Modal>
  );
}
