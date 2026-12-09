/**
 * Hintergrund-Ebene des Office-Editors: hält jedes offene Dokument in einem eigenen iframe am Leben (auch beim
 * Seitenwechsel) und legt ihn über den gerade angemeldeten Platz (Editor-Seite oder Bühne im Anruf). Dazu die
 * Einträge in der Tab-Leiste unten und der Hinweis bei „Dateien“ in der Navigation.
 *
 * Collabora wird per Formular-POST geladen (access_token im Rumpf, nicht in der Adresse). Wer dasselbe Dokument
 * öffnet, landet in derselben Collabora-Sitzung und bearbeitet gemeinsam.
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { FileText } from 'lucide-react';
import type { OfficeSession } from '@tellr/shared';
import { Button, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { useServerEvent } from '@/lib/events';
import { cn } from '@/lib/utils';
import { setDockItems } from '@/layout/dock-store';
import { useActiveCall } from '@/features/meet/store';
import { fetchOfficeSession, officeKeys } from './api';
import { officeDocs, useOpenDocs, useSlot, useVisibleDocIds, type OpenDoc } from './store';

export const officePath = (fileId: string) => `/office/${encodeURIComponent(fileId)}`;

/** Sitzung (Token + Editor-Adresse) – gemeinsamer Cache für Ebene und Editor-Seite */
export function useOfficeSession(fileId: string, enabled = true) {
  return useQuery({
    queryKey: officeKeys.session(fileId),
    queryFn: () => fetchOfficeSession(fileId),
    enabled: !!fileId && enabled,
    // Ein Token je Öffnen; während der Bearbeitung nie neu laden (der iframe bliebe sonst stehen)
    staleTime: Infinity,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

export function OfficeHost() {
  const docs = useOpenDocs();
  const visible = useVisibleDocIds();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const call = useActiveCall();
  /** Vom Besitzer geschlossene Dokumente, die hier offen waren (Pop-up) */
  const [closedByOwner, setClosedByOwner] = useState<{ name: string; byName: string }[]>([]);

  // Hinweis, wenn jemand ein Dokument persönlich freigibt
  useServerEvent('office.shared', (e) => {
    toast(`${e.byName} hat „${e.name}“ zum Bearbeiten freigegeben`, {
      duration: 15_000,
      action: { label: 'Öffnen', onClick: () => navigate(officePath(e.fileId)) },
    });
  });

  // Besitzer hat die Bearbeitung beendet: hier ebenfalls schließen und Bescheid geben
  useServerEvent('office.closed', (e) => {
    if (!officeDocs.get(e.fileId)) return;
    officeDocs.close(e.fileId);
    setClosedByOwner((list) => [...list, { name: e.name, byName: e.byName }]);
  });

  // Im Anruf geöffnete fremde Dokumente enden mit dem Anruf (der Zugriff gilt nur während der Teilnahme)
  const callId = call?.callId ?? null;
  useEffect(() => {
    for (const d of officeDocs.list()) if (d.callId && d.callId !== callId) officeDocs.close(d.fileId);
  }, [callId, docs]);

  // Geschlossene Dokumente: Sitzung verwerfen (nächstes Öffnen holt ein frisches Token). Hat der Besitzer beendet,
  // schließt das Dokument auch bei allen anderen, die es gerade offen haben.
  const prev = useRef<string[]>([]);
  useEffect(() => {
    const ids = docs.map((d) => d.fileId);
    for (const id of prev.current) {
      if (ids.includes(id)) continue;
      if (qc.getQueryData<OfficeSession>(officeKeys.session(id))?.isOwner) {
        void api(`/office/files/${encodeURIComponent(id)}/close`, { method: 'POST' }).catch(() => undefined);
      }
      qc.removeQueries({ queryKey: officeKeys.session(id) });
    }
    prev.current = ids;
  }, [docs, qc]);

  // Tab-Leiste unten: offene Dokumente
  useEffect(() => {
    setDockItems(
      'office',
      docs.map((d) => ({
        key: `office:${d.fileId}`,
        icon: FileText,
        label: d.name,
        title: `${d.name} – wird bearbeitet`,
        group: 'Dokumente',
        active: visible.has(d.fileId),
        onClick: () => navigate(officePath(d.fileId)),
        onClose: () => officeDocs.close(d.fileId),
      })),
    );
  }, [docs, visible, navigate]);
  useEffect(() => () => setDockItems('office', []), []);

  return (
    <>
      {docs.map((d) => (
        <DocFrame key={d.fileId} doc={d} />
      ))}
      {closedByOwner[0] && (
        <Modal
          open
          onClose={() => setClosedByOwner((list) => list.slice(1))}
          title="Dokument geschlossen"
          size="sm"
          footer={<Button onClick={() => setClosedByOwner((list) => list.slice(1))}>OK</Button>}
        >
          <p className="text-sm">Das Dokument wurde vom ursprünglichen Bearbeiter geschlossen.</p>
          <p className="mt-2 text-sm text-muted">
            {closedByOwner[0].byName} hat die Bearbeitung von „{closedByOwner[0].name}“ beendet.
          </p>
        </Modal>
      )}
    </>
  );
}

/** Lage des Platzes laufend verfolgen (Seitenleisten auf/zu, Größe, Tab-Leiste …) */
function useSlotRect(fileId: string) {
  const slot = useSlot(fileId);
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!slot) {
      setRect(null);
      return;
    }
    let raf = 0;
    const tick = () => {
      const r = slot.el.getBoundingClientRect();
      setRect((p) => (p && p.left === r.left && p.top === r.top && p.width === r.width && p.height === r.height ? p : { left: r.left, top: r.top, width: r.width, height: r.height }));
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [slot]);
  return { slot, rect };
}

function DocFrame({ doc }: { doc: OpenDoc }) {
  const session = useOfficeSession(doc.fileId);
  const data = session.data;
  const { slot, rect } = useSlotRect(doc.fileId);
  const formRef = useRef<HTMLFormElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameName = useMemo(() => `tellr-office-${Math.random().toString(36).slice(2)}`, []);
  const loadedToken = useRef<string | null>(null);
  const lastSize = useRef({ width: 1200, height: 800 });

  useEffect(() => {
    if (data?.name && data.name !== doc.name) officeDocs.open(doc.fileId, { name: data.name });
  }, [data?.name, doc.fileId, doc.name]);

  useEffect(() => {
    if (!data || loadedToken.current === data.accessToken) return;
    loadedToken.current = data.accessToken;
    formRef.current?.submit();
  }, [data]);

  // PostMessage-API von Collabora: Bereitschaft bestätigen, Schließen-Knopf beendet die Bearbeitung
  useEffect(() => {
    if (!data) return;
    const post = (MessageId: string, Values: Record<string, unknown> = {}) =>
      frameRef.current?.contentWindow?.postMessage(JSON.stringify({ MessageId, SendTime: Date.now(), Values }), data.editorOrigin);
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== data.editorOrigin || e.source !== frameRef.current?.contentWindow) return;
      let msg: { MessageId?: string; Values?: { Status?: string } } | null = null;
      try {
        msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (msg?.MessageId === 'App_LoadingStatus' && msg.Values?.Status === 'Frame_Ready') post('Host_PostmessageReady');
      if (msg?.MessageId === 'UI_Close') officeDocs.close(doc.fileId);
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [data, doc.fileId]);

  if (!data) return null;
  if (rect) lastSize.current = { width: rect.width, height: rect.height };
  // Ohne Platz unsichtbar weiterlaufen lassen (gleiche Größe – Collabora soll nicht neu umbrechen)
  const style: CSSProperties = rect
    ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height, zIndex: slot?.z ?? 5 }
    : { left: -20000, top: 0, ...lastSize.current, visibility: 'hidden', pointerEvents: 'none' };

  return createPortal(
    <div className="fixed overflow-hidden bg-white" style={style} aria-hidden={rect ? undefined : true}>
      <form ref={formRef} action={data.actionUrl} method="post" target={frameName} className="hidden">
        <input type="hidden" name="access_token" value={data.accessToken} />
        <input type="hidden" name="access_token_ttl" value={String(data.accessTokenTtl)} />
      </form>
      <iframe
        ref={frameRef}
        name={frameName}
        title={`Editor: ${data.name}`}
        className="h-full w-full border-0"
        allow="clipboard-read; clipboard-write; fullscreen"
        allowFullScreen
      />
    </div>,
    document.body,
  );
}

/** NavItem.Status von „Dateien“: offene Dokumente (Bearbeitung läuft im Hintergrund) */
export function OfficeNavStatus({ variant }: { variant: 'rail' | 'dot' | 'icon' }) {
  const docs = useOpenDocs();
  const location = useLocation();
  if (!docs.length) return null;
  const label = docs.length === 1 ? `„${docs[0]!.name}“ wird bearbeitet` : `${docs.length} Dokumente werden bearbeitet`;
  if (variant === 'rail') {
    return (
      <div className="-mt-0.5 mb-1 space-y-0.5">
        {docs.map((d) => {
          const here = location.pathname === officePath(d.fileId);
          return (
            <Link
              key={d.fileId}
              to={officePath(d.fileId)}
              title={`${d.name} – wird bearbeitet (zurück zum Dokument)`}
              className={cn(
                'flex items-center gap-1.5 rounded-lg py-1 pl-[2.375rem] pr-2.5 text-xs font-medium hover:bg-hover',
                here ? 'text-fg' : 'text-danger',
              )}
            >
              <span className={cn('h-2 w-2 shrink-0 rounded-full', here ? 'bg-success' : 'animate-pulse bg-danger')} />
              <span className="min-w-0 flex-1 truncate">{d.name}</span>
            </Link>
          );
        })}
      </div>
    );
  }
  return (
    <span
      className={cn(
        'pointer-events-none absolute inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold tabular-nums text-white ring-2 ring-surface',
        variant === 'dot' ? 'bottom-0 right-1' : '-left-2 -top-1.5',
      )}
      title={label}
      aria-label={label}
    >
      {docs.length}
    </span>
  );
}
