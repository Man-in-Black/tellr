/** Verlauf einer Person bzw. Firma als Dialog – geöffnet per openTimeline() (Leseansicht, Anruf-Popup …). */
import { useEffect } from 'react';
import { History } from 'lucide-react';
import { Modal } from '@/components/ui';
import { closeTimeline, registerTimelineHost, useTimelineDialog } from './api';
import { TimelineView } from './TimelineView';

export function TimelineDialogHost() {
  const state = useTimelineDialog();
  useEffect(() => registerTimelineHost(), []);
  if (!state) return null;
  const { seed, mode } = state;
  const title = seed.name?.trim() || seed.emails?.[0] || seed.phones?.[0] || seed.company || 'Verlauf';
  return (
    <Modal
      open
      size="lg"
      onClose={closeTimeline}
      title={
        <span className="inline-flex items-center gap-2">
          <History className="h-4 w-4 text-muted" /> Verlauf: {title}
        </span>
      }
      className="sm:h-[80vh]"
    >
      {/* key: neuer Verlauf → Filter und Modus zurücksetzen */}
      <TimelineView key={JSON.stringify(seed)} seed={seed} initialMode={mode} onNavigate={closeTimeline} className="h-full" />
    </Modal>
  );
}
