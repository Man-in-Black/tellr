/**
 * Unsichtbarer Dienst: meldet eingehende 3CX-Anrufe an der eigenen Nebenstelle (Ereignis
 * "threecx.call") als Hinweis, Systembenachrichtigung und Ton – und verpasste Anrufe mit
 * „Zurückrufen“ über Click-to-Call. Ob überhaupt gemeldet wird, entscheidet der Server
 * (Einstellungen → Telefonie).
 * Mit Kontakt-Zeitstrahl bzw. Zeiterfassung wird der eingehende Anruf als Karte mit Kontext (letzte Mail,
 * nächster Termin, offene Vorgänge) und „Zeit buchen“ gezeigt – als eigenes, verschiebbares Fenster, das
 * während des Gesprächs offen bleibt (CallWindows).
 */
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { ThreeCxIncomingCall } from '@tellr/shared';
import { useServerEvent } from '@/lib/events';
import { useFeature, useSettings } from '@/lib/queries';
import { playBeep, pushActiveHere, showSystemNotification } from '@/features/notifications/push';
import { bumpUnseen, registerUnseenCategory } from '@/features/notifications/unseen';
import { useEntryActions } from '@/features/timetrack/api';
import { callViaThreeCx, tk, useThreeCxLine } from './api';
import { CallWindows, forgetCallCard, getCallState, hideCallCard, setCallState, showCallCard, takeCallTimer } from './CallContextCard';
import { bumpMissedCalls } from './status';

registerUnseenCategory({ id: 'calls', label: 'Verpasste Anrufe (3CX)', feature: 'threecx', order: 25 });

/** Klingeln: alle 1,6 s ein Ton, bis angenommen, vorbei oder höchstens 30 s */
const ringing = new Map<string, number>();

function stopRinging(key: string) {
  const t = ringing.get(key);
  if (t !== undefined) window.clearInterval(t);
  ringing.delete(key);
}

function startRinging(key: string) {
  stopRinging(key);
  playBeep();
  const started = Date.now();
  const t = window.setInterval(() => {
    if (Date.now() - started > 30_000) stopRinging(key);
    else playBeep();
  }, 1600);
  ringing.set(key, t);
}

/** Klingelnde Karte nach so langer Zeit ohne Annahme ausblenden */
const RING_CARD_MS = 45_000;

function who(c: ThreeCxIncomingCall): string {
  return c.name ?? c.number ?? 'Unbekannt';
}

/** Zweite Zeile: Nummer (wenn ein Name da ist), Firma, Warteschlange/Ringgruppe, bei mehreren Anlagen deren Name */
function details(c: ThreeCxIncomingCall, multi: boolean): string {
  return [c.name ? c.number : null, c.company, c.internal ? 'intern' : null, c.via ? `über ${c.via}` : null, multi ? c.instanceName : null].filter(Boolean).join(' · ');
}

export function CallService() {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { settings } = useSettings();
  // Karte mit Kontext bzw. „Zeit buchen“ statt des einfachen Hinweises
  const timeline = useFeature('timeline');
  const timetrack = useFeature('timetrack');
  const rich = timeline || timetrack;
  const { stop } = useEntryActions();
  const multi = useThreeCxLine().lines.length > 1;

  useServerEvent('threecx.call', (e) => {
    const c = e.call;
    const toastId = `threecx-${c.key}`;
    const url = '/phone';
    const prev = getCallState(c.key);
    setCallState(c);
    // Laufende Gespräche und Anrufliste im Bereich „Telefon“ auffrischen
    void qc.invalidateQueries({ queryKey: tk.active(c.instanceId) });

    if (c.state === 'answered' && rich) {
      // Karte bleibt während des Gesprächs offen (Kontext, Timer) – auch wenn sie beim Klingeln schon
      // abgelaufen war; nur eine selbst geschlossene Karte bleibt zu
      stopRinging(c.key);
      showCallCard(c.key);
      return;
    }

    if (c.state === 'answered' || c.state === 'ended') {
      stopRinging(c.key);
      toast.dismiss(toastId);
      forgetCallCard(c.key);
      if (c.state === 'ended') {
        void qc.invalidateQueries({ queryKey: ['threecx', 'log'] });
        // Aus dem Popup gestarteten Timer nach dem Auflegen anbieten zu stoppen
        const timer = takeCallTimer(c.key);
        if (timer) {
          toast('Gespräch beendet – Timer stoppen?', {
            id: `${toastId}-timer`,
            description: timer.label,
            duration: 120_000,
            action: { label: 'Timer stoppen', onClick: () => stop.mutate(timer.entryId) },
          });
        }
      }
      return;
    }

    // Nachmeldung zu einem schon klingelnden Anruf (z. B. Kontakttreffer): nur aktualisieren – die Karte liest
    // den neuen Stand selbst, der Hinweis wird ersetzt; kein zweites Klingeln, keine zweite Systembenachrichtigung
    const update = c.state === 'ringing' && prev === 'ringing';
    if (update && rich) return;

    const missed = c.state === 'missed';
    if (missed) {
      stopRinging(c.key);
      void qc.invalidateQueries({ queryKey: ['threecx', 'log'] });
      bumpUnseen('calls');
      bumpMissedCalls();
      forgetCallCard(c.key);
    }
    const title = missed ? `Verpasster Anruf von ${who(c)}` : `📞 ${who(c)} ruft an`;
    const body = details(c, multi) || (missed ? 'Zum Zurückrufen öffnen' : 'Eingehender Anruf');

    // Systembenachrichtigung, wenn man das Fenster nicht im Blick hat; mit Web Push auf diesem
    // Gerät zeigt sie bei verborgenem Fenster der Service Worker (sonst doppelt)
    if (settings.notifications.desktop && !update) {
      const opts = { body, tag: toastId, requireInteraction: !missed };
      if (document.hidden) {
        void pushActiveHere().then((push) => {
          if (!push) void showSystemNotification(title, opts, url, () => navigate(url));
        });
      } else if (!document.hasFocus()) void showSystemNotification(title, opts, url, () => navigate(url));
    }

    // Zurückrufen über die Anlage, an der es geklingelt hat
    const callBack = c.number ? () => void callViaThreeCx(c.number!, c.instanceId) : null;
    if (!missed && rich) {
      showCallCard(c.key);
      window.setTimeout(() => {
        // Klingelt nach 45 s immer noch (oder keine Folgemeldung) → Karte ausblenden, nicht „schließen“
        if (getCallState(c.key) === 'ringing') hideCallCard(c.key);
      }, RING_CARD_MS);
    } else {
      toast(title, {
        id: toastId,
        description: body,
        duration: missed ? 60_000 : 45_000,
        action: missed && callBack ? { label: 'Zurückrufen', onClick: callBack } : { label: 'Telefon', onClick: () => navigate(url) },
      });
    }
    if (update) return;
    if (!missed && settings.notifications.sound) startRinging(c.key);
    else if (missed && settings.notifications.sound) playBeep();
  });

  return <CallWindows />;
}
