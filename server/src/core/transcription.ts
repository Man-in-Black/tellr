/**
 * Spracherkennung (Transkription) über eine OpenAI-kompatible Schnittstelle: POST <url>/v1/audio/transcriptions
 * (multipart/form-data mit file, model, language, response_format) – z. B. Speaches bzw. faster-whisper-server
 * lokal im Docker-Netz, LocalAI oder die OpenAI-API.
 *
 * Einrichtung: Admin → Dienste & Anmeldung → „Spracherkennung“ oder TRANSCRIBE_URL, TRANSCRIBE_MODEL,
 * TRANSCRIBE_API_KEY, TRANSCRIBE_LANGUAGE, TRANSCRIBE_MAX_MB (siehe config.ts).
 *
 * Anbieter „ollama“ (TRANSCRIBE_PROVIDER=ollama): Ollama bietet denselben Endpunkt für Modelle mit Audio-Eingang, nimmt
 * laut Dokumentation aber nur WAV an. Andere Formate (WebM/Ogg/MP4 aus Sprachnachrichten und Aufnahmen) wandelt Tellr
 * deshalb vorher mit ffmpeg in WAV (16 kHz, mono) um – ffmpeg muss dazu auf dem Server liegen (PATH oder
 * TRANSCRIBE_FFMPEG). Ohne URL wird die Ollama-Adresse des KI-Assistenten verwendet.
 *
 * Aufrufe laufen über safeFetch: Die vom Admin eingetragene Adresse (Host + Port) darf intern liegen – die Freigabe
 * gilt nur für die Aufrufe dieses Moduls (Option trustedTarget), nicht für Abrufe anderer Module bzw. Benutzer;
 * Weiterleitungen werden nicht verfolgt.
 * Höchstens TRANSCRIBE_CONCURRENCY Aufträge laufen gleichzeitig (Standard 1), weitere warten in einer Schlange
 * (je Benutzer höchstens MAX_QUEUE_PER_OWNER). Die Datei wird erst gelesen, wenn ihr Auftrag an der Reihe ist.
 */
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { AppError } from './errors.js';
import { safeFetch, type ConnectTarget } from './safe-fetch.js';
import type { TranscriptionTestResult } from '@tellr/shared';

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

/** Ollama-Adresse des KI-Assistenten (nur wenn dessen Backend Ollama ist) */
function aiOllamaUrl(): string {
  const ai = config.ai;
  return ai.backend === 'ollama' ? ai.baseUrl : '';
}

/** Adresse der Spracherkennung; bei Ollama ohne eigene Angabe die des KI-Assistenten */
function effectiveUrl(): string {
  const c = cfg();
  return c.url || (c.provider === 'ollama' ? aiOllamaUrl() : '');
}

/** Eingerichtet und eingeschaltet? */
export function transcriptionAvailable(): boolean {
  const c = cfg();
  return !!c.enabled && /^https?:\/\/[^\s]+$/.test(effectiveUrl()) && !!c.model;
}

/* ───────────── Umwandlung nach WAV (für Ollama) ───────────── */

let ffmpegCache: string | null | undefined;

/** Pfad zu ffmpeg (TRANSCRIBE_FFMPEG oder Suche im PATH), null = nicht vorhanden */
export function ffmpegPath(): string | null {
  if (ffmpegCache !== undefined) return ffmpegCache;
  const explicit = process.env.TRANSCRIBE_FFMPEG?.trim();
  const candidates = explicit ? [explicit] : (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, 'ffmpeg'));
  ffmpegCache = candidates.find((p) => {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return fs.statSync(p).isFile();
    } catch {
      return false;
    }
  }) ?? null;
  return ffmpegCache;
}

/** RIFF/WAVE-Kopf? */
const isWav = (data: Buffer) => data.length > 12 && data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WAVE';

/** Erlaubte Eingangsformate (Demuxer) für ffmpeg */
const INPUT_FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg,wav,mp3,flac,aac,caf,amr';

/** Höchstgröße der umgewandelten Datei (Ollama: bis 512 MB) */
const MAX_WAV_BYTES = 500 * 1024 * 1024;

/**
 * Audio mit ffmpeg nach WAV (16 kHz, mono, 16 Bit) umwandeln. Über eine temporäre Datei statt stdin, weil MP4 mit
 * dem Index am Ende nicht aus einem Datenstrom lesbar ist. Keine Shell, feste Argumente, Frist und Größengrenze.
 */
async function toWav(bin: string, data: Buffer, deadlineMs: number, signal?: AbortSignal): Promise<Buffer> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'tellr-wav-'));
  const input = path.join(dir, 'input');
  try {
    await fs.promises.writeFile(input, data, { mode: 0o600 });
    return await new Promise<Buffer>((resolve, reject) => {
      const proc = spawn(bin, [
        '-hide_banner', '-loglevel', 'error', '-nostdin',
        // Nur echte Audio-/Video-Container, keine Playlists (HLS, concat …) und nur die eine Datei: sonst könnte eine
        // präparierte „Aufnahme“ andere Dateien des Servers oder interne Adressen einlesen
        '-protocol_whitelist', 'file', '-format_whitelist', INPUT_FORMATS,
        '-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1'], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const chunks: Buffer[] = [];
      let size = 0;
      let err = '';
      const fail = (e: AppError) => {
        proc.kill('SIGKILL');
        reject(e);
      };
      const timer = setTimeout(() => fail(new AppError(504, 'transcription_convert', 'Umwandlung nach WAV dauerte zu lange')), deadlineMs);
      const onAbort = () => fail(new AppError(499, 'aborted', 'Abgebrochen'));
      signal?.addEventListener('abort', onAbort, { once: true });
      proc.stdout.on('data', (c: Buffer) => {
        size += c.length;
        if (size > MAX_WAV_BYTES) return fail(new AppError(413, 'transcription_too_large', 'Die Aufnahme ist für die Spracherkennung zu lang'));
        chunks.push(c);
      });
      proc.stderr.on('data', (c: Buffer) => {
        if (err.length < 2000) err += c.toString('utf8');
      });
      proc.on('error', (e) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(new AppError(502, 'transcription_convert', `ffmpeg nicht startbar: ${e.message}`));
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (code === 0 && size > 44) resolve(Buffer.concat(chunks));
        else reject(new AppError(422, 'transcription_convert', `Audio ließ sich nicht umwandeln${err ? `: ${err.replace(/\s+/g, ' ').trim().slice(0, 200)}` : ''}`));
      });
    });
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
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
    const c = cfg();
    const url = effectiveUrl();
    // Frist nach Größe (siehe BASE_DEADLINE_MS/DEADLINE_PER_MB_MS), höchstens MAX_DEADLINE_MS
    const deadlineMs = Math.min(MAX_DEADLINE_MS, BASE_DEADLINE_MS + Math.ceil(data.length / (1024 * 1024)) * DEADLINE_PER_MB_MS);
    let file: TranscriptionInput = { data, filename: source.filename, contentType: source.contentType };
    // Ollama nimmt nur WAV – andere Formate vorher umwandeln (ohne ffmpeg das Original schicken, s. Fehlermeldung unten)
    const ollama = c.provider === 'ollama';
    const bin = ollama && !isWav(data) ? ffmpegPath() : null;
    if (bin) {
      const wav = await toWav(bin, data, Math.min(deadlineMs, 10 * 60_000), opts.signal);
      file = { data: wav, filename: `${safeName(source.filename).replace(/\.[^.]*$/, '')}.wav`, contentType: 'audio/wav' };
    }
    const lang = (opts.language ?? c.language ?? '').trim().toLowerCase();
    const fields: Record<string, string> = { model: c.model, response_format: 'json', temperature: '0' };
    if (lang && lang !== 'auto' && /^[a-z]{2,3}$/.test(lang)) fields.language = lang;
    const { body, contentType } = multipart(fields, file);
    const headers: Record<string, string> = { 'Content-Type': contentType, Accept: 'application/json' };
    if (c.apiKey) headers.Authorization = `Bearer ${c.apiKey}`;
    let res: Response;
    try {
      res = await safeFetch(transcriptionEndpoint(url), {
        trustedTarget: trustedTarget(url),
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
      const hint =
        ollama && res.status === 404 && /model/i.test(text)
          ? ` – Modell „${c.model}“ fehlt in Ollama (ollama pull ${c.model})`
          : ollama && res.status === 404
            ? ' – diese Ollama-Version bietet keine Spracherkennung, bitte Ollama aktualisieren'
            : ollama && !isWav(file.data) && !bin
              ? ' – Ollama nimmt nur WAV an; auf dem Tellr-Server fehlt ffmpeg zum Umwandeln'
              : '';
      throw new AppError(502, 'transcription_error', `Spracherkennung: ${serverMessage(text) || `HTTP ${res.status}`}${hint}`, { status: res.status });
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
export async function testTranscription(input: { url?: string; apiKey?: string; provider?: 'openai' | 'ollama' }): Promise<TranscriptionTestResult> {
  const saved = cfg();
  const provider = input.provider ?? saved.provider;
  const url = (input.url?.trim() || saved.url || (provider === 'ollama' ? aiOllamaUrl() : '')).replace(/(?<!\/)\/+$/, '');
  if (provider === 'ollama' && /^https?:\/\/[^\s]+$/.test(url)) return testOllama(url);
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

/** Modellnamen, die erfahrungsgemäß Audio verstehen (Vorschläge, wenn Ollama keine Fähigkeiten meldet) */
const AUDIO_NAME = /whisper|audio|omni|voxtral|gemma3n|gemma4:e[24]b|parakeet|canary|speech|asr/i;

/**
 * Ollama prüfen (Admin): Modelle über /api/tags, Audio-Fähigkeit über /api/show (capabilities enthält „audio“) bzw.
 * den Namen. Ohne SSRF-Sperre wie der KI-Test (nur Super-Admins), ohne Weiterleitungen.
 */
async function testOllama(url: string): Promise<TranscriptionTestResult> {
  const base = url.replace(/\/v1$/i, '');
  const ffmpeg = !!ffmpegPath();
  try {
    const res = await fetch(`${base}/api/tags`, { redirect: 'manual', signal: AbortSignal.timeout(8_000) });
    const text = await res.text();
    if (!res.ok) return { ok: false, models: [], ffmpeg, error: serverMessage(text) || `HTTP ${res.status}` };
    const j = JSON.parse(text) as { models?: { name?: unknown }[] };
    const models = (j.models ?? []).map((m) => m.name).filter((n): n is string => typeof n === 'string').slice(0, 200);
    const audio = await Promise.all(
      models.slice(0, 60).map(async (name) => {
        try {
          const r = await fetch(`${base}/api/show`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: name }),
            redirect: 'manual',
            signal: AbortSignal.timeout(5_000),
          });
          const info = (await r.json()) as { capabilities?: unknown };
          if (Array.isArray(info.capabilities) && info.capabilities.includes('audio')) return name;
        } catch {
          /* Fähigkeiten unbekannt – Name entscheidet */
        }
        return AUDIO_NAME.test(name) ? name : null;
      }),
    );
    return { ok: true, models, audioModels: audio.filter((n): n is string => !!n), ffmpeg };
  } catch (err) {
    return { ok: false, models: [], ffmpeg, error: err instanceof Error ? err.message : String(err) };
  }
}
