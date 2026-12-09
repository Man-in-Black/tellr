/**
 * Aufzeichnung im Anruf-Fenster: Hinweis „Aufnahme läuft“ für alle (auch Gäste) und Knopf zum Starten/Beenden für
 * alle, die aufzeichnen dürfen (wer den Anruf gestartet hat, Admins der Gruppe). Den Stand liefern die
 * Raum-Metadaten von LiveKit (setzt Tellr) – zur Sicherheit zusätzlich Room.isRecording (setzt LiveKit selbst,
 * solange ein Egress läuft).
 */
import { useEffect, useRef, useState } from 'react';
import { useRoomContext } from '@livekit/components-react';
import { RoomEvent, type Room } from 'livekit-client';
import { toast } from 'sonner';
import { Circle, Mic, Square, Video } from 'lucide-react';
import type { MeetRecordingMode, MeetRoomMetadata, MeetRoomRecording } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { usePortalRoot } from '@/lib/portal-root';

function readRecording(room: Room): MeetRoomRecording | null {
  let meta: MeetRoomMetadata = {};
  try {
    meta = room.metadata ? (JSON.parse(room.metadata) as MeetRoomMetadata) : {};
  } catch {
    /* fremde Metadaten */
  }
  if (meta?.recording?.active) return meta.recording;
  if (room.isRecording) return { active: true, mode: 'video', by: '', startedAt: '' };
  return null;
}

/** Läuft im Anruf eine Aufnahme? (null = nein) */
export function useRoomRecording(): MeetRoomRecording | null {
  const room = useRoomContext();
  const [rec, setRec] = useState<MeetRoomRecording | null>(() => readRecording(room));
  useEffect(() => {
    const update = () => setRec(readRecording(room));
    room.on(RoomEvent.RoomMetadataChanged, update).on(RoomEvent.RecordingStatusChanged, update).on(RoomEvent.Connected, update);
    update();
    return () => {
      room.off(RoomEvent.RoomMetadataChanged, update).off(RoomEvent.RecordingStatusChanged, update).off(RoomEvent.Connected, update);
    };
  }, [room]);
  return rec;
}

/** Zuletzt gemeldeter Stand je Raum – die Anzeige wechselt zwischen großer und kleiner Ansicht (neu eingehängt) */
const announced = new WeakMap<Room, boolean>();

/** Hinweis bei Beginn und Ende einer Aufnahme (einmal je Wechsel und Raum) */
function useRecordingToasts(rec: MeetRoomRecording | null) {
  const room = useRoomContext();
  useEffect(() => {
    const now = !!rec;
    const prev = announced.get(room);
    if (prev === now) return;
    announced.set(room, now);
    if (now) {
      toast.warning(prev === undefined ? 'Dieser Anruf wird aufgezeichnet' : 'Die Aufnahme wurde gestartet', {
        id: 'meet-recording',
        description: `${rec?.by ? `Gestartet von ${rec.by}. ` : ''}${rec?.mode === 'audio' ? 'Aufgenommen wird der Ton.' : 'Aufgenommen werden Bild und Ton.'}`,
        duration: 10_000,
      });
    } else if (prev !== undefined) toast('Die Aufnahme wurde beendet', { id: 'meet-recording' });
  }, [rec, room]);
}

/** Roter Hinweis „Aufnahme läuft“ im Kopf bzw. in der kleinen Ansicht */
export function RecordingIndicator({ small }: { small?: boolean }) {
  const rec = useRoomRecording();
  useRecordingToasts(rec);
  if (!rec) return null;
  const title = `${rec.mode === 'audio' ? 'Tonaufnahme' : 'Aufnahme'} läuft${rec.by ? ` – gestartet von ${rec.by}` : ''}`;
  return (
    <span
      role="status"
      title={title}
      className={cn(
        'flex shrink-0 items-center gap-1.5 rounded-full bg-danger font-semibold text-white',
        small ? 'px-1.5 py-0.5 text-[10px]' : 'px-2.5 py-1 text-xs',
      )}
    >
      <span className="h-2 w-2 animate-pulse rounded-full bg-white" aria-hidden />
      {small ? 'REC' : 'Aufnahme läuft'}
    </span>
  );
}

/** Aufnahme starten (Video oder nur Ton) bzw. beenden */
export function RecordButton({ callId }: { callId: string }) {
  const rec = useRoomRecording();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Im eigenen Fenster des Anrufs auf dessen Klicks und Tasten hören
  const { win } = usePortalRoot();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    win.addEventListener('pointerdown', onDown);
    win.addEventListener('keydown', onKey);
    return () => {
      win.removeEventListener('pointerdown', onDown);
      win.removeEventListener('keydown', onKey);
    };
  }, [open, win]);

  const start = async (mode: MeetRecordingMode) => {
    setOpen(false);
    setBusy(true);
    try {
      await api(`/meet/c/${encodeURIComponent(callId)}/recording`, { method: 'POST', body: { mode } });
    } catch (err) {
      toast.error('Aufnahme nicht gestartet', { description: errorMessage(err) });
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      await api(`/meet/c/${encodeURIComponent(callId)}/recording`, { method: 'DELETE' });
      toast.success('Aufnahme beendet', { description: 'Sie erscheint gleich in der Unterhaltung.' });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const base = 'relative flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-50';
  if (rec) {
    return (
      <button type="button" onClick={() => void stop()} disabled={busy} title="Aufnahme beenden" aria-label="Aufnahme beenden" className={cn(base, 'bg-danger hover:brightness-110')}>
        <Square className="h-4 w-4 fill-current" />
      </button>
    );
  }
  return (
    <div ref={box} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={busy}
        title="Anruf aufzeichnen"
        aria-label="Anruf aufzeichnen"
        className={cn(base, open ? 'bg-primary' : 'bg-white/10 hover:bg-white/20')}
      >
        <Circle className="h-5 w-5 fill-danger text-danger" />
      </button>
      {open && (
        <div className="absolute bottom-full left-1/2 z-30 mb-3 w-72 -translate-x-1/2 overflow-hidden rounded-xl bg-[#181b21] text-sm shadow-2xl ring-1 ring-white/10">
          <p className="border-b border-white/10 px-3 py-2.5 text-xs text-white/60">
            Alle im Anruf – auch Gäste – sehen, dass aufgezeichnet wird. Bitte vorher Bescheid geben. Die Aufnahme erscheint danach in der
            Unterhaltung (nur für deren Mitglieder).
          </p>
          <button type="button" onClick={() => void start('video')} className="flex w-full items-center gap-2 px-3 py-2.5 text-left hover:bg-white/10">
            <Video className="h-4 w-4 shrink-0" />
            <span>
              Bild und Ton aufnehmen
              <span className="block text-xs text-white/50">Video (MP4)</span>
            </span>
          </button>
          <button type="button" onClick={() => void start('audio')} className="flex w-full items-center gap-2 border-t border-white/10 px-3 py-2.5 text-left hover:bg-white/10">
            <Mic className="h-4 w-4 shrink-0" />
            <span>
              Nur Ton aufnehmen
              <span className="block text-xs text-white/50">Audio (OGG) – kleiner, gut zum Transkribieren</span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
