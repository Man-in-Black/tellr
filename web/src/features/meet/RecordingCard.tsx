/**
 * Aufnahme-Karte im Verlauf der Unterhaltung (Systemnachricht „recording“): Player, Download, Löschen und – mit
 * eingerichteter Spracherkennung – Transkript mit KI-Zusammenfassung und Aufgabenliste. Die Details lädt die Karte
 * selbst (nur Mitglieder der Unterhaltung); solange die Datei fertiggestellt bzw. transkribiert wird, fragt sie nach.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Copy, Download, FileText, ListChecks, Loader2, Mic, RotateCw, Sparkles, Trash2, Video } from 'lucide-react';
import type { MeetRecording } from '@tellr/shared';
import { api, ApiError, apiUrl, errorMessage } from '@/lib/api';
import { cn, formatSize } from '@/lib/utils';
import { Button, useConfirm } from '@/components/ui';
import { AiMarkdown } from '@/features/ai/AiMarkdown';
import { userName } from '@/features/chat/api';
import type { ChatSystemMessageProps } from '@/modules/types';

const recordingKey = (id: string) => ['meet', 'recording', id] as const;

function duration(sec: number | null): string | null {
  if (!sec || sec < 1) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')} h` : `${m}:${String(s).padStart(2, '0')} min`;
}

export function RecordingCard({ message, event, me, users }: ChatSystemMessageProps) {
  const ref = event.recording;
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const [open, setOpen] = useState(false);
  const [showText, setShowText] = useState(false);

  const id = ref?.id ?? '';
  const q = useQuery({
    queryKey: [...recordingKey(id), ref?.status],
    queryFn: () => api<MeetRecording>(`/meet/recordings/${encodeURIComponent(id)}`),
    enabled: !!ref && !ref.deleted,
    retry: (n, err) => !(err instanceof ApiError && (err.status === 404 || err.status === 403)) && n < 2,
    // Datei wird fertiggestellt bzw. Transkript läuft: nachfragen
    refetchInterval: (query) => {
      const r = query.state.data;
      return r && (r.status === 'processing' || r.status === 'recording' || r.transcript.status === 'running') ? 4000 : false;
    },
  });

  const transcribe = useMutation({
    mutationFn: (force: boolean) => api<MeetRecording>(`/meet/recordings/${encodeURIComponent(id)}/transcribe`, { method: 'POST', body: { force } }),
    onSuccess: (r) => {
      qc.setQueryData([...recordingKey(id), ref?.status], r);
      setOpen(true);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const remove = useMutation({
    mutationFn: () => api(`/meet/recordings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: recordingKey(id) });
      toast.success('Aufnahme gelöscht');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const audio = ref?.mode === 'audio';
  const starter = event.actorId === me ? 'dir' : event.actorId ? userName(event.actorId, users) : 'jemandem';
  const title = audio ? 'Tonaufnahme des Anrufs' : 'Aufnahme des Anrufs';

  if (!ref || ref.deleted || (q.error instanceof ApiError && q.error.status === 404)) {
    return (
      <div className="my-2 flex justify-center px-4">
        <span className="rounded-full bg-surface-2 px-3 py-1 text-center text-xs text-muted ring-1 ring-border">
          {audio ? '🎙' : '🎬'} {title} – nicht mehr verfügbar
        </span>
      </div>
    );
  }

  const r = q.data;
  const fileUrl = apiUrl(`/meet/recordings/${encodeURIComponent(id)}/file`);
  const meta = [
    `von ${starter} um ${format(new Date(message.createdAt), 'HH:mm', { locale: de })}`,
    r ? duration(r.durationSec) : null,
    r?.size ? formatSize(r.size) : null,
  ].filter(Boolean);
  const t = r?.transcript;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Kopiert');
    } catch {
      toast.error('Kopieren nicht möglich');
    }
  };

  return (
    <div className="my-2 flex justify-center px-4">
      {dialog}
      <div className="w-full max-w-xl rounded-xl border border-border bg-surface p-3 text-sm shadow-soft">
        <div className="flex items-center gap-3">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-danger/10 text-danger">
            {audio ? <Mic className="h-4 w-4" /> : <Video className="h-4 w-4" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{title}</span>
            <span className="block truncate text-xs text-muted">{meta.join(' · ')}</span>
          </span>
          {r?.status === 'ready' && (
            <a href={`${fileUrl}?download=1`} className="rounded-lg p-1.5 text-muted hover:bg-hover hover:text-fg" title="Herunterladen" aria-label="Herunterladen">
              <Download className="h-4 w-4" />
            </a>
          )}
          {r?.canDelete && r.status !== 'recording' && (
            <button
              type="button"
              className="rounded-lg p-1.5 text-muted hover:bg-hover hover:text-danger"
              title="Aufnahme löschen"
              aria-label="Aufnahme löschen"
              onClick={async () => {
                if (await confirm('Die Aufnahme samt Transkript für alle löschen? Das lässt sich nicht rückgängig machen.', { danger: true })) remove.mutate();
              }}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </div>

        {q.isLoading && <div className="mt-3 h-10 animate-pulse rounded-lg bg-surface-2" />}
        {q.error && !(q.error instanceof ApiError && q.error.status === 404) && <p className="mt-2 text-xs text-danger">{errorMessage(q.error)}</p>}
        {r && (r.status === 'processing' || r.status === 'recording') && (
          <p className="mt-2 flex items-center gap-2 text-xs text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            {r.status === 'recording' ? 'Aufnahme läuft …' : 'Aufnahme wird fertiggestellt …'}
          </p>
        )}
        {r?.status === 'failed' && <p className="mt-2 text-xs text-danger">{r.error ?? 'Die Aufnahme ist fehlgeschlagen.'}</p>}
        {r?.status === 'ready' && (
          <div className="mt-3">
            {audio ? (
              <audio controls preload="metadata" src={fileUrl} className="w-full" />
            ) : (
              <video controls preload="metadata" src={fileUrl} className="max-h-80 w-full rounded-lg bg-black" />
            )}
            {r.error && <p className="mt-1 text-xs text-warning">{r.error}</p>}
            {r.expiresAt && (
              <p className="mt-1 text-[11px] text-subtle">Wird am {format(new Date(r.expiresAt), 'd. MMMM yyyy', { locale: de })} automatisch gelöscht</p>
            )}
          </div>
        )}

        {/* Transkript und KI-Auswertung */}
        {r?.status === 'ready' && (r.canTranscribe || (t && t.status !== 'none')) && t && (
          <div className="mt-3 border-t border-border pt-2">
            {t.status === 'none' && (
              <Button size="sm" onClick={() => transcribe.mutate(false)} loading={transcribe.isPending}>
                <FileText className="h-4 w-4" /> Transkribieren und zusammenfassen
              </Button>
            )}
            {t.status === 'running' && (
              <p className="flex items-center gap-2 text-xs text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" /> Wird transkribiert und ausgewertet – das kann bei langen Aufnahmen etwas dauern …
              </p>
            )}
            {t.status === 'failed' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-danger">{t.error ?? 'Transkription fehlgeschlagen'}</span>
                {r.canTranscribe && (
                  <Button size="sm" onClick={() => transcribe.mutate(true)} loading={transcribe.isPending}>
                    <RotateCw className="h-3.5 w-3.5" /> Erneut versuchen
                  </Button>
                )}
              </div>
            )}
            {t.status === 'done' && (
              <>
                <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 text-left text-xs font-medium text-muted hover:text-fg">
                  {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  Zusammenfassung, Aufgaben und Transkript
                </button>
                {open && (
                  <div className="mt-2 space-y-3">
                    {t.summary ? (
                      <section>
                        <h4 className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
                          <Sparkles className="h-3.5 w-3.5 text-primary" /> Zusammenfassung
                        </h4>
                        <div className="text-[13px]">
                          <AiMarkdown text={t.summary} />
                        </div>
                      </section>
                    ) : (
                      t.summaryError && <p className="text-xs text-muted">{t.summaryError}</p>
                    )}
                    {!!t.tasks?.length && (
                      <section>
                        <h4 className="mb-1 flex items-center gap-1.5 text-xs font-semibold">
                          <ListChecks className="h-3.5 w-3.5 text-primary" /> Aufgaben
                        </h4>
                        <ul className="list-disc space-y-0.5 pl-5 text-[13px]">
                          {t.tasks.map((task, i) => (
                            <li key={i}>{task}</li>
                          ))}
                        </ul>
                      </section>
                    )}
                    <section>
                      <div className="mb-1 flex items-center gap-2">
                        <button type="button" onClick={() => setShowText((v) => !v)} className="flex items-center gap-1.5 text-xs font-semibold hover:text-primary">
                          {showText ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                          Transkript
                        </button>
                        <span className="flex-1" />
                        <button
                          type="button"
                          onClick={() =>
                            void copy(
                              [t.summary ? `Zusammenfassung\n${t.summary}` : '', t.tasks?.length ? `Aufgaben\n${t.tasks.map((x) => `- ${x}`).join('\n')}` : '', `Transkript\n${t.text ?? ''}`]
                                .filter(Boolean)
                                .join('\n\n'),
                            )
                          }
                          className="rounded p-1 text-muted hover:bg-hover hover:text-fg"
                          title="Alles kopieren"
                          aria-label="Alles kopieren"
                        >
                          <Copy className="h-3.5 w-3.5" />
                        </button>
                        {r.canRetranscribe && (
                          <button
                            type="button"
                            onClick={() => transcribe.mutate(true)}
                            className="rounded p-1 text-muted hover:bg-hover hover:text-fg"
                            title="Neu transkribieren"
                            aria-label="Neu transkribieren"
                          >
                            <RotateCw className={cn('h-3.5 w-3.5', transcribe.isPending && 'animate-spin')} />
                          </button>
                        )}
                      </div>
                      {showText && (
                        <p className="max-h-80 overflow-y-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-2 text-[13px] leading-relaxed">
                          {t.text?.trim() || 'Kein Text erkannt.'}
                        </p>
                      )}
                    </section>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
