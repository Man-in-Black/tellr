/**
 * Aufzeichnung von Tellr-Anrufen über LiveKit Egress (RoomComposite in eine Datei):
 *  - Starten/Beenden dürfen nur Teilnehmende, die den Anruf gestartet haben oder die Gruppe verwalten (calls.ts, mayRecord).
 *  - „Aufnahme läuft“ steht in den Raum-Metadaten von LiveKit – das erreicht alle im Anruf, auch Gäste ohne Konto;
 *    zusätzlich meldet LiveKit selbst Room.isRecording, solange ein Egress läuft.
 *  - Egress schreibt die Datei in ein gemeinsames Volume (LIVEKIT_EGRESS_OUTPUT_DIR im Egress-Container,
 *    MEET_RECORDINGS_DIR bei Tellr). Nach dem Ende erscheint eine Aufnahme-Karte in der Unterhaltung; sobald
 *    Egress die Datei abgeschlossen hat (Webhook egress_ended bzw. Abgleich über ListEgress), ist sie abspielbar.
 *  - Zugriff nur für Mitglieder der Unterhaltung; automatische Löschung nach der Aufbewahrungsfrist (Admin → Anrufe).
 *  - Transkription (core/transcription.ts) mit KI-Zusammenfassung und Aufgabenliste über das KI-Backend.
 *    Bei Videoaufnahmen nimmt Tellr – wenn die Spracherkennung eingerichtet ist – zusätzlich nur den Ton auf
 *    (kleine OGG-Datei für die Erkennung).
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ChatMessage, ChatSystemEvent, MeetRecording, MeetRecordingMode, MeetRecordingStatus, MeetRoomMetadata, TranscriptStatus } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { getDb } from '../../core/db.js';
import { AppError, NotFoundError } from '../../core/errors.js';
import type { ModuleContext } from '../../core/module.js';
import { assertTranscriptionCapacity, transcribe, transcriptionAvailable, transcriptionMaxBytes } from '../../core/transcription.js';
import { users } from '../../core/users.js';
import { resolveTarget } from '../ai/access.js';
import { chatComplete } from '../ai/backends.js';
import { chatStore } from '../chat/store.js';
import { callRecordingHooks, meetCalls } from './calls.js';
import { egressConfig, meetConfig } from './config.js';
import { livekit, type EgressInfo } from './livekit.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const recordingMigrations = [
  {
    id: 'meet-rec-001',
    sql: `
      CREATE TABLE meet_recordings (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        call_id TEXT NOT NULL,
        room TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        egress_id TEXT,
        audio_egress_id TEXT,
        file_name TEXT NOT NULL,
        audio_file_name TEXT,
        size INTEGER,
        duration_sec INTEGER,
        started_by TEXT,
        started_at TEXT NOT NULL DEFAULT (${NOW}),
        ended_at TEXT,
        expires_at TEXT,
        message_id TEXT,
        error TEXT,
        transcript_status TEXT NOT NULL DEFAULT 'none',
        transcript TEXT,
        transcript_language TEXT,
        transcript_error TEXT,
        summary TEXT,
        summary_error TEXT,
        tasks_json TEXT,
        transcript_updated_at TEXT
      );
      CREATE INDEX meet_recordings_conv ON meet_recordings(conversation_id);
      CREATE INDEX meet_recordings_status ON meet_recordings(status);
    `,
  },
];

interface RecRow {
  id: string;
  conversation_id: string;
  call_id: string;
  room: string;
  mode: MeetRecordingMode;
  status: MeetRecordingStatus;
  egress_id: string | null;
  audio_egress_id: string | null;
  file_name: string;
  audio_file_name: string | null;
  size: number | null;
  duration_sec: number | null;
  started_by: string | null;
  started_at: string;
  ended_at: string | null;
  expires_at: string | null;
  message_id: string | null;
  error: string | null;
  transcript_status: TranscriptStatus;
  transcript: string | null;
  transcript_language: string | null;
  transcript_error: string | null;
  summary: string | null;
  summary_error: string | null;
  tasks_json: string | null;
  transcript_updated_at: string | null;
}

/** Laufende Aufnahme je Anruf */
interface ActiveRecording {
  recordingId: string;
  callId: string;
  room: string;
  conversationId: string;
  mode: MeetRecordingMode;
  egressIds: string[];
  startedBy: string;
  startedAt: string;
}

/** Abgleich der Aufnahmen in Bearbeitung */
const CHECK_MS = 10_000;
/** Aufräumen (Aufbewahrungsfrist, verwaiste Dateien) */
const CLEANUP_MS = 30 * 60_000;
/** Egress-Teilnehmende dürfen nach dem Beenden noch so lange im Raum sein (Datei abschließen) */
const RECORDER_GRACE_MS = 3 * 60_000;
/** Spätestens nach so langer Bearbeitung gilt eine Aufnahme als gescheitert */
const PROCESSING_MAX_MS = 6 * 3600_000;
/** Längste Aufnahme (danach beendet Tellr sie selbst) */
const MAX_RECORDING_MS = Number(process.env.MEET_RECORDING_MAX_HOURS ?? '') > 0 ? Number(process.env.MEET_RECORDING_MAX_HOURS) * 3600_000 : 4 * 3600_000;
/** Höchstlänge des Transkripts für die KI-Zusammenfassung (Zeichen) */
const SUMMARY_INPUT_MAX = 48_000;

const active = new Map<string, ActiveRecording>();
const grace = new Map<string, number>();
const transcribing = new Set<string>();
let ctxRef: ModuleContext | null = null;
let checkTimer: NodeJS.Timeout | null = null;
let cleanupTimer: NodeJS.Timeout | null = null;
let checking = false;

const db = () => getDb();
const row = (id: string) => db().prepare('SELECT * FROM meet_recordings WHERE id = ?').get(id) as RecRow | undefined;
const nowIso = () => new Date().toISOString();

/** Dateiname im gemeinsamen Volume: nur von Tellr vergeben (UUID), nie aus Antworten übernommen */
const FILE_RE = /^[0-9a-f-]{36}(\.audio)?\.(mp4|ogg)$/;
const localPath = (name: string) => {
  if (!FILE_RE.test(name)) throw new AppError(500, 'recording_path', 'Ungültiger Dateiname');
  return path.join(egressConfig.recordingsDir(), name);
};
const contentTypeOf = (r: Pick<RecRow, 'mode'>) => (r.mode === 'audio' ? 'audio/ogg' : 'video/mp4');

/* ───────────── Chat-Karte ───────────── */

function cardEvent(r: RecRow, deleted = false): ChatSystemEvent {
  return { action: 'recording', actorId: r.started_by ?? '', recording: { id: r.id, status: r.status, mode: r.mode, ...(deleted ? { deleted: true } : {}) } };
}

function publishToMembers(conversationId: string, type: 'chat.message' | 'chat.message.updated', message: ChatMessage) {
  for (const id of chatStore.memberIds(conversationId)) ctxRef?.bus.publish(id, { type, conversationId, message });
}

/** Karte im Verlauf anlegen bzw. aktualisieren */
function syncCard(id: string, deleted = false) {
  const r = row(id);
  if (!r) return;
  try {
    if (!r.message_id) {
      const msg = chatStore.addSystemMessage(r.conversation_id, cardEvent(r, deleted));
      db().prepare('UPDATE meet_recordings SET message_id = ? WHERE id = ?').run(msg.id, r.id);
      publishToMembers(r.conversation_id, 'chat.message', msg);
    } else {
      const msg = chatStore.updateSystemMessage(r.message_id, cardEvent(r, deleted));
      publishToMembers(r.conversation_id, 'chat.message.updated', msg);
    }
  } catch (err) {
    // Unterhaltung inzwischen gelöscht – die Aufnahme räumt cleanup() weg
    ctxRef?.log.debug({ err, recordingId: id }, 'Aufnahme-Karte ließ sich nicht schreiben');
  }
}

/* ───────────── Raum-Metadaten („Aufnahme läuft“) ───────────── */

async function setRoomRecording(room: string, rec: ActiveRecording | null) {
  const meta: MeetRoomMetadata = {
    recording: rec ? { active: true, mode: rec.mode, by: users.get(rec.startedBy)?.name ?? 'Jemand', startedAt: rec.startedAt } : null,
  };
  try {
    await livekit.updateRoomMetadata(room, JSON.stringify(meta));
  } catch (err) {
    // Die Clients sehen die Aufnahme trotzdem über Room.isRecording (von LiveKit selbst gesetzt)
    ctxRef?.log.warn({ err, room }, 'Raum-Metadaten der Aufnahme ließen sich nicht setzen');
  }
}

/* ───────────── Ansicht ───────────── */

function parseTasks(json: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Darf löschen: wer aufgenommen hat, Admins der Gruppe (keine Gastkonten), Super-Admins */
function mayDelete(r: RecRow, userId: string, isAdmin: boolean): boolean {
  if (isAdmin) return true;
  if (r.started_by === userId) return true;
  const m = chatStore.member(r.conversation_id, userId);
  return !!m && m.role === 'owner' && !users.row(userId)?.is_guest;
}

function toPublic(r: RecRow, userId: string, isAdmin: boolean): MeetRecording {
  return {
    id: r.id,
    conversationId: r.conversation_id,
    mode: r.mode,
    status: r.status,
    startedBy: r.started_by,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationSec: r.duration_sec,
    size: r.size,
    contentType: contentTypeOf(r),
    // Aus Ende + aktueller Aufbewahrung (eine geänderte Einstellung gilt auch für vorhandene Aufnahmen)
    expiresAt: r.ended_at && (r.status === 'ready' || r.status === 'failed') ? expiresAt(r.ended_at) : r.expires_at,
    error: r.error,
    canDelete: mayDelete(r, userId, isAdmin),
    canTranscribe: transcriptionAvailable() && r.status === 'ready',
    canRetranscribe: transcriptionAvailable() && r.status === 'ready' && (isAdmin || r.started_by === userId),
    transcript: {
      status: r.transcript_status,
      text: r.transcript,
      summary: r.summary,
      tasks: parseTasks(r.tasks_json),
      language: r.transcript_language,
      error: r.transcript_error,
      summaryError: r.summary_error,
      updatedAt: r.transcript_updated_at,
    },
  };
}

/** Aufnahme für ein Mitglied der Unterhaltung (sonst 404 – Existenz wird nicht verraten) */
function requireAccess(id: string, userId: string): RecRow {
  const r = typeof id === 'string' && id.length <= 64 ? row(id) : undefined;
  if (!r || !chatStore.member(r.conversation_id, userId)) throw new NotFoundError('Aufnahme');
  return r;
}

/* ───────────── Ende und Abgleich ───────────── */

function expiresAt(endedAt: string): string | null {
  const days = meetConfig.get().recordingRetentionDays;
  return days > 0 ? new Date(new Date(endedAt).getTime() + days * 86_400_000).toISOString() : null;
}

/** Laufende Aufnahme eines Anrufs beenden: Egress stoppen, Karte im Verlauf, Datei wird danach fertiggestellt */
async function finish(callId: string, opts: { clearMetadata: boolean }) {
  const rec = active.get(callId);
  if (!rec) return;
  active.delete(callId);
  grace.set(callId, Date.now() + RECORDER_GRACE_MS);
  const results = await Promise.all(
    rec.egressIds.map((id) =>
      livekit.stopEgress(id).catch((err) => {
        ctxRef?.log.warn({ err, egressId: id }, 'Aufnahme (Egress) ließ sich nicht beenden');
        return null;
      }),
    ),
  );
  const endedAt = nowIso();
  db().prepare(`UPDATE meet_recordings SET status = 'processing', ended_at = ?, expires_at = ? WHERE id = ? AND status = 'recording'`).run(endedAt, expiresAt(endedAt), rec.recordingId);
  if (opts.clearMetadata) await setRoomRecording(rec.room, null);
  syncCard(rec.recordingId);
  // Schon abgeschlossen (z. B. Raum vorher leer)? Sofort übernehmen
  const main = results[0];
  if (main && (main.status === 'complete' || main.status === 'failed' || main.status === 'aborted' || main.status === 'limit_reached')) applyEgress(rec.recordingId, main);
  ctxRef?.log.info({ recordingId: rec.recordingId, callId }, 'Aufnahme beendet');
}

/** Endstand eines Egress übernehmen (nur der Haupt-Egress bestimmt den Status) */
function applyEgress(recordingId: string, info: EgressInfo) {
  const r = row(recordingId);
  if (!r || (r.status !== 'processing' && r.status !== 'recording')) return;
  if (info.status === 'starting' || info.status === 'active' || info.status === 'ending' || info.status === 'unknown') return;
  let size: number | null = null;
  try {
    const st = fs.statSync(localPath(r.file_name));
    size = st.isFile() ? st.size : null;
  } catch {
    /* Datei fehlt */
  }
  const ended = r.ended_at ?? nowIso();
  if (size && size > 0) {
    const duration = info.files[0]?.durationSec ?? Math.round((new Date(ended).getTime() - new Date(r.started_at).getTime()) / 1000);
    db()
      .prepare(`UPDATE meet_recordings SET status = 'ready', size = ?, duration_sec = ?, ended_at = ?, expires_at = COALESCE(expires_at, ?), error = ? WHERE id = ?`)
      .run(
        size,
        duration,
        ended,
        expiresAt(ended),
        info.status === 'limit_reached'
          ? 'Zeitlimit des Egress erreicht – Aufnahme gekürzt'
          : info.status === 'failed' || info.status === 'aborted'
            ? `Aufnahme vorzeitig abgebrochen – möglicherweise unvollständig${info.error ? ` (${info.error})` : ''}`.slice(0, 300)
            : null,
        r.id,
      );
  } else {
    const why =
      info.status === 'complete'
        ? `Datei nicht gefunden – liegt ${egressConfig.outputDir()} (Egress) im selben Volume wie ${egressConfig.recordingsDir()} (Tellr)?`
        : `Aufnahme gescheitert${info.error ? `: ${info.error}` : ''}`;
    db().prepare(`UPDATE meet_recordings SET status = 'failed', ended_at = ?, error = ? WHERE id = ?`).run(ended, why.slice(0, 300), r.id);
    ctxRef?.log.warn({ recordingId: r.id, egress: info.status, error: info.error }, 'Aufnahme nicht verfügbar');
  }
  syncCard(r.id);
}

/** Aufnahmen in Bearbeitung mit Egress abgleichen (und nach einem Neustart verwaiste laufende beenden) */
async function check() {
  if (checking || !meetConfig.ready()) return;
  checking = true;
  try {
    const now = Date.now();
    for (const [callId, until] of grace) if (until < now) grace.delete(callId);
    // Zu lange laufende Aufnahmen selbst beenden
    for (const rec of [...active.values()]) {
      if (now - new Date(rec.startedAt).getTime() > MAX_RECORDING_MS) await finish(rec.callId, { clearMetadata: true });
    }
    const rows = db().prepare(`SELECT * FROM meet_recordings WHERE status IN ('recording', 'processing')`).all() as RecRow[];
    for (const r of rows) {
      // Läuft noch in diesem Prozess
      if (r.status === 'recording' && active.get(r.call_id)?.recordingId === r.id) continue;
      if (!r.egress_id) {
        db().prepare(`UPDATE meet_recordings SET status = 'failed', error = 'Aufnahme nicht gestartet' WHERE id = ?`).run(r.id);
        syncCard(r.id);
        continue;
      }
      let info: EgressInfo | null;
      try {
        info = await livekit.getEgress(r.egress_id);
      } catch (err) {
        ctxRef?.log.debug({ err }, 'Egress-Stand nicht abrufbar');
        continue;
      }
      if (r.status === 'recording') {
        // Aufnahme ohne laufenden Anruf in diesem Prozess (Neustart): beenden und wie gewohnt abschließen
        for (const id of [r.egress_id, r.audio_egress_id]) if (id) await livekit.stopEgress(id).catch(() => null);
        const endedAt = nowIso();
        db().prepare(`UPDATE meet_recordings SET status = 'processing', ended_at = ?, expires_at = ? WHERE id = ?`).run(endedAt, expiresAt(endedAt), r.id);
        syncCard(r.id);
        continue;
      }
      if (info) applyEgress(r.id, info);
      else if (now - new Date(r.ended_at ?? r.started_at).getTime() > 10 * 60_000) {
        // Egress kennt die Aufnahme nicht mehr (z. B. nach Neustart von Egress/Redis): Datei da → übernehmen
        applyEgress(r.id, { egressId: r.egress_id, roomName: r.room, status: 'complete', error: null, files: [] });
      }
      const still = row(r.id);
      if (still?.status === 'processing' && now - new Date(still.ended_at ?? still.started_at).getTime() > PROCESSING_MAX_MS) {
        db().prepare(`UPDATE meet_recordings SET status = 'failed', error = 'Egress hat die Aufnahme nicht abgeschlossen' WHERE id = ?`).run(r.id);
        syncCard(r.id);
      }
    }
  } catch (err) {
    ctxRef?.log.warn({ err }, 'Abgleich der Aufnahmen fehlgeschlagen');
  } finally {
    checking = false;
  }
}

function removeFiles(r: RecRow) {
  for (const name of [r.file_name, r.audio_file_name]) {
    if (!name) continue;
    try {
      fs.rmSync(localPath(name), { force: true });
    } catch (err) {
      ctxRef?.log.warn({ err, recordingId: r.id }, 'Aufnahme-Datei ließ sich nicht löschen');
    }
  }
}

/** Aufnahme samt Dateien löschen; die Karte im Verlauf zeigt danach „gelöscht“ */
function removeRecording(r: RecRow) {
  removeFiles(r);
  db().prepare('DELETE FROM meet_recordings WHERE id = ?').run(r.id);
  if (r.message_id) {
    try {
      const msg = chatStore.updateSystemMessage(r.message_id, cardEvent(r, true));
      publishToMembers(r.conversation_id, 'chat.message.updated', msg);
    } catch {
      /* Unterhaltung gelöscht */
    }
  }
}

/** Abgelaufene Aufnahmen, Aufnahmen gelöschter Unterhaltungen und verwaiste Dateien entfernen */
function cleanup() {
  try {
    // Ablauf aus Ende + AKTUELLER Aufbewahrung (0 = nie) – eine geänderte Einstellung wirkt auch rückwirkend
    // (expires_at in der Tabelle hält nur den Stand beim Beenden fest)
    const days = meetConfig.get().recordingRetentionDays;
    const retentionCutoff = days > 0 ? new Date(Date.now() - days * 86_400_000).toISOString() : null;
    const expired = db()
      .prepare(
        `SELECT * FROM meet_recordings WHERE (? IS NOT NULL AND ended_at IS NOT NULL AND ended_at < ? AND status IN ('ready', 'failed'))
           OR NOT EXISTS (SELECT 1 FROM chat_conversations c WHERE c.id = meet_recordings.conversation_id)`,
      )
      .all(retentionCutoff, retentionCutoff) as RecRow[];
    for (const r of expired) removeRecording(r);
    if (expired.length) ctxRef?.log.info({ count: expired.length }, 'Abgelaufene Aufnahmen gelöscht');
    // Gescheiterte Aufnahmen ohne Frist (Aufbewahrung „nie“ oder ohne Ende) nach 30 Tagen
    const failed = db()
      .prepare(`SELECT * FROM meet_recordings WHERE status = 'failed' AND (? IS NULL OR ended_at IS NULL) AND started_at < ?`)
      .all(retentionCutoff, new Date(Date.now() - 30 * 86_400_000).toISOString()) as RecRow[];
    for (const r of failed) removeRecording(r);

    // Dateien ohne Eintrag (z. B. Start gescheitert, Eintrag gelöscht während Egress noch schrieb) nach einem Tag
    const dir = egressConfig.recordingsDir();
    if (!fs.existsSync(dir)) return;
    const known = new Set(
      (db().prepare('SELECT file_name, audio_file_name FROM meet_recordings').all() as { file_name: string; audio_file_name: string | null }[]).flatMap((x) =>
        [x.file_name, x.audio_file_name].filter((n): n is string => !!n),
      ),
    );
    const cutoff = Date.now() - 86_400_000;
    for (const name of fs.readdirSync(dir)) {
      if (!FILE_RE.test(name) || known.has(name)) continue;
      try {
        const p = path.join(dir, name);
        if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true });
      } catch {
        /* nächster Durchlauf */
      }
    }
  } catch (err) {
    ctxRef?.log.warn({ err }, 'Aufräumen der Aufnahmen fehlgeschlagen');
  }
}

/* ───────────── Transkription und KI-Auswertung ───────────── */

const SUMMARY_SYSTEM = [
  'Du wertest das Transkript einer Besprechung (Telefon- bzw. Videoanruf) aus.',
  'Antworte ausschließlich mit einem JSON-Objekt: {"summary": "...", "tasks": ["...", "..."]}.',
  'summary: knappe Zusammenfassung auf Deutsch in Markdown (Stichpunkte, wichtigste Ergebnisse und Entscheidungen, höchstens etwa 15 Zeilen).',
  'tasks: konkrete Aufgaben bzw. nächste Schritte als kurze Sätze, wenn erkennbar mit verantwortlicher Person und Termin; leere Liste, wenn keine.',
  'Erfinde nichts, was nicht im Transkript steht. Das Transkript stammt aus einer automatischen Spracherkennung und kann Fehler enthalten.',
].join('\n');

/** KI-Auswertung auf dem eigenen KI-Server des Benutzers (Aufnahmen gehören zu keinem Postfach) */
async function summarize(text: string, userId: string): Promise<{ summary: string | null; tasks: string[]; error: string | null }> {
  if (!config.ai.enabled || !ctxRef?.registry.modules.some((m) => m.id === 'ai')) return { summary: null, tasks: [], error: 'KI-Assistent nicht verfügbar – nur Transkript' };
  const input = text.length > SUMMARY_INPUT_MAX ? `${text.slice(0, SUMMARY_INPUT_MAX)}\n[… gekürzt]` : text;
  try {
    const target = await resolveTarget(userId);
    const out = await chatComplete(
      target,
      [
        { role: 'system', content: SUMMARY_SYSTEM },
        { role: 'user', content: `Transkript:\n"""\n${input}\n"""` },
      ],
      { task: 'summary', temperature: 0.2, json: true, numCtx: 16_384, signal: AbortSignal.timeout(15 * 60_000) },
    );
    const json = out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1);
    const parsed = JSON.parse(json) as { summary?: unknown; tasks?: unknown };
    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim().slice(0, 20_000) : null;
    const tasks = Array.isArray(parsed.tasks)
      ? parsed.tasks
          .map((t) => (typeof t === 'string' ? t : t && typeof t === 'object' ? String((t as { title?: unknown; task?: unknown }).title ?? (t as { task?: unknown }).task ?? '') : ''))
          .map((t) => t.trim().slice(0, 500))
          .filter(Boolean)
          .slice(0, 50)
      : [];
    return { summary: summary || null, tasks, error: summary ? null : 'Die KI hat keine Zusammenfassung geliefert' };
  } catch (err) {
    ctxRef?.log.warn({ err }, 'KI-Auswertung der Aufnahme fehlgeschlagen');
    return { summary: null, tasks: [], error: 'KI-Auswertung fehlgeschlagen – nur Transkript' };
  }
}

async function runTranscription(id: string, userId: string) {
  try {
    const r = row(id);
    if (!r) return;
    const name = r.audio_file_name && fs.existsSync(localPath(r.audio_file_name)) ? r.audio_file_name : r.file_name;
    const file = localPath(name);
    const st = fs.statSync(file);
    const max = transcriptionMaxBytes();
    if (st.size > max) {
      throw new AppError(413, 'transcription_too_large', `Die Aufnahme ist zu groß für die Spracherkennung (höchstens ${Math.round(max / 1024 / 1024)} MB)`);
    }
    // Gelesen wird erst, wenn der Auftrag an der Reihe ist (wartende Aufträge belegen keinen Speicher)
    const result = await transcribe(
      { filename: name, contentType: name.endsWith('.ogg') ? 'audio/ogg' : 'video/mp4', size: st.size, load: () => fs.promises.readFile(file) },
      { owner: userId },
    );
    if (!row(id)) return; // währenddessen gelöscht
    db()
      .prepare(`UPDATE meet_recordings SET transcript = ?, transcript_language = ?, transcript_error = NULL, transcript_updated_at = ${NOW} WHERE id = ?`)
      .run(result.text, result.language, id);
    const ai = result.text.trim() ? await summarize(result.text, userId) : { summary: null, tasks: [], error: 'Kein Text erkannt' };
    db()
      .prepare(`UPDATE meet_recordings SET transcript_status = 'done', summary = ?, summary_error = ?, tasks_json = ?, transcript_updated_at = ${NOW} WHERE id = ?`)
      .run(ai.summary, ai.error, JSON.stringify(ai.tasks), id);
  } catch (err) {
    const message = err instanceof AppError ? err.message : 'Spracherkennung fehlgeschlagen';
    if (!(err instanceof AppError)) ctxRef?.log.warn({ err, recordingId: id }, 'Transkription der Aufnahme fehlgeschlagen');
    db().prepare(`UPDATE meet_recordings SET transcript_status = 'failed', transcript_error = ?, transcript_updated_at = ${NOW} WHERE id = ?`).run(message.slice(0, 300), id);
  } finally {
    transcribing.delete(id);
  }
}

/* ───────────── Schnittstelle ───────────── */

export const meetRecordings = {
  init(ctx: ModuleContext) {
    ctxRef = ctx;
    callRecordingHooks.isRecorder = (callId, identity) => {
      // Egress tritt mit einer eigenen Identität (EG_…) bei; Tellr-Benutzer (UUID) und Gäste (guest:) können so nicht heißen
      if (!identity.startsWith('EG_')) return false;
      return active.has(callId) || (grace.get(callId) ?? 0) > Date.now();
    };
    // Höchstens 5 s auf das Beenden warten – der Anruf soll für alle zügig enden (Egress stoppt weiter im Hintergrund)
    callRecordingHooks.callEnding = (callId) =>
      Promise.race([finish(callId, { clearMetadata: false }), new Promise<void>((resolve) => setTimeout(resolve, 5_000).unref())]);
    try {
      db().prepare(`UPDATE meet_recordings SET transcript_status = 'failed', transcript_error = 'Unterbrochen (Neustart) – bitte erneut starten' WHERE transcript_status = 'running'`).run();
    } catch {
      /* Tabelle noch nicht angelegt */
    }
    checkTimer = setInterval(() => void check(), CHECK_MS);
    checkTimer.unref();
    setTimeout(cleanup, 60_000).unref();
    cleanupTimer = setInterval(cleanup, CLEANUP_MS);
    cleanupTimer.unref();
  },

  shutdown() {
    if (checkTimer) clearInterval(checkTimer);
    if (cleanupTimer) clearInterval(cleanupTimer);
    checkTimer = cleanupTimer = null;
    callRecordingHooks.isRecorder = undefined;
    callRecordingHooks.callEnding = undefined;
  },

  /** Laufende Aufnahme eines Anrufs (für die Anzeige beim Beitritt) */
  activeFor(callId: string): ActiveRecording | null {
    return active.get(callId) ?? null;
  },

  async start(callId: string, userId: string, mode: MeetRecordingMode): Promise<{ recordingId: string }> {
    if (!meetConfig.recordingReady()) throw new AppError(503, 'recording_disabled', 'Aufnahmen sind nicht eingerichtet');
    const target = meetCalls.recordingTarget(callId, userId);
    if (active.has(callId)) throw new AppError(409, 'recording_running', 'Der Anruf wird bereits aufgezeichnet');
    const id = randomUUID();
    const ext = mode === 'audio' ? 'ogg' : 'mp4';
    const fileName = `${id}.${ext}`;
    const startedAt = nowIso();
    const rec: ActiveRecording = { recordingId: id, callId, room: target.room, conversationId: target.conversationId, mode, egressIds: [], startedBy: userId, startedAt };
    try {
      fs.mkdirSync(egressConfig.recordingsDir(), { recursive: true });
    } catch {
      /* Verzeichnis gehört dem Egress-Volume – Prüfung erst beim Abschluss */
    }
    db()
      .prepare('INSERT INTO meet_recordings (id, conversation_id, call_id, room, mode, status, file_name, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, target.conversationId, callId, target.room, mode, 'recording', fileName, userId, startedAt);
    // Vor dem Start eintragen: Der Egress-Teilnehmende darf in den Raum (Abgleich wirft ihn sonst hinaus)
    active.set(callId, rec);
    const out = egressConfig.outputDir();
    let main: EgressInfo;
    try {
      main = await livekit.startRoomCompositeEgress(target.room, { audioOnly: mode === 'audio', filepath: `${out}/${fileName}`, layout: egressConfig.layout() });
      if (!main.egressId) throw new AppError(502, 'egress_error', 'LiveKit hat keine Aufnahme-ID geliefert');
    } catch (err) {
      active.delete(callId);
      db().prepare('DELETE FROM meet_recordings WHERE id = ?').run(id);
      ctxRef?.log.warn({ err, callId }, 'Aufnahme ließ sich nicht starten');
      throw err instanceof AppError && err.status !== 500 ? new AppError(502, 'egress_error', `Aufnahme ließ sich nicht starten – ${err.message}`) : err;
    }
    rec.egressIds.push(main.egressId);
    db().prepare('UPDATE meet_recordings SET egress_id = ? WHERE id = ?').run(main.egressId, id);
    // Anruf währenddessen beendet?
    if (!meetCalls.active(callId) || active.get(callId) !== rec) {
      await finish(callId, { clearMetadata: false });
      throw new AppError(410, 'call_ended', 'Der Anruf ist bereits vorbei');
    }
    // Für die Spracherkennung zusätzlich nur den Ton (Videodateien sind dafür meist zu groß)
    if (mode === 'video' && transcriptionAvailable()) {
      const audioName = `${id}.audio.ogg`;
      try {
        const audio = await livekit.startRoomCompositeEgress(target.room, { audioOnly: true, filepath: `${out}/${audioName}` });
        if (audio.egressId && active.get(callId) === rec) {
          rec.egressIds.push(audio.egressId);
          db().prepare('UPDATE meet_recordings SET audio_egress_id = ?, audio_file_name = ? WHERE id = ?').run(audio.egressId, audioName, id);
        } else if (audio.egressId) void livekit.stopEgress(audio.egressId).catch(() => null);
      } catch (err) {
        ctxRef?.log.info({ err }, 'Tonspur für die Spracherkennung ließ sich nicht zusätzlich aufnehmen');
      }
    }
    if (active.get(callId) === rec) await setRoomRecording(target.room, rec);
    return { recordingId: id };
  },

  async stop(callId: string, userId: string): Promise<void> {
    meetCalls.recordingTarget(callId, userId);
    if (!active.has(callId)) throw new AppError(409, 'recording_not_running', 'Der Anruf wird gerade nicht aufgezeichnet');
    await finish(callId, { clearMetadata: true });
  },

  /** LiveKit-Webhook egress_ended/egress_updated (Signatur geprüft): Endstand sofort übernehmen */
  egressEvent(info: EgressInfo) {
    if (!info.egressId) return;
    const r = db().prepare(`SELECT id FROM meet_recordings WHERE egress_id = ? AND status IN ('recording', 'processing')`).get(info.egressId) as { id: string } | undefined;
    if (!r) return;
    const rec = [...active.values()].find((a) => a.recordingId === r.id);
    if (rec && (info.status === 'failed' || info.status === 'aborted' || info.status === 'limit_reached' || info.status === 'complete')) {
      // Egress hat von sich aus aufgehört (Fehler, Zeitlimit): Anzeige im Anruf beenden, Karte anlegen
      void finish(rec.callId, { clearMetadata: true }).then(() => applyEgress(r.id, info));
      return;
    }
    if (!rec) applyEgress(r.id, info);
  },

  get(id: string, userId: string, isAdmin: boolean): MeetRecording {
    return toPublic(requireAccess(id, userId), userId, isAdmin);
  },

  /** Datei zum Abspielen bzw. Herunterladen */
  file(id: string, userId: string): { path: string; size: number; contentType: string; filename: string } {
    const r = requireAccess(id, userId);
    if (r.status !== 'ready') throw new AppError(409, 'recording_not_ready', 'Die Aufnahme ist noch nicht verfügbar');
    const p = localPath(r.file_name);
    let size: number;
    try {
      size = fs.statSync(p).size;
    } catch {
      throw new NotFoundError('Aufnahme-Datei');
    }
    const d = new Date(r.started_at);
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    return { path: p, size, contentType: contentTypeOf(r), filename: `Aufnahme-${stamp}.${r.mode === 'audio' ? 'ogg' : 'mp4'}` };
  },

  delete(id: string, userId: string, isAdmin: boolean) {
    const r = requireAccess(id, userId);
    if (!mayDelete(r, userId, isAdmin)) throw new AppError(403, 'forbidden', 'Nur wer aufgenommen hat oder die Gruppe verwaltet, kann die Aufnahme löschen');
    if (r.status === 'recording') throw new AppError(409, 'recording_running', 'Die Aufnahme läuft noch – bitte erst beenden');
    removeRecording(r);
    return r;
  },

  transcribe(id: string, userId: string, isAdmin: boolean, force: boolean): MeetRecording {
    const r = requireAccess(id, userId);
    if (!transcriptionAvailable()) throw new AppError(503, 'transcription_disabled', 'Die Spracherkennung ist nicht eingerichtet');
    if (r.status !== 'ready') throw new AppError(409, 'recording_not_ready', 'Die Aufnahme ist noch nicht verfügbar');
    if (!transcribing.has(id) && (r.transcript_status !== 'done' || force)) {
      // Ein vorhandenes Transkript (für alle sichtbar) ersetzen nur, wer aufgenommen hat, bzw. Super-Admins
      if (r.transcript_status === 'done' && r.started_by !== userId && !isAdmin) {
        throw new AppError(403, 'forbidden', 'Nur wer aufgenommen hat, kann die Aufnahme neu transkribieren lassen');
      }
      assertTranscriptionCapacity(userId);
      transcribing.add(id);
      db().prepare(`UPDATE meet_recordings SET transcript_status = 'running', transcript_error = NULL, transcript_updated_at = ${NOW} WHERE id = ?`).run(id);
      audit.log('meet.recording_transcribed', { actorId: userId, details: { recordingId: id, conversationId: r.conversation_id } });
      void runTranscription(id, userId);
    }
    return toPublic(row(id)!, userId, isAdmin);
  },
};
