/**
 * Tagesabschluss: Lücken im Arbeitstag und Vorschläge aus Terminen, Anrufen und (optional) gesendeten
 * Mails – jeweils mit einem Klick als Zeiteintrag übernehmbar. Das Projekt schlägt der Server vor
 * (gleicher Termin bzw. gleiche Beschreibung früher), sonst öffnet sich der Eintragsdialog zum Wählen.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { addDays, format } from 'date-fns';
import { AlertTriangle, CalendarDays, Check, ClipboardCheck, Mail, Pencil, Phone, Plus, Sparkles } from 'lucide-react';
import type { TtEntry, TtSuggestion } from '@tellr/shared';
import { Badge, Button, IconButton, Modal, Spinner, Switch } from '@/components/ui';
import { cn } from '@/lib/utils';
import { formatDuration, useEntries, useEntryActions, useLiveTotal, useMasterLookup } from './api';
import { DayTimeline } from './DayTimeline';
import { EntryEditor, dayLabel } from './components';
import { computeGaps, fillsGap, useDayCloseSettings, useSuggestions } from './day-close-api';

const hhmm = (t: number | string) => format(typeof t === 'string' ? new Date(t) : t, 'HH:mm');

const SOURCE_ICONS: Record<string, typeof CalendarDays> = { calendar: CalendarDays, threecx: Phone, mail: Mail };

/** Knopf im Kopf eines Tages */
export function DayCloseButton({ day, entries }: { day: string; entries: TtEntry[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium normal-case tracking-normal text-muted hover:bg-hover hover:text-fg"
        title="Lücken prüfen und Termine, Anrufe oder Mails als Zeiten übernehmen"
      >
        <ClipboardCheck className="h-3.5 w-3.5" />
        <span className="hidden sm:inline">Tag abschließen</span>
      </button>
      {open && <DayCloseDialog day={day} entries={entries} onClose={() => setOpen(false)} />}
    </>
  );
}

/** Tagesabschluss für einen beliebigen Tag (lädt dessen Einträge selbst), z. B. „Heute abschließen“ */
export function DayCloseForDay({ day, onClose }: { day: string; onClose: () => void }) {
  const from = new Date(`${day}T00:00:00`);
  const { data, isLoading } = useEntries({ from: from.toISOString(), to: addDays(from, 1).toISOString(), limit: 500 });
  if (isLoading || !data) return null;
  return <DayCloseDialog day={day} entries={data.items} onClose={onClose} />;
}

type EditorState = { begin: Date; duration: number; suggestion?: TtSuggestion };

export function DayCloseDialog({ day, entries, onClose }: { day: string; entries: TtEntry[]; onClose: () => void }) {
  const qc = useQueryClient();
  const { settings, update } = useDayCloseSettings();
  const { projects, customers } = useMasterLookup();
  const { save } = useEntryActions();
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [pending, setPending] = useState<Set<string>>(new Set());

  const range = useMemo(() => {
    const from = new Date(`${day}T00:00:00`);
    return { from: from.toISOString(), to: addDays(from, 1).toISOString() };
  }, [day]);
  const optional = settings.suggestMails ? ['mail'] : [];
  const { data, isLoading, isFetching } = useSuggestions(range.from, range.to, optional, true);
  const total = useLiveTotal(entries);
  const gaps = useMemo(() => computeGaps(day, entries, settings), [day, entries, settings]);
  const gapSum = gaps.reduce((s, g) => s + (g.to - g.from) / 1000, 0);
  const items = data?.items ?? [];
  const open = items.filter((s) => !s.bookedEntryId);
  const refresh = () => qc.invalidateQueries({ queryKey: ['timetrack', 'suggestions'] });

  const projectName = (id: string | null) => {
    const p = id ? projects.get(id) : undefined;
    if (!p) return null;
    const c = customers.get(p.customerId);
    return c ? `${c.name} › ${p.name}` : p.name;
  };

  const accept = async (s: TtSuggestion) => {
    if (!s.projectId || !projects.get(s.projectId)) {
      setEditor({ begin: new Date(s.begin), duration: s.duration, suggestion: s });
      return;
    }
    const key = `${s.source}:${s.id}`;
    setPending((p) => new Set(p).add(key));
    try {
      await save.mutateAsync({
        id: null,
        body: { projectId: s.projectId, activityId: s.activityId, begin: s.begin, end: s.end, description: s.description || null, tags: [], links: s.link ? [s.link] : [] },
      });
      await refresh();
    } catch {
      /* Meldung kommt aus useEntryActions */
    } finally {
      setPending((p) => {
        const n = new Set(p);
        n.delete(key);
        return n;
      });
    }
  };

  const acceptAll = async () => {
    for (const s of open.filter((x) => x.projectId && projects.get(x.projectId))) await accept(s);
  };
  const oneClick = open.filter((x) => x.projectId && projects.get(x.projectId)).length;

  return (
    <>
      <Modal
        open={!editor}
        onClose={onClose}
        size="lg"
        title={`Tag abschließen – ${dayLabel(day)}`}
        description={`Erfasst: ${formatDuration(total)} h${gaps.length ? ` · Lücken: ${formatDuration(gapSum)} h` : ''}`}
        footer={
          <>
            {oneClick > 1 && (
              <Button icon={<Sparkles className="h-4 w-4" />} onClick={() => void acceptAll()} disabled={pending.size > 0}>
                Alle mit Projekt übernehmen ({oneClick})
              </Button>
            )}
            <Button variant="primary" onClick={onClose}>
              Fertig
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          {entries.length > 0 && (
            <div className="overflow-hidden rounded-xl border border-border bg-surface-2/50">
              <DayTimeline day={day} list={entries} onFillGap={(begin, duration) => setEditor({ begin, duration })} />
            </div>
          )}

          <section>
            <h3 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted">Lücken</h3>
            {gaps.length === 0 ? (
              <p className="text-sm text-muted">
                {entries.length || settings.coreStart ? 'Keine Lücken im Arbeitstag.' : 'Noch keine Einträge an diesem Tag.'}{' '}
                {!settings.coreStart && !settings.coreEnd && (
                  <>
                    Mit einer{' '}
                    <Link to="/settings/timetrack" className="text-primary hover:underline" onClick={onClose}>
                      Kernzeit
                    </Link>{' '}
                    zählen auch Lücken am Anfang und Ende des Tages.
                  </>
                )}
              </p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {gaps.map((g) => (
                  <li key={g.from} className="flex items-center gap-3 px-3 py-2 text-sm">
                    <span className="h-2 w-2 shrink-0 rounded-full bg-danger/70" />
                    <span className="font-mono tabular-nums">
                      {hhmm(g.from)}–{hhmm(g.to)}
                    </span>
                    <span className="flex-1 text-muted">{formatDuration((g.to - g.from) / 1000)} h nicht erfasst</span>
                    <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setEditor({ begin: new Date(g.from), duration: Math.round((g.to - g.from) / 1000) })}>
                      Nachtragen
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-muted">
                Vorschläge {isFetching && <Spinner className="h-3.5 w-3.5" />}
              </h3>
              {(data?.optional ?? []).some((o) => o.source === 'mail') && (
                <Switch checked={settings.suggestMails} onChange={(v) => void update({ suggestMails: v })} label="Gesendete Mails einbeziehen" />
              )}
            </div>
            {isLoading ? (
              <div className="flex justify-center p-6">
                <Spinner />
              </div>
            ) : items.length === 0 ? (
              <p className="text-sm text-muted">Keine Termine{settings.suggestMails ? ', Mails' : ''} oder längeren Anrufe an diesem Tag.</p>
            ) : (
              <ul className="divide-y divide-border rounded-xl border border-border">
                {items.map((s) => {
                  const Icon = SOURCE_ICONS[s.source] ?? Sparkles;
                  const key = `${s.source}:${s.id}`;
                  const booked = !!s.bookedEntryId;
                  const proj = projectName(s.projectId);
                  return (
                    <li key={key} className={cn('flex items-start gap-3 px-3 py-2.5', booked && 'opacity-60')}>
                      <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted" aria-label={s.sourceLabel} />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="font-mono text-xs tabular-nums text-muted">
                            {hhmm(s.begin)}–{hhmm(s.end)}
                          </span>
                          <span className="min-w-0 truncate text-sm font-medium">{s.title}</span>
                          {!booked && fillsGap(s, gaps) && <Badge tone="danger">Lücke</Badge>}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-muted">
                          <span>{s.sourceLabel}</span>
                          {s.hint && <span className="truncate">· {s.hint}</span>}
                          <span>· {formatDuration(s.duration)} h</span>
                          {proj ? <span className="truncate text-fg/80">· {proj}</span> : <span>· Projekt wählen</span>}
                        </div>
                      </div>
                      {booked ? (
                        <span className="inline-flex shrink-0 items-center gap-1 pt-0.5 text-xs text-success">
                          <Check className="h-3.5 w-3.5" /> übernommen
                        </span>
                      ) : (
                        <span className="flex shrink-0 items-center gap-1">
                          <IconButton label="Vor dem Übernehmen bearbeiten" size="icon-sm" onClick={() => setEditor({ begin: new Date(s.begin), duration: s.duration, suggestion: s })}>
                            <Pencil className="h-3.5 w-3.5" />
                          </IconButton>
                          <Button size="sm" variant={proj ? 'primary' : 'secondary'} loading={pending.has(key)} onClick={() => void accept(s)}>
                            Übernehmen
                          </Button>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            {(data?.errors ?? []).map((e) => (
              <p key={e.source} className="mt-2 flex items-start gap-1.5 text-xs text-danger" title={e.message}>
                <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                {e.label}: {e.message}
              </p>
            ))}
          </section>
        </div>
      </Modal>
      {editor && (
        <EntryEditor
          entry={null}
          defaultRange={{ begin: editor.begin, duration: Math.max(60, editor.duration) }}
          defaults={
            editor.suggestion
              ? { description: editor.suggestion.description, projectId: editor.suggestion.projectId, activityId: editor.suggestion.activityId, links: editor.suggestion.link ? [editor.suggestion.link] : [] }
              : undefined
          }
          title={editor.suggestion ? 'Vorschlag übernehmen' : 'Lücke nachtragen'}
          onSaved={() => void refresh()}
          onClose={() => setEditor(null)}
        />
      )}
    </>
  );
}
