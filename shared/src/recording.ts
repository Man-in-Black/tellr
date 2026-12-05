/* ───────────── Aufzeichnung von Anrufen (Modul meet, LiveKit Egress) und Spracherkennung ───────────── */

/** video = Bild und Ton (MP4), audio = nur Ton (OGG) */
export type MeetRecordingMode = 'video' | 'audio';

/** recording = läuft, processing = beendet, Datei wird fertiggestellt, ready = abspielbar, failed = gescheitert */
export type MeetRecordingStatus = 'recording' | 'processing' | 'ready' | 'failed';

/** Stand einer Transkription: none = noch keine, running = läuft, done = fertig, failed = gescheitert */
export type TranscriptStatus = 'none' | 'running' | 'done' | 'failed';

/** Transkript einer Aufnahme mit KI-Auswertung */
export interface MeetRecordingTranscript {
  status: TranscriptStatus;
  text?: string | null;
  /** KI-Zusammenfassung (leichtes Markdown); null = keine (KI nicht eingerichtet bzw. gescheitert) */
  summary?: string | null;
  /** Von der KI erkannte Aufgaben */
  tasks?: string[];
  language?: string | null;
  error?: string | null;
  /** Hinweis zur KI-Auswertung (z. B. „KI nicht verfügbar“), unabhängig vom Transkript */
  summaryError?: string | null;
  updatedAt?: string | null;
}

/** Aufnahme eines Anrufs (nur für Mitglieder der Unterhaltung) */
export interface MeetRecording {
  id: string;
  conversationId: string;
  mode: MeetRecordingMode;
  status: MeetRecordingStatus;
  startedBy: string | null;
  startedAt: string;
  endedAt: string | null;
  /** Dauer in Sekunden (soweit bekannt) */
  durationSec: number | null;
  size: number | null;
  contentType: string;
  /** Wird zu diesem Zeitpunkt automatisch gelöscht (null = keine Frist) */
  expiresAt: string | null;
  error: string | null;
  /** Darf die Aufnahme löschen (wer sie gestartet hat, Gruppen-Admins, Super-Admins) */
  canDelete: boolean;
  /** Spracherkennung ist eingerichtet (Knopf „Transkribieren“) */
  canTranscribe: boolean;
  /** Darf ein vorhandenes Transkript neu erstellen lassen (wer aufgenommen hat, Super-Admins) */
  canRetranscribe: boolean;
  transcript: MeetRecordingTranscript;
}

/** Aufnahme-Stand im Anruf: in den Raum-Metadaten von LiveKit (erreicht alle, auch Gäste) */
export interface MeetRoomRecording {
  active: boolean;
  mode: MeetRecordingMode;
  /** Anzeigename, wer die Aufnahme gestartet hat */
  by: string;
  startedAt: string;
}

/** Raum-Metadaten eines Tellr-Anrufs (JSON in Room.metadata) */
export interface MeetRoomMetadata {
  recording?: MeetRoomRecording | null;
}

/** Verweis in der Chat-Systemnachricht „recording“ (Details lädt die Karte über die API) */
export interface ChatRecordingRef {
  id: string;
  status: MeetRecordingStatus;
  mode: MeetRecordingMode;
  /** Gelöscht (Aufbewahrungsfrist abgelaufen bzw. von Hand) */
  deleted?: boolean;
}

/** Zwischengespeichertes Transkript einer Chat-Datei (Sprachnachricht, Audioanhang) */
export interface ChatFileTranscript {
  status: TranscriptStatus;
  text?: string | null;
  language?: string | null;
  error?: string | null;
  updatedAt?: string | null;
}

/** Ergebnis des Verbindungstests der Spracherkennung (Admin) */
export interface TranscriptionTestResult {
  ok: boolean;
  models: string[];
  error?: string;
  /** Ollama: Modelle, die nach ihrem Namen bzw. ihren Fähigkeiten Audio verstehen (Vorschläge) */
  audioModels?: string[];
  /** Ollama: Kann Tellr Aufnahmen nach WAV umwandeln (ffmpeg vorhanden)? */
  ffmpeg?: boolean;
}
