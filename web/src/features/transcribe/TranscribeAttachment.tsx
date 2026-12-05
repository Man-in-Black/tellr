/**
 * „Transkribieren“ unter Audio-Anhängen im Tellr-Chat (Sprachnachrichten, Audiodateien): Das Ergebnis speichert der
 * Server je Datei zwischen – alle Mitglieder der Unterhaltung sehen es danach ohne erneute Erkennung.
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Captions, ChevronDown, ChevronRight, Copy, Loader2, RotateCw } from 'lucide-react';
import type { ChatFileTranscript } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { ChatAttachmentExtensionProps } from '@/modules/types';

/** Audio (Browser nehmen Sprachnachrichten teils als video/webm auf) – wie die Prüfung auf dem Server */
const AUDIO_EXT = /\.(webm|weba|ogg|oga|opus|mp3|mpga|mpeg|m4a|mp4|aac|wav|flac)$/i;
export function isAudioAttachment(contentType: string, filename: string): boolean {
  const t = contentType.split(';', 1)[0]!.trim().toLowerCase();
  if (t.startsWith('audio/')) return true;
  return ['video/webm', 'video/ogg', 'video/mp4', 'application/octet-stream'].includes(t) && AUDIO_EXT.test(filename);
}

const key = (id: string) => ['transcribe', 'chat-file', id] as const;

export function TranscribeAttachment({ attachment: a, mine }: ChatAttachmentExtensionProps) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const path = `/transcribe/chat-files/${encodeURIComponent(a.id)}`;

  const q = useQuery({
    queryKey: key(a.id),
    queryFn: () => api<ChatFileTranscript>(path),
    enabled: started,
    refetchInterval: (query) => (query.state.data?.status === 'running' ? 2500 : false),
  });

  const start = useMutation({
    mutationFn: (force: boolean) => api<ChatFileTranscript>(path, { method: 'POST', body: { force } }),
    onSuccess: (r) => {
      qc.setQueryData(key(a.id), r);
      setStarted(true);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  if (!isAudioAttachment(a.contentType, a.filename)) return null;

  const t = q.data;
  const toggle = () => {
    const next = !open;
    setOpen(next);
    if (next && !t && !start.isPending) start.mutate(false);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(t?.text ?? '');
      toast.success('Text kopiert');
    } catch {
      toast.error('Kopieren nicht möglich');
    }
  };

  return (
    <div className="my-1 max-w-[320px] text-[12px]">
      <button
        type="button"
        onClick={toggle}
        className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium not-italic', mine ? 'hover:bg-black/10' : 'text-muted hover:bg-hover hover:text-fg')}
        title={`„${a.filename}“ in Text umwandeln`}
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        <Captions className="h-3.5 w-3.5" />
        {t?.status === 'done' ? 'Transkript' : 'Transkribieren'}
      </button>
      {open && (
        <div className={cn('mt-1 rounded-lg px-2.5 py-2', mine ? 'bg-black/10' : 'bg-surface-2')}>
          {(start.isPending || t?.status === 'running') && (
            <span className="flex items-center gap-1.5 opacity-80">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Wird transkribiert …
            </span>
          )}
          {t?.status === 'failed' && (
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-danger">{t.error ?? 'Transkription fehlgeschlagen'}</span>
              <button type="button" onClick={() => start.mutate(true)} className="inline-flex items-center gap-1 underline">
                <RotateCw className="h-3 w-3" /> erneut
              </button>
            </span>
          )}
          {t?.status === 'done' && (
            <>
              <p className="whitespace-pre-wrap text-[13px] leading-relaxed">{t.text?.trim() || 'Kein Text erkannt.'}</p>
              <span className="mt-1 flex items-center gap-1 opacity-70">
                <span className="flex-1 text-[11px]">Automatisch erkannt – kann Fehler enthalten</span>
                <button type="button" onClick={() => void copy()} className="rounded p-0.5 hover:bg-black/10" title="Text kopieren" aria-label="Text kopieren">
                  <Copy className="h-3 w-3" />
                </button>
                {/* Neu transkribieren ersetzt das Ergebnis für alle – nur bei eigenen Dateien (Server prüft ebenso) */}
                {mine && (
                  <button type="button" onClick={() => start.mutate(true)} className="rounded p-0.5 hover:bg-black/10" title="Neu transkribieren" aria-label="Neu transkribieren">
                    <RotateCw className="h-3 w-3" />
                  </button>
                )}
              </span>
            </>
          )}
        </div>
      )}
    </div>
  );
}
