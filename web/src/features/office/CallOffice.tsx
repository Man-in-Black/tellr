/**
 * Office-Dokument im Anruf gemeinsam bearbeiten: Wer ein eigenes Dokument öffnet, gibt es für die Dauer des Anrufs
 * allen Tellr-Teilnehmenden frei (Server prüft die Teilnahme bei jedem Zugriff) und meldet es über den Datenkanal.
 * Die anderen bekommen einen Hinweis und öffnen es mit einem Klick auf der Bühne. Später Beitretende erhalten die
 * Meldung von dem, der das Dokument geteilt hat. Gäste ohne Tellr-Konto bleiben außen vor.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { RoomEvent, type RemoteParticipant, type Room } from 'livekit-client';
import { toast } from 'sonner';
import { FileText, Search, X } from 'lucide-react';
import { MEET_TOPIC_OFFICE, type OfficeDocument } from '@tellr/shared';
import { EmptyState, IconButton, Input, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { formatListDate } from '@/lib/utils';
import { callState, type ActiveCall } from '@/features/meet/store';
import { officeDocs, registerSlot, useOpenDocs } from './store';

type Msg = { t: 'open'; fileId: string; name: string };
const enc = new TextEncoder();
const dec = new TextDecoder();

/** Ebene über dem Anruf-Fenster (z-[45]), unter Dialogen (z-50) */
const CALL_Z = 46;

export interface CallOffice {
  enabled: boolean;
  /** Auswahl „Dokument im Anruf öffnen“ */
  openPicker: () => void;
  /** Dialog (im Anruf-Fenster rendern) */
  picker: ReactNode;
}

export function useCallOffice(room: Room, call: ActiveCall): CallOffice {
  const enabled = useFeature('office') && !call.guest;
  const [pickerOpen, setPickerOpen] = useState(false);
  /** Von mir in diesem Anruf geteilte Dokumente (für später Beitretende) */
  const shared = useRef(new Map<string, string>());

  const publish = (msg: Msg, to?: string[]) => {
    if (room.state !== 'connected' || room.remoteParticipants.size === 0) return;
    void room.localParticipant
      .publishData(enc.encode(JSON.stringify(msg)), { reliable: true, topic: MEET_TOPIC_OFFICE, ...(to ? { destinationIdentities: to } : {}) })
      .catch(() => undefined);
  };

  useEffect(() => {
    if (!enabled) return;
    const onData = (payload: Uint8Array, participant?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      if (topic !== MEET_TOPIC_OFFICE || !participant) return;
      let msg: Msg;
      try {
        msg = JSON.parse(dec.decode(payload)) as Msg;
      } catch {
        return;
      }
      if (msg?.t !== 'open' || typeof msg.fileId !== 'string' || typeof msg.name !== 'string' || msg.fileId.length > 100) return;
      const name = msg.name.slice(0, 200);
      const who = participant.name || 'Jemand';
      const show = () => {
        officeDocs.open(msg.fileId, { name, callId: call.callId });
        callState.patch({ document: msg.fileId, whiteboard: false, minimized: false });
      };
      if (callState.get()?.document === msg.fileId) return;
      toast(`${who} hat „${name}“ zum gemeinsamen Bearbeiten geöffnet`, { id: `office-${msg.fileId}`, duration: 20_000, action: { label: 'Öffnen', onClick: show } });
    };
    const onJoined = (p: RemoteParticipant) => {
      if (!shared.current.size) return;
      window.setTimeout(() => {
        for (const [fileId, name] of shared.current) publish({ t: 'open', fileId, name }, [p.identity]);
      }, 1000);
    };
    room.on(RoomEvent.DataReceived, onData);
    room.on(RoomEvent.ParticipantConnected, onJoined);
    return () => {
      room.off(RoomEvent.DataReceived, onData);
      room.off(RoomEvent.ParticipantConnected, onJoined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, enabled, call.callId]);

  const share = async (doc: OfficeDocument) => {
    try {
      await api(`/office/files/${encodeURIComponent(doc.fileId)}/call`, { body: { callId: call.callId } });
      officeDocs.open(doc.fileId, { name: doc.name });
      shared.current.set(doc.fileId, doc.name);
      publish({ t: 'open', fileId: doc.fileId, name: doc.name });
      callState.patch({ document: doc.fileId, whiteboard: false });
      setPickerOpen(false);
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return {
    enabled,
    openPicker: () => setPickerOpen(true),
    picker: pickerOpen ? <CallDocPicker onPick={(d) => void share(d)} onClose={() => setPickerOpen(false)} /> : null,
  };
}

/** Eigene, zuletzt geöffnete Dokumente zur Auswahl */
function CallDocPicker({ onPick, onClose }: { onPick: (d: OfficeDocument) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const docs = useQuery({ queryKey: ['office', 'recent'], queryFn: () => api<OfficeDocument[]>('/office/files'), staleTime: 0 });
  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (docs.data ?? []).filter((d) => d.isOwner && (!needle || d.name.toLowerCase().includes(needle)));
  }, [docs.data, q]);
  return (
    <Modal
      open
      onClose={onClose}
      title="Dokument im Anruf bearbeiten"
      description="Alle Teilnehmenden mit Tellr-Konto können es mitbearbeiten, solange sie im Anruf sind."
      size="md"
    >
      <div className="relative mb-3">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <Input autoFocus className="pl-8" placeholder="Dokument suchen" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {docs.isLoading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : docs.error ? (
        <EmptyState icon={<FileText />} title="Dokumente nicht verfügbar">
          {errorMessage(docs.error)}
        </EmptyState>
      ) : !list.length ? (
        <EmptyState icon={<FileText />} title={q.trim() ? 'Kein Dokument gefunden' : 'Noch keine Dokumente'}>
          Öffne ein Dokument unter Dateien mit „Bearbeiten“ – danach steht es hier zur Auswahl.
        </EmptyState>
      ) : (
        <div className="max-h-[50vh] divide-y divide-border overflow-auto rounded-lg border border-border">
          {list.map((d) => (
            <button key={d.fileId} type="button" onClick={() => onPick(d)} className="flex w-full items-center gap-3 px-3 py-2 text-left hover:bg-hover">
              <FileText className="h-4 w-4 shrink-0 text-muted" />
              <span className="min-w-0 flex-1 truncate text-sm">{d.name}</span>
              <span className="shrink-0 text-xs text-subtle">{formatListDate(d.updatedAt)}</span>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}

/** Bühne im Anruf: Kopfzeile + Platz, über den die Hintergrund-Ebene den Editor legt */
export function CallOfficeStage({ fileId }: { fileId: string }) {
  const docs = useOpenDocs();
  const doc = docs.find((d) => d.fileId === fileId);
  const slotRef = useRef<HTMLDivElement>(null);

  // Dokument woanders beendet → Bühne wieder auf Video
  useEffect(() => {
    if (!doc) callState.patch({ document: null });
  }, [doc]);

  useLayoutEffect(() => {
    if (!doc || !slotRef.current) return;
    return registerSlot(fileId, { el: slotRef.current, z: CALL_Z });
  }, [fileId, doc]);

  if (!doc) return null;
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-white/5">
      <div className="flex h-9 shrink-0 items-center gap-2 px-3 text-sm text-white">
        <FileText className="h-4 w-4 shrink-0 text-white/70" />
        <span className="min-w-0 flex-1 truncate">{doc.name}</span>
        <IconButton label="Dokument ausblenden (Bearbeitung läuft weiter)" size="icon-sm" className="text-white hover:bg-white/10" onClick={() => callState.patch({ document: null })}>
          <X className="h-4 w-4" />
        </IconButton>
      </div>
      <div ref={slotRef} className="min-h-0 flex-1 bg-white" />
    </div>
  );
}
