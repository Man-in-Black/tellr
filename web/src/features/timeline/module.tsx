/**
 * Kontakt-Zeitstrahl: Dialog „Verlauf“ (geöffnet aus der Leseansicht, dem Anruf-Popup, der
 * Besprechungsvorbereitung). Der Reiter „Verlauf“ der Kontakte, das Anruf-Popup und die
 * Vorbereitung im Termin binden die Bausteine aus diesem Ordner selbst ein (Feature „timeline“).
 */
import type { WebModule } from '@/modules/types';
import { TimelineDialogHost } from './TimelineDialog';

const mod: WebModule = {
  id: 'timeline',
  feature: 'timeline',
  services: [TimelineDialogHost],
};

export default mod;
