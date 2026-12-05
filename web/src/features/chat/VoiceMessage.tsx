/**
 * Sprachnachrichten im Tellr-Chat: Aufnahme per MediaRecorder (Opus in WebM/Ogg, Safari MP4/AAC)
 * mit Wellenform-Stützwerten und eigener Player (Abspielen/Pause, Fortschritt, 1×/1,5×/2×).
 * Versand über den normalen Datei-Upload des Chats – der Server prüft Größe und Chat-Kontingent.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Download, Loader2, Mic, Pause, Play, SendHorizontal, Square, Trash2 } from 'lucide-react';
import { CHAT_VOICE_MAX_MS, CHAT_VOICE_WAVEFORM, type ChatAttachment, type ChatVoiceInfo } from '@tellr/shared';
import { Button, IconButton } from '@/components/ui';
import { cn, formatSize } from '@/lib/utils';
import { fileUrl } from './api';

/** Dauer als m:ss */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/** Kann dieser Browser aufnehmen? (MediaRecorder + Mikrofon, nur in sicherem Kontext) */
export const canRecordVoice = () => typeof window !== 'undefined' && 'MediaRecorder' in window && !!navigator.mediaDevices?.getUserMedia;

/* ───────────────────────────── Player ───────────────────────────── */

const SPEEDS = [1, 1.5, 2] as const;
/** Es spielt immer nur eine Sprachnachricht */
let playing: HTMLAudioElement | null = null;

/** Gleichmäßige Ersatz-Wellenform, falls keine Stützwerte gespeichert sind */
const FLAT = Array.from({ length: 40 }, (_, i) => 30 + Math.round(20 * Math.abs(Math.sin(i * 1.7))));

export function VoiceMessage({ attachment: a, mine }: { attachment: ChatAttachment; mine: boolean }) {
  const voice = a.voice!;
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const [state, setState] = useState<'idle' | 'loading' | 'playing' | 'paused'>('idle');
  const [pos, setPos] = useState(0);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const durationMs = voice.durationMs || 1;
  const bars = voice.waveform?.length ? voice.waveform : FLAT;

  useEffect(
    () => () => {
      audio.current?.pause();
      if (playing === audio.current) playing = null;
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  /** Datei einmal als Blob laden: so funktioniert Springen auch ohne Range-Unterstützung des Servers */
  const ensure = useCallback(async (): Promise<HTMLAudioElement | null> => {
    if (audio.current) return audio.current;
    setState('loading');
    try {
      const res = await fetch(fileUrl(a.id, true), { credentials: 'include', headers: { 'X-Requested-With': 'tellr' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      url.current = URL.createObjectURL(await res.blob());
      const el = new Audio(url.current);
      el.preload = 'auto';
      el.ontimeupdate = () => setPos(el.currentTime * 1000);
      el.onplay = () => setState('playing');
      el.onpause = () => setState((s) => (s === 'loading' ? s : 'paused'));
      el.onended = () => {
        setState('idle');
        setPos(0);
        if (playing === el) playing = null;
      };
      audio.current = el;
      return el;
    } catch {
      setState('idle');
      toast.error('Sprachnachricht konnte nicht geladen werden');
      return null;
    }
  }, [a.id]);

  const toggle = async () => {
    if (state === 'playing') {
      audio.current?.pause();
      return;
    }
    const el = await ensure();
    if (!el) return;
    if (playing && playing !== el) playing.pause();
    playing = el;
    el.playbackRate = speed;
    try {
      await el.play();
    } catch {
      setState('paused');
      toast.error('Wiedergabe nicht möglich – das Format wird von diesem Browser evtl. nicht unterstützt');
    }
  };

  const seek = async (fraction: number) => {
    const el = await ensure();
    if (!el) return;
    el.currentTime = Math.max(0, Math.min(1, fraction)) * (durationMs / 1000);
    setPos(el.currentTime * 1000);
    if (state === 'idle') setState('paused');
  };

  const nextSpeed = () => {
    const next = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]!;
    setSpeed(next);
    if (audio.current) audio.current.playbackRate = next;
  };

  const progress = Math.min(1, pos / durationMs);
  const shown = state === 'idle' ? durationMs : pos;

  return (
    <div className={cn('my-1 flex w-[min(300px,70vw)] items-center gap-2 rounded-xl px-1.5 py-1', mine ? 'bg-black/10' : 'bg-surface-2')}>
      <button
        type="button"
        onClick={() => void toggle()}
        className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', mine ? 'bg-primary-fg text-primary' : 'bg-primary text-primary-fg')}
        aria-label={state === 'playing' ? 'Pause' : 'Abspielen'}
        title={state === 'playing' ? 'Pause' : 'Abspielen'}
      >
        {state === 'loading' ? <Loader2 className="h-4 w-4 animate-spin" /> : state === 'playing' ? <Pause className="h-4 w-4 fill-current" /> : <Play className="ml-0.5 h-4 w-4 fill-current" />}
      </button>
      <div className="min-w-0 flex-1">
        <div
          role="slider"
          tabIndex={0}
          aria-label="Fortschritt"
          aria-valuemin={0}
          aria-valuemax={Math.round(durationMs / 1000)}
          aria-valuenow={Math.round(pos / 1000)}
          className="flex h-7 cursor-pointer items-center gap-[2px]"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            void seek((e.clientX - r.left) / r.width);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') void seek(progress + 0.05);
            else if (e.key === 'ArrowLeft') void seek(progress - 0.05);
            else if (e.key === ' ' || e.key === 'Enter') {
              e.preventDefault();
              void toggle();
            }
          }}
        >
          {bars.map((v, i) => (
            <span
              key={i}
              className={cn(
                'min-w-[2px] flex-1 rounded-full transition-colors',
                i / bars.length < progress ? (mine ? 'bg-primary-fg' : 'bg-primary') : mine ? 'bg-primary-fg/40' : 'bg-border-strong',
              )}
              style={{ height: `${Math.max(12, Math.min(100, v))}%` }}
            />
          ))}
        </div>
        <div className="flex items-center justify-between text-[10.5px] tabular-nums opacity-75">
          <span>{formatDuration(shown)}</span>
          <a href={fileUrl(a.id)} download={a.filename} className="inline-flex items-center gap-0.5 hover:underline" title={`Herunterladen (${formatSize(a.size)})`}>
            <Download className="h-3 w-3" />
          </a>
        </div>
      </div>
      <button
        type="button"
        onClick={nextSpeed}
        className={cn('h-6 shrink-0 rounded-full px-1.5 text-[11px] font-semibold tabular-nums', mine ? 'bg-primary-fg/20 hover:bg-primary-fg/30' : 'bg-surface hover:bg-hover ring-1 ring-border')}
        title="Wiedergabegeschwindigkeit"
      >
        {String(speed).replace('.', ',')}×
      </button>
    </div>
  );
}

/* ───────────────────────────── Aufnahme ───────────────────────────── */

/** Bevorzugte Formate: Opus (Chrome/Firefox), sonst MP4/AAC (Safari) */
const MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm', 'audio/ogg'];

function pickMime(): string | undefined {
  return MIME_CANDIDATES.find((t) => {
    try {
      return MediaRecorder.isTypeSupported(t);
    } catch {
      return false;
    }
  });
}

const extensionOf = (mime: string) => (mime.includes('ogg') ? 'ogg' : mime.includes('mp4') ? 'm4a' : 'webm');

/** Pegel auf CHAT_VOICE_WAVEFORM Stützwerte (0–100) verdichten */
function waveformOf(levels: number[]): number[] {
  if (!levels.length) return [];
  const n = Math.min(CHAT_VOICE_WAVEFORM, levels.length);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const from = Math.floor((i * levels.length) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * levels.length) / n));
    out.push(Math.max(...levels.slice(from, to)));
  }
  const max = Math.max(...out, 0.01);
  return out.map((v) => Math.max(4, Math.round((v / max) * 100)));
}

/**
 * Aufnahmeleiste (ersetzt das Eingabefeld): startet sofort, zeigt Dauer und Pegel,
 * endet nach höchstens 5 Minuten. onSend erhält Datei und Kennzeichnung als Sprachnachricht.
 */
export function VoiceRecorder({ onCancel, onSend }: { onCancel(): void; onSend(file: File, voice: ChatVoiceInfo): Promise<void> }) {
  const [elapsed, setElapsed] = useState(0);
  const [phase, setPhase] = useState<'starting' | 'recording' | 'stopped' | 'sending'>('starting');
  const [live, setLive] = useState<number[]>([]);
  const rec = useRef<{
    recorder: MediaRecorder;
    stream: MediaStream;
    ctx: AudioContext | null;
    chunks: Blob[];
    levels: number[];
    started: number;
    stoppedAt: number | null;
    mime: string;
    timer: number;
    /** Erfüllt, sobald der Recorder alle Daten geliefert hat */
    done: Promise<void>;
  } | null>(null);
  const cancelled = useRef(false);

  const cleanup = useCallback(() => {
    const r = rec.current;
    if (!r) return;
    clearInterval(r.timer);
    r.stream.getTracks().forEach((t) => t.stop());
    void r.ctx?.close().catch(() => undefined);
  }, []);

  const stop = useCallback(() => {
    const r = rec.current;
    if (!r || r.recorder.state === 'inactive') return;
    r.stoppedAt = performance.now();
    r.recorder.stop();
    clearInterval(r.timer);
    setPhase('stopped');
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!canRecordVoice()) {
        toast.error('Aufnehmen ist in diesem Browser nicht möglich (Mikrofonzugriff nur über HTTPS)');
        onCancel();
        return;
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      } catch {
        toast.error('Kein Zugriff auf das Mikrofon – bitte im Browser erlauben');
        onCancel();
        return;
      }
      if (!alive) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const mime = pickMime();
      let recorder: MediaRecorder;
      try {
        recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 32_000 });
      } catch {
        stream.getTracks().forEach((t) => t.stop());
        toast.error('Aufnahme konnte nicht gestartet werden');
        onCancel();
        return;
      }
      // Pegel für die Wellenform
      let ctx: AudioContext | null = null;
      let analyser: AnalyserNode | null = null;
      try {
        ctx = new AudioContext();
        analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(stream).connect(analyser);
      } catch {
        ctx = null;
        analyser = null;
      }
      const buf = new Uint8Array(analyser?.fftSize ?? 0);
      const r = {
        recorder,
        stream,
        ctx,
        chunks: [] as Blob[],
        levels: [] as number[],
        started: performance.now(),
        stoppedAt: null as number | null,
        mime: recorder.mimeType || mime || 'audio/webm',
        timer: 0,
        done: new Promise<void>((resolve) => recorder.addEventListener('stop', () => resolve(), { once: true })),
      };
      recorder.ondataavailable = (e) => e.data.size && r.chunks.push(e.data);
      r.timer = window.setInterval(() => {
        const ms = performance.now() - r.started;
        setElapsed(ms);
        if (analyser) {
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          const level = Math.sqrt(sum / buf.length);
          r.levels.push(level);
          setLive((l) => [...l.slice(-39), level]);
        }
        if (ms >= CHAT_VOICE_MAX_MS) {
          stop();
          toast.info('Maximale Länge von 5 Minuten erreicht');
        }
      }, 100);
      rec.current = r;
      recorder.start(250);
      setPhase('recording');
    })();
    return () => {
      alive = false;
      cancelled.current = true;
      const r = rec.current;
      if (r && r.recorder.state !== 'inactive') r.recorder.stop();
      cleanup();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cancel = () => {
    cancelled.current = true;
    const r = rec.current;
    if (r && r.recorder.state !== 'inactive') r.recorder.stop();
    cleanup();
    onCancel();
  };

  const send = async () => {
    const r = rec.current;
    if (!r) return;
    setPhase('sending');
    // Letzte Daten abwarten
    if (r.recorder.state !== 'inactive') {
      r.stoppedAt = performance.now();
      r.recorder.stop();
    }
    await r.done;
    cleanup();
    const durationMs = Math.min(CHAT_VOICE_MAX_MS, Math.round((r.stoppedAt ?? performance.now()) - r.started));
    if (durationMs < 700 || !r.chunks.length) {
      toast.info('Die Aufnahme ist zu kurz');
      onCancel();
      return;
    }
    const type = r.mime.split(';')[0]!;
    const blob = new Blob(r.chunks, { type });
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    const file = new File([blob], `Sprachnachricht-${stamp}.${extensionOf(type)}`, { type });
    try {
      await onSend(file, { durationMs, waveform: waveformOf(r.levels) });
    } catch {
      // Fehler meldet onSend; Aufnahme ist verworfen
    }
  };

  return (
    <div className="flex items-center gap-2 p-1.5">
      <IconButton label="Aufnahme verwerfen" size="icon-sm" className="h-8 w-8 text-danger hover:text-danger" onClick={cancel} disabled={phase === 'sending'}>
        <Trash2 className="h-[18px] w-[18px]" />
      </IconButton>
      <span className="flex items-center gap-1.5 text-sm font-medium tabular-nums">
        <span className={cn('h-2.5 w-2.5 rounded-full', phase === 'recording' ? 'animate-pulse bg-danger' : 'bg-border-strong')} />
        {formatDuration(elapsed)}
        <span className="text-xs font-normal text-subtle">/ {formatDuration(CHAT_VOICE_MAX_MS)}</span>
      </span>
      <div className="flex h-7 min-w-0 flex-1 items-center gap-[2px] overflow-hidden" aria-hidden>
        {live.map((v, i) => (
          <span key={i} className="w-[3px] shrink-0 rounded-full bg-primary/70" style={{ height: `${Math.max(10, Math.min(100, v * 300))}%` }} />
        ))}
        {phase === 'starting' && <span className="text-xs text-muted">Mikrofon wird gestartet …</span>}
      </div>
      {phase === 'recording' && (
        <IconButton label="Aufnahme beenden" size="icon-sm" className="h-8 w-8" onClick={stop}>
          <Square className="h-4 w-4 fill-current" />
        </IconButton>
      )}
      <Button
        variant="primary"
        size="icon"
        className="h-8 w-8 rounded-xl"
        disabled={phase === 'starting' || phase === 'sending'}
        loading={phase === 'sending'}
        onClick={() => void send()}
        title="Sprachnachricht senden"
        aria-label="Sprachnachricht senden"
        icon={phase === 'sending' ? undefined : <SendHorizontal className="h-4 w-4" />}
      />
    </div>
  );
}

/** Knopf „Sprachnachricht aufnehmen“ */
export function MicButton({ onClick }: { onClick(): void }) {
  return (
    <IconButton label="Sprachnachricht aufnehmen" size="icon-sm" className="mb-0.5 h-8 w-8" onClick={onClick}>
      <Mic className="h-[18px] w-[18px]" />
    </IconButton>
  );
}
