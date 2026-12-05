/**
 * Unsichtbarer Dienst: meldet eingehende 3CX-Anrufe an der eigenen Nebenstelle (Ereignis
 * "threecx.call") als Hinweis, Systembenachrichtigung und Ton – und verpasste Anrufe mit
 * „Zurückrufen“ über Click-to-Call. Ob überhaupt gemeldet wird, entscheidet der Server
 * (Einstellungen → Telefonie).
 * Mit Kontakt-Zeitstrahl bzw. Zeiterfassung wird der eingehende Anruf als Karte mit Kontext (letzte Mail,
 * nächster Termin, offene Vorgänge) und „Zeit buchen“ gezeigt; sie bleibt während des Gesprächs offen.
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
import { callViaThreeCx, tk } from './api';
import { CallContextCard, setCallState, takeCallTimer } from './CallContextCard';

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

/** Anrufe, die gerade als Karte mit Kontext angezeigt werden */
const cards = new Set<string>();

function who(c: ThreeCxIncomingCall): string {
  return c.name ?? c.number ?? 'Unbekannt';
}

/** Zweite Zeile: Nummer (wenn ein Name da ist), Firma, Warteschlange/Ringgruppe */
function details(c: ThreeCxIncomingCall): string {
  return [c.name ? c.number : null, c.company, c.internal ? 'intern' : null, c.via ? `über ${c.via}` : null].filter(Boolean).join(' · ');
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

  useServerEvent('threecx.call', (e) => {
    const c = e.call;
    const toastId = `threecx-${c.key}`;
    const url = '/phone';
    setCallState(c);
    // Laufende Gespräche und Anrufliste im Bereich „Telefon“ auffrischen
    void qc.invalidateQueries({ queryKey: tk.active });

    if (c.state === 'answered' && rich && cards.has(c.key)) {
      // Karte bleibt während des Gesprächs offen (Kontext, Timer)
      stopRinging(c.key);
      toast.custom((id) => <CallContextCard callKey={c.key} toastId={id} />, { id: toastId, duration: Infinity, onDismiss: () => cards.delete(c.key) });
      return;
    }

    if (c.state === 'answered' || c.state === 'ended') {
      stopRinging(c.key);
      toast.dismiss(toastId);
      cards.delete(c.key);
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

    const missed = c.state === 'missed';
    if (missed) {
      stopRinging(c.key);
      void qc.invalidateQueries({ queryKey: ['threecx', 'log'] });
      bumpUnseen('calls');
      cards.delete(c.key);
    }
    const title = missed ? `Verpasster Anruf von ${who(c)}` : `📞 ${who(c)} ruft an`;
    const body = details(c) || (missed ? 'Zum Zurückrufen öffnen' : 'Eingehender Anruf');

    // Systembenachrichtigung, wenn man das Fenster nicht im Blick hat; mit Web Push auf diesem
    // Gerät zeigt sie bei verborgenem Fenster der Service Worker (sonst doppelt)
    if (settings.notifications.desktop) {
      const opts = { body, tag: toastId, requireInteraction: !missed };
      if (document.hidden) {
        void pushActiveHere().then((push) => {
          if (!push) void showSystemNotification(title, opts, url, () => navigate(url));
        });
      } else if (!document.hasFocus()) void showSystemNotification(title, opts, url, () => navigate(url));
    }

    const callBack = c.number ? () => void callViaThreeCx(c.number!) : null;
    if (!missed && rich) {
      cards.add(c.key);
      toast.custom((id) => <CallContextCard callKey={c.key} toastId={id} />, { id: toastId, duration: 45_000, onDismiss: () => cards.delete(c.key) });
    } else {
      toast(title, {
        id: toastId,
        description: body,
        duration: missed ? 60_000 : 45_000,
        action: missed && callBack ? { label: 'Zurückrufen', onClick: callBack } : { label: 'Telefon', onClick: () => navigate(url) },
      });
    }
    if (!missed && settings.notifications.sound) startRinging(c.key);
    else if (missed && settings.notifications.sound) playBeep();
  });

  return null;
}
