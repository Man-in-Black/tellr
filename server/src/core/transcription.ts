/**
 * Spracherkennung (Transkription) über eine OpenAI-kompatible Schnittstelle: POST <url>/v1/audio/transcriptions
 * (multipart/form-data mit file, model, language, response_format) – z. B. Speaches bzw. faster-whisper-server
 * lokal im Docker-Netz, LocalAI oder die OpenAI-API.
 *
 * Einrichtung: Admin → Dienste & Anmeldung → „Spracherkennung“ oder TRANSCRIBE_URL, TRANSCRIBE_MODEL,
 * TRANSCRIBE_API_KEY, TRANSCRIBE_LANGUAGE, TRANSCRIBE_MAX_MB (siehe config.ts).
 *
 * Aufrufe laufen über safeFetch: Die vom Admin eingetragene Adresse (Host + Port) darf intern liegen – die Freigabe
 * gilt nur für die Aufrufe dieses Moduls (Option trustedTarget), nicht für Abrufe anderer Module bzw. Benutzer;
 * Weiterleitungen werden nicht verfolgt.
 * Höchstens TRANSCRIBE_CONCURRENCY Aufträge laufen gleichzeitig (Standard 1), weitere warten in einer Schlange
 * (je Benutzer höchstens MAX_QUEUE_PER_OWNER). Die Datei wird erst gelesen, wenn ihr Auftrag an der Reihe ist.
 */
import { randomBytes } from 'node:crypto';
import { config } from '../config.js';
import { AppError } from './errors.js';
import { safeFetch, type ConnectTarget } from './safe-fetch.js';

export interface TranscriptionInput {
  data: Buffer;
  filename: string;
  contentType: string;
}

/** Zu transkribierende Datei – der Inhalt wird erst geladen, wenn der Auftrag an der Reihe ist (nicht beim Warten im RAM) */
export interface TranscriptionSource {
  filename: string;
  contentType: string;
  /** Größe in Bytes (Vorabprüfung und Frist) */
  size: number;
  load: () => Promise<Buffer>;
}

export interface TranscriptionResult {
  text: string;
  /** Erkannte bzw. vorgegebene Sprache (falls vom Server gemeldet) */
  language: string | null;
  /** Dauer der Aufnahme in Sekunden (falls vom Server gemeldet) */
  durationSec: number | null;
}

/** Gleichzeitige Aufträge an den Spracherkennungs-Server */
const CONCURRENCY = Math.max(1, Math.min(8, Number(process.env.TRANSCRIBE_CONCURRENCY ?? '1') || 1));
/** Höchstzahl wartender Aufträge (darüber 503) */
const MAX_QUEUE = 50;
/** Höchstzahl wartender Aufträge je Benutzer – ein Benutzer darf die Schlange nicht für alle anderen füllen */
const MAX_QUEUE_PER_OWNER = 2;
/**
 * Frist eines Auftrags nach Dateigröße: Grundzeit plus Zeit je MB, nach oben begrenzt – ein Auftrag belegt den
 * (meist einzigen) Platz nie stundenlang.
 */
const BASE_DEADLINE_MS = 3 * 60_000;
const DEADLINE_PER_MB_MS = 45_000;
const MAX_DEADLINE_MS = 90 * 60_000;
/** Höchstlänge des gelieferten Textes (Zeichen) */
const MAX_TEXT = 2_000_000;

const cfg = () => config.transcription;

/** Eingerichtet und eingeschaltet? */
export function transcriptionAvailable(): boolean {
  const c = cfg();
  return !!c.enabled && /^https?:\/\/[^\s]+$/.test(c.url) && !!c.model;
}

export function transcriptionMaxBytes(): number {
  const mb = Number(cfg().maxMb);
  return Math.round((Number.isFinite(mb) && mb > 0 ? mb : 100) * 1024 * 1024);
}

/** Endpunkt der Schnittstelle: Basisadresse mit oder ohne /v1 */
export function transcriptionEndpoint(base: string, path = '/audio/transcriptions'): string {
  const b = base.trim().replace(/(?<!\/)\/+$/, '');
  return /\/v1$/i.test(b) ? `${b}${path}` : `${b}/v1${path}`;
}

/** Die vom Admin eingetragene Adresse – nur für die eigenen Aufrufe intern erreichbar (nur genau dieser Host und Port) */
function trustedTarget(url: string): ConnectTarget | undefined {
  try {
    const u = new URL(url);
    return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80) };
  } catch {
    return undefined;
  }
}

/* ───────────── Warteschlange ───────────── */

let running = 0;
const queue: { owner: string | undefined; start: () => void }[] = [];

const waitingFor = (owner: string) => queue.filter((q) => q.owner === owner).length;

/** Darf dieser Benutzer gerade einen weiteren Auftrag einreihen? (Vorabprüfung für Routen, die im Hintergrund starten) */
export function assertTranscriptionCapacity(owner: string): void {
  if (running < CONCURRENCY) return;
  if (queue.length >= MAX_QUEUE) throw new AppError(503, 'transcription_busy', 'Die Spracherkennung ist gerade ausgelastet – bitte später erneut versuchen');
  if (waitingFor(owner) >= MAX_QUEUE_PER_OWNER) {
    throw new AppError(429, 'transcription_queue_full', `Sie haben bereits ${MAX_QUEUE_PER_OWNER} Aufträge in der Warteschlange der Spracherkennung – bitte warten, bis sie fertig sind`);
  }
}

async function slot<T>(owner: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (running >= CONCURRENCY) {
    if (queue.length >= MAX_QUEUE) throw new AppError(503, 'transcription_busy', 'Die Spracherkennung ist gerade ausgelastet – bitte später erneut versuchen');
    if (owner) assertTranscriptionCapacity(owner);
    await new Promise<void>((resolve) => queue.push({ owner, start: resolve }));
  }
  running++;
  try {
    return await fn();
  } finally {
    running--;
    queue.shift()?.start();
  }
}

/** Wartende und laufende Aufträge (Diagnose) */
export function transcriptionLoad(): { running: number; waiting: number } {
  return { running, waiting: queue.length };
}

/* ───────────── Aufruf ───────────── */

/** Dateiname für den multipart-Kopf: nur unbedenkliche Zeichen */
const safeName = (name: string) => (name.replace(/[^\w.\- ]+/g, '_').slice(0, 120) || 'audio').replace(/"/g, '_');

function multipart(fields: Record<string, string>, file: TranscriptionInput): { body: Buffer; contentType: string } {
  const boundary = `----tellr${randomBytes(12).toString('hex')}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
  }
  const type = /^[\w.+-]+\/[\w.+-]+$/.test(file.contentType) ? file.contentType : 'application/octet-stream';
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeName(file.filename)}"\r\nContent-Type: ${type}\r\n\r\n`, 'utf8'));
  parts.push(file.data);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` };
}

/** Fehlermeldung des Servers gekürzt (ohne fremde Inhalte seitenweise weiterzureichen) */
function serverMessage(text: string): string {
  let msg = text;
  try {
    const j = JSON.parse(text) as { error?: { message?: string } | string; detail?: unknown; message?: string };
    msg = (typeof j.error === 'string' ? j.error : j.error?.message) ?? (typeof j.detail === 'string' ? j.detail : undefined) ?? j.message ?? text;
  } catch {
    /* kein JSON */
  }
  return String(msg).replace(/\s+/g, ' ').trim().slice(0, 200);
}

const tooLarge = (max: number) => new AppError(413, 'transcription_too_large', `Die Datei ist zu groß für die Spracherkennung (höchstens ${Math.round(max / 1024 / 1024)} MB)`);

/**
 * Audiodatei transkribieren. Wirft AppError (413 zu groß, 429/503 Warteschlange voll bzw. nicht eingerichtet,
 * 502 Serverfehler). owner = Benutzer, für den der Aufruf läuft (Grenzen je Benutzer hier und in safeFetch).
 * Die Datei wird erst gelesen, wenn ein Platz frei ist.
 */
export async function transcribe(source: TranscriptionSource, opts: { owner?: string; language?: string; signal?: AbortSignal } = {}): Promise<TranscriptionResult> {
  if (!transcriptionAvailable()) throw new AppError(503, 'transcription_disabled', 'Die Spracherkennung ist nicht eingerichtet');
  const max = transcriptionMaxBytes();
  if (source.size > max) throw tooLarge(max);
  if (!source.size) throw new AppError(400, 'transcription_empty', 'Die Datei ist leer');
  return slot(opts.owner, async () => {
    const data = await source.load();
    if (data.length > max) throw tooLarge(max);
    if (!data.length) throw new AppError(400, 'transcription_empty', 'Die Datei ist leer');
    const file: TranscriptionInput = { data, filename: source.filename, contentType: source.contentType };
    const c = cfg();
    const lang = (opts.language ?? c.language ?? '').trim().toLowerCase();
    const fields: Record<string, string> = { model: c.model, response_format: 'json', temperature: '0' };
    if (lang && lang !== 'auto' && /^[a-z]{2,3}$/.test(lang)) fields.language = lang;
    const { body, contentType } = multipart(fields, file);
    const headers: Record<string, string> = { 'Content-Type': contentType, Accept: 'application/json' };
    if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
    // Frist nach Größe (siehe BASE_DEADLINE_MS/DEADLINE_PER_MB_MS), höchstens MAX_DEADLINE_MS
    const deadlineMs = Math.min(MAX_DEADLINE_MS, BASE_DEADLINE_MS + Math.ceil(data.length / (1024 * 1024)) * DEADLINE_PER_MB_MS);
    let res: Response;
    try {
      res = await safeFetch(transcriptionEndpoint(c.url), {
        trustedTarget: trustedTarget(c.url),
        method: 'POST',
        headers,
        body,
        // Weiterleitungen nicht folgen (Audio und API-Schlüssel nie an ein anderes Ziel)
        redirect: 'manual',
        maxBytes: 10 * 1024 * 1024,
        deadlineMs,
        // Der Server antwortet erst nach der Erkennung – bis dahin fließen keine Daten
        idleTimeoutMs: deadlineMs,
        owner: opts.owner,
        signal: opts.signal,
      });
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(502, 'transcription_unreachable', `Spracherkennung nicht erreichbar: ${err instanceof Error ? err.message : String(err)}`);
    }
    const text = await res.text();
    if (res.status >= 300 && res.status < 400) throw new AppError(502, 'transcription_error', 'Spracherkennung: unerwartete Weiterleitung');
    if (!res.ok) {
      throw new AppError(502, 'transcription_error', `Spracherkennung: ${serverMessage(text) || `HTTP ${res.status}`}`, { status: res.status });
    }
    let out: { text?: unknown; language?: unknown; duration?: unknown } = {};
    try {
      out = JSON.parse(text) as typeof out;
    } catch {
      // response_format=json ignoriert? Dann ist der Rumpf der Text selbst
      out = { text };
    }
    if (typeof out.text !== 'string') throw new AppError(502, 'transcription_error', 'Spracherkennung: Antwort ohne Text');
    const duration = Number(out.duration);
    return {
      text: out.text.trim().slice(0, MAX_TEXT),
      language: typeof out.language === 'string' && out.language.length <= 40 ? out.language : lang && lang !== 'auto' ? lang : null,
      durationSec: Number.isFinite(duration) && duration > 0 ? duration : null,
    };
  });
}

/**
 * Verbindung prüfen (Admin): GET <url>/v1/models mit dem API-Schlüssel. Wie beim KI-Test: Der gespeicherte Schlüssel
 * geht nur an die gespeicherte Adresse – für eine andere Adresse muss er mitgeschickt werden.
 */
export async function testTranscription(input: { url?: string; apiKey?: string }): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const saved = cfg();
  const url = (input.url?.trim() || saved.url).replace(/(?<!\/)\/+$/, '');
  if (!/^https?:\/\/[^\s]+$/.test(url)) return { ok: false, models: [], error: 'Bitte eine gültige http(s)-URL angeben' };
  const sameUrl = url === saved.url.replace(/(?<!\/)\/+$/, '');
  if (!input.apiKey && saved.apiKey && !sameUrl) {
    return { ok: false, models: [], error: 'Für eine andere Adresse bitte den API-Schlüssel erneut eingeben – der gespeicherte wird nur an die gespeicherte Adresse gesendet' };
  }
  const key = input.apiKey || (sameUrl ? saved.apiKey : '');
  try {
    // Nur für Super-Admins (Admin-Bereich): wie der KI-Test ohne SSRF-Sperre, aber ohne Weiterleitungen
    const res = await fetch(transcriptionEndpoint(url, '/models'), {
      headers: key ? { Authorization: `Bearer ${key}` } : {},
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, models: [], error: serverMessage(text) || `HTTP ${res.status}` };
    let models: string[] = [];
    try {
      const j = JSON.parse(text) as { data?: { id?: unknown; task?: unknown }[] };
      models = (j.data ?? [])
        .filter((m) => typeof m.id === 'string' && (m.task === undefined || m.task === 'automatic-speech-recognition'))
        .map((m) => m.id as string)
        .slice(0, 200);
    } catch {
      /* keine Modellliste – Verbindung steht trotzdem */
    }
    return { ok: true, models };
  } catch (err) {
    return { ok: false, models: [], error: err instanceof Error ? err.message : String(err) };
  }
}
