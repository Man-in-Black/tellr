/**
 * Office-Dokument nur ansehen (z. B. Mail-Anhang in der Vorschau): Collabora im Lesemodus in einem iframe. Anders als
 * der Editor (<OfficeHost>) läuft die Ansicht nicht im Hintergrund weiter – sie endet mit dem Dialog.
 */
import { useEffect, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import type { OfficeViewSession } from '@tellr/shared';
import { errorMessage } from '@/lib/api';

export function OfficeViewer({ viewKey, load }: { viewKey: string; load: () => Promise<OfficeViewSession> }) {
  // Je Öffnen ein frisches Token; während der Anzeige nie neu laden (der iframe würde sonst zurückgesetzt)
  const { data, error } = useQuery({
    queryKey: ['office', 'view', viewKey],
    queryFn: load,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  const formRef = useRef<HTMLFormElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const frameName = useMemo(() => `tellr-office-view-${Math.random().toString(36).slice(2)}`, []);
  const loadedToken = useRef<string | null>(null);

  useEffect(() => {
    if (!data || loadedToken.current === data.accessToken) return;
    loadedToken.current = data.accessToken;
    formRef.current?.submit();
  }, [data]);

  // PostMessage-API von Collabora: Bereitschaft bestätigen (sonst wartet der Editor auf den Host)
  useEffect(() => {
    if (!data) return;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== data.editorOrigin || e.source !== frameRef.current?.contentWindow) return;
      let msg: { MessageId?: string; Values?: { Status?: string } } | null = null;
      try {
        msg = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (msg?.MessageId === 'App_LoadingStatus' && msg.Values?.Status === 'Frame_Ready') {
        frameRef.current?.contentWindow?.postMessage(JSON.stringify({ MessageId: 'Host_PostmessageReady', SendTime: Date.now(), Values: {} }), data.editorOrigin);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [data]);

  if (error || !data) {
    return (
      <div className="flex h-full min-h-40 items-center justify-center text-sm text-muted">
        {error ? `Vorschau fehlgeschlagen: ${errorMessage(error)}` : <Loader2 className="h-5 w-5 animate-spin" />}
      </div>
    );
  }
  return (
    <div className="h-full min-h-[70vh] w-full overflow-hidden rounded border border-border bg-white">
      <form ref={formRef} action={data.actionUrl} method="post" target={frameName} className="hidden">
        <input type="hidden" name="access_token" value={data.accessToken} />
        <input type="hidden" name="access_token_ttl" value={String(data.accessTokenTtl)} />
      </form>
      <iframe
        ref={frameRef}
        name={frameName}
        title={`Ansicht: ${data.name}`}
        className="h-full min-h-[70vh] w-full border-0"
        allow="clipboard-read; clipboard-write; fullscreen"
        allowFullScreen
      />
    </div>
  );
}
