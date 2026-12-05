/**
 * Spracherkennung (Server-Modul "transcribe"): „Transkribieren“ unter Audio-Anhängen im Tellr-Chat.
 * Einrichtung unter Admin → Dienste & Anmeldung → Spracherkennung.
 */
import type { WebModule } from '@/modules/types';
import { TranscribeAttachment } from './TranscribeAttachment';

const mod: WebModule = {
  id: 'transcribe',
  feature: 'transcription',
  chatAttachmentExtras: [TranscribeAttachment],
};

export default mod;
