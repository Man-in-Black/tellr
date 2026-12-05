/**
 * Spracherkennung für Chat-Dateien: Knopf „Transkribieren“ an Audio-Anhängen (z. B. Sprachnachrichten) im
 * Tellr-Chat. Das Ergebnis wird je Datei zwischengespeichert und steht allen Mitgliedern der Unterhaltung zur
 * Verfügung – Zugriff wie auf die Datei selbst. Die Erkennung selbst macht core/transcription.ts
 * (OpenAI-kompatible Schnittstelle, Einrichtung unter Admin → Dienste & Anmeldung).
 *
 * Abschalten: Admin-Bereich → Module oder TELLR_DISABLED_MODULES=transcribe
 */
import fs from 'node:fs';
import { z } from 'zod';
import type { ChatFileTranscript, TranscriptionTestResult, TranscriptStatus } from '@tellr/shared';
import { getDb } from '../../core/db.js';
import { AppError, NotFoundError } from '../../core/errors.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { assertTranscriptionCapacity, testTranscription, transcribe, transcriptionAvailable, transcriptionMaxBytes } from '../../core/transcription.js';
import { isAdminReq, requireAdmin } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { isExternalId } from '../chat/bridges/common.js';
import { chatStore } from '../chat/store.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

const migrations = [
  {
    id: 'transcribe-001',
    sql: `
      CREATE TABLE transcripts (
        kind TEXT NOT NULL,
        ref TEXT NOT NULL,
        status TEXT NOT NULL,
        text TEXT,
        language TEXT,
        error TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        updated_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (kind, ref)
      );
    `,
  },
];

const KIND_CHAT = 'chat-file';
/** Audio (Sprachnachrichten nehmen Browser teils als video/webm auf) */
const AUDIO_EXT = /\.(webm|weba|ogg|oga|opus|mp3|mpga|mpeg|m4a|mp4|aac|wav|flac)$/i;

interface Row {
  status: TranscriptStatus;
  text: string | null;
  language: string | null;
  error: string | null;
  updated_at: string;
}

const db = () => getDb();
let ctxRef: ModuleContext | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;

const chatActive = () => !!ctxRef?.registry.modules.some((m) => m.id === 'chat');

function isAudio(contentType: string, filename: string): boolean {
  const t = contentType.split(';', 1)[0]!.trim().toLowerCase();
  if (t.startsWith('audio/')) return true;
  return (t === 'video/webm' || t === 'video/ogg' || t === 'video/mp4' || t === 'application/octet-stream') && AUDIO_EXT.test(filename);
}

/** Chat-Datei für diese Person: nur Mitglieder der Unterhaltung (Existenz wird sonst nicht verraten) */
function chatFile(fileId: string, userId: string): { id: string; filename: string; contentType: string; size: number; uploadedBy: string | null } {
  if (!chatActive()) throw new AppError(503, 'chat_disabled', 'Der Team-Chat ist nicht aktiv');
  if (fileId.length > 100 || isExternalId(fileId)) throw new NotFoundError('Datei');
  const f = db().prepare('SELECT id, conversation_id, user_id, filename, content_type, size FROM chat_files WHERE id = ?').get(fileId) as
    | { id: string; conversation_id: string; user_id: string | null; filename: string; content_type: string; size: number }
    | undefined;
  if (!f || !chatStore.member(f.conversation_id, userId)) throw new NotFoundError('Datei');
  return { id: f.id, filename: f.filename, contentType: f.content_type, size: f.size, uploadedBy: f.user_id };
}

function view(row: Row | undefined): ChatFileTranscript {
  if (!row) return { status: 'none' };
  return { status: row.status, text: row.text, language: row.language, error: row.error, updatedAt: row.updated_at };
}

const getRow = (ref: string) => db().prepare('SELECT status, text, language, error, updated_at FROM transcripts WHERE kind = ? AND ref = ?').get(KIND_CHAT, ref) as Row | undefined;

function setRow(ref: string, patch: { status: TranscriptStatus; text?: string | null; language?: string | null; error?: string | null; createdBy?: string }) {
  db()
    .prepare(
      `INSERT INTO transcripts (kind, ref, status, text, language, error, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ${ISO_NOW})
       ON CONFLICT(kind, ref) DO UPDATE SET status = excluded.status, text = excluded.text, language = excluded.language,
         error = excluded.error, updated_at = excluded.updated_at`,
    )
    .run(KIND_CHAT, ref, patch.status, patch.text ?? null, patch.language ?? null, patch.error ?? null, patch.createdBy ?? null);
}

/** Transkripte gelöschter Chat-Dateien entfernen (Nachricht gelöscht, Unterhaltung gelöscht …) */
function cleanup() {
  try {
    const n = db()
      .prepare(`DELETE FROM transcripts WHERE kind = ? AND NOT EXISTS (SELECT 1 FROM chat_files f WHERE f.id = transcripts.ref)`)
      .run(KIND_CHAT).changes;
    if (n) ctxRef?.log.info({ count: n }, 'Transkripte gelöschter Chat-Dateien entfernt');
  } catch (err) {
    ctxRef?.log.debug({ err }, 'Aufräumen der Transkripte fehlgeschlagen');
  }
}

/** Laufende Aufträge (je Datei höchstens einer) */
const jobs = new Set<string>();

async function run(fileId: string, userId: string) {
  try {
    // Erneut prüfen (Mitgliedschaft und Datei können sich inzwischen geändert haben); gelesen wird die Datei erst,
    // wenn der Auftrag an der Reihe ist – wartende Aufträge belegen keinen Speicher
    const file = chatStore.filePath(fileId, userId);
    const r = await transcribe(
      {
        filename: file.filename,
        contentType: file.contentType,
        size: file.size,
        load: async () => {
          chatStore.filePath(fileId, userId); // Zugriff beim Start erneut prüfen (z. B. inzwischen ausgetreten)
          return fs.promises.readFile(file.path);
        },
      },
      { owner: userId },
    );
    // Datei während der Erkennung gelöscht? Dann nichts speichern
    if (!db().prepare('SELECT 1 FROM chat_files WHERE id = ?').get(fileId)) {
      db().prepare('DELETE FROM transcripts WHERE kind = ? AND ref = ?').run(KIND_CHAT, fileId);
      return;
    }
    setRow(fileId, { status: 'done', text: r.text, language: r.language });
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'Spracherkennung fehlgeschlagen';
    if (!(err instanceof AppError)) ctxRef?.log.warn({ err, fileId }, 'Transkription einer Chat-Datei fehlgeschlagen');
    setRow(fileId, { status: 'failed', error: message.slice(0, 300) });
  } finally {
    jobs.delete(fileId);
  }
}

export default defineModule({
  id: 'transcribe',
  name: 'Spracherkennung',
  description: 'Transkription von Sprachnachrichten und Audio-Anhängen im Team-Chat über eine OpenAI-kompatible Schnittstelle (z. B. Speaches/faster-whisper) oder Ollama mit Audio-Modell',
  migrations,
  /** Feature-Flag nur bei eingerichteter Spracherkennung */
  get features() {
    try {
      return transcriptionAvailable() ? ['transcription'] : [];
    } catch {
      return [];
    }
  },

  init(ctx) {
    ctxRef = ctx;
    // Nach einem Neustart hängen gebliebene Aufträge als gescheitert markieren (erneut startbar)
    try {
      db()
        .prepare(`UPDATE transcripts SET status = 'failed', error = 'Unterbrochen (Neustart) – bitte erneut starten', updated_at = ${ISO_NOW} WHERE status = 'running'`)
        .run();
    } catch {
      /* Tabelle fehlt noch (Migration läuft vor init) */
    }
    setTimeout(cleanup, 120_000).unref();
    cleanupTimer = setInterval(cleanup, 6 * 3600_000);
    cleanupTimer.unref();
  },

  shutdown() {
    if (cleanupTimer) clearInterval(cleanupTimer);
  },

  routes(app, ctx) {
    ctxRef = ctx;

    /** Zwischengespeichertes Transkript einer Chat-Datei */
    app.get<{ Params: { id: string } }>('/chat-files/:id', async (req): Promise<ChatFileTranscript> => {
      const f = chatFile(req.params.id, req.user.id);
      return view(getRow(f.id));
    });

    /** Transkription starten (läuft im Hintergrund; der Client fragt den Stand ab) */
    app.post<{ Params: { id: string } }>(
      '/chat-files/:id',
      { config: { rateLimit: { max: 20, timeWindow: '1 minute', keyGenerator: (req) => `transcribe:${req.user?.id ?? req.ip}` } } },
      async (req): Promise<ChatFileTranscript> => {
        const b = parse(z.object({ force: z.boolean().default(false) }), req.body ?? {});
        if (!transcriptionAvailable()) throw new AppError(503, 'transcription_disabled', 'Die Spracherkennung ist nicht eingerichtet');
        const f = chatFile(req.params.id, req.user.id);
        if (!isAudio(f.contentType, f.filename)) throw new AppError(400, 'not_audio', 'Nur Audiodateien lassen sich transkribieren');
        const max = transcriptionMaxBytes();
        if (f.size > max) throw new AppError(413, 'transcription_too_large', `Die Datei ist zu groß für die Spracherkennung (höchstens ${Math.round(max / 1024 / 1024)} MB)`);
        const existing = getRow(f.id);
        if (jobs.has(f.id) || (existing?.status === 'done' && !b.force)) return view(existing);
        // Neu transkribieren (überschreibt das Ergebnis für alle) nur, wer die Datei hochgeladen hat, bzw. Super-Admins
        if (existing?.status === 'done' && f.uploadedBy !== req.user.id && !isAdminReq(req)) {
          throw new AppError(403, 'forbidden', 'Nur wer die Datei hochgeladen hat, kann sie neu transkribieren lassen');
        }
        assertTranscriptionCapacity(req.user.id);
        jobs.add(f.id);
        setRow(f.id, { status: 'running', createdBy: req.user.id });
        void run(f.id, req.user.id);
        return view(getRow(f.id));
      },
    );

    /** Verbindung zur Spracherkennung prüfen (Admin, auch mit noch nicht gespeicherten Werten) */
    app.post('/admin/test', async (req): Promise<TranscriptionTestResult> => {
      requireAdmin(req);
      const b = parse(z.object({ url: z.string().max(2000).optional(), apiKey: z.string().max(2000).optional(), provider: z.enum(['openai', 'ollama']).optional() }), req.body ?? {});
      return testTranscription(b);
    });
  },
});
