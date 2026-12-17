/**
 * Einstellungen der LiveKit-Anbindung: im Admin-Bereich gepflegt (kv "meet"/"admin"),
 * vorbelegt aus der Umgebung (LIVEKIT_URL, LIVEKIT_PUBLIC_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET).
 * Das API-Geheimnis wird verschlüsselt gespeichert und nie ausgeliefert.
 */
import path from 'node:path';
import type { MeetAdminConfig, MeetAdminConfigInput } from '@tellr/shared';
import { config } from '../../config.js';
import { decrypt, encrypt } from '../../core/crypto.js';
import { kv } from '../../core/db.js';
import { delegatedTarget } from '../../core/delegated-target.js';
import { AppError } from '../../core/errors.js';

interface StoredConfig {
  enabled: boolean;
  url: string;
  publicUrl: string;
  apiKey: string;
  secretEnc?: string | null;
  screenShare?: boolean;
  whiteboard?: boolean;
  guests?: boolean;
  remoteControl?: boolean;
  remoteControlGuests?: boolean;
  recordings?: boolean;
  recordingRetentionDays?: number;
}

const env = (name: string) => (process.env[name] ?? '').trim();

function stored(): StoredConfig {
  const s = kv.get<StoredConfig>('meet', 'admin');
  return {
    // Vollständig per Umgebung vorbelegt = aktiv, bis der Admin etwas anderes speichert
    enabled: s?.enabled ?? !!(env('LIVEKIT_URL') && env('LIVEKIT_API_KEY') && env('LIVEKIT_API_SECRET')),
    url: s?.url ?? env('LIVEKIT_URL'),
    publicUrl: s?.publicUrl ?? env('LIVEKIT_PUBLIC_URL'),
    apiKey: s?.apiKey ?? env('LIVEKIT_API_KEY'),
    secretEnc: s?.secretEnc ?? (env('LIVEKIT_API_SECRET') ? encrypt(env('LIVEKIT_API_SECRET')) : null),
    screenShare: s?.screenShare ?? true,
    whiteboard: s?.whiteboard ?? true,
    guests: s?.guests ?? true,
    remoteControl: s?.remoteControl ?? true,
    remoteControlGuests: s?.remoteControlGuests ?? false,
    recordings: s?.recordings ?? true,
    recordingRetentionDays: s?.recordingRetentionDays ?? retentionFromEnv(),
  };
}

/** Vorgabe für die Aufbewahrung von Aufnahmen (Tage, 0 = unbegrenzt) */
function retentionFromEnv(): number {
  const n = Number(env('MEET_RECORDING_RETENTION_DAYS') || '30');
  return Number.isFinite(n) && n >= 0 ? Math.min(3650, Math.floor(n)) : 30;
}

/**
 * Aufzeichnung über LiveKit Egress (docker-compose.egress.yml): LIVEKIT_EGRESS_ENABLED=true schaltet sie frei.
 * Egress schreibt die Dateien in sein Ausgabeverzeichnis (LIVEKIT_EGRESS_OUTPUT_DIR, im Egress-Container, Standard /out),
 * Tellr liest dasselbe Volume unter MEET_RECORDINGS_DIR (Standard <DATA_DIR>/recordings).
 */
export const egressConfig = {
  configured: () => env('LIVEKIT_EGRESS_ENABLED').toLowerCase() === 'true',
  outputDir: () => (env('LIVEKIT_EGRESS_OUTPUT_DIR') || '/out').replace(/\/+$/, '') || '/out',
  recordingsDir: () => path.resolve(env('MEET_RECORDINGS_DIR') || path.join(config.dataDir, 'recordings')),
  /** Layout der Videoaufnahme (Egress-Vorlage: speaker, grid, single-speaker; mit -light hell) */
  layout: () => (/^[a-z-]{1,40}$/.test(env('LIVEKIT_EGRESS_LAYOUT')) ? env('LIVEKIT_EGRESS_LAYOUT') : 'speaker'),
};

/** http(s)/ws(s)-Adresse ohne abschließenden Schrägstrich */
export function normalizeUrl(raw: string): string {
  const v = raw.trim().replace(/(?<!\/)\/+$/, '');
  if (!v) return '';
  if (!/^(https?|wss?):\/\/[^\s/]+/i.test(v)) throw new AppError(400, 'invalid_url', 'Bitte eine Adresse mit http(s):// bzw. ws(s):// angeben');
  // Query/Fragment würden den angehängten API-Pfad abschneiden bzw. verfälschen (Server-Aufrufe an beliebige Pfade)
  if (/[?#\s]/.test(v)) throw new AppError(400, 'invalid_url', 'Die Adresse darf weder ? noch # enthalten');
  return v;
}

/** ws(s) → http(s) für Server-Aufrufe */
export const toHttp = (url: string) => url.replace(/^ws(s?):\/\//i, 'http$1://');

export const meetConfig = {
  get(): MeetAdminConfig {
    const s = stored();
    return {
      enabled: s.enabled,
      url: s.url,
      publicUrl: s.publicUrl,
      apiKey: s.apiKey,
      secretConfigured: !!s.secretEnc,
      screenShare: s.screenShare !== false,
      whiteboard: s.whiteboard !== false,
      guests: s.guests !== false,
      remoteControl: s.remoteControl !== false,
      remoteControlGuests: s.remoteControlGuests === true,
      recordings: s.recordings !== false,
      recordingRetentionDays: s.recordingRetentionDays ?? 30,
      egressConfigured: egressConfig.configured(),
    };
  },

  set(input: MeetAdminConfigInput) {
    const prev = stored();
    // Gespeichertes API-Geheimnis nicht stillschweigend für einen anderen LiveKit-Server weiterverwenden
    const origin = (u?: string | null) => {
      try {
        return u ? new URL(toHttp(normalizeUrl(u))).origin : '';
      } catch {
        return u ?? '';
      }
    };
    if (!input.apiSecret && prev.secretEnc && prev.url && origin(input.url) !== origin(prev.url)) {
      throw new AppError(400, 'secret_required', 'Die LiveKit-Adresse wurde geändert – bitte das API-Secret erneut eingeben');
    }
    kv.set('meet', 'admin', {
      enabled: input.enabled,
      url: input.url,
      publicUrl: input.publicUrl,
      apiKey: input.apiKey,
      secretEnc: input.apiSecret ? encrypt(input.apiSecret) : (prev.secretEnc ?? null),
      screenShare: input.screenShare,
      whiteboard: input.whiteboard,
      guests: input.guests,
      remoteControl: input.remoteControl ?? prev.remoteControl,
      remoteControlGuests: input.remoteControlGuests ?? prev.remoteControlGuests,
      recordings: input.recordings ?? prev.recordings,
      recordingRetentionDays: input.recordingRetentionDays ?? prev.recordingRetentionDays,
    } satisfies StoredConfig);
  },

  secret(): string | null {
    const enc = stored().secretEnc;
    if (!enc) return null;
    try {
      return decrypt(enc);
    } catch {
      return null; // APP_SECRET geändert?
    }
  },

  /** Aufzeichnung möglich: Anbindung bereit, Egress eingerichtet und im Admin-Bereich erlaubt */
  recordingReady(): boolean {
    return this.ready() && egressConfig.configured() && this.get().recordings;
  },

  /** Vollständig eingerichtet? */
  ready(): boolean {
    const c = this.get();
    return c.enabled && !!c.url && !!c.apiKey && c.secretConfigured;
  },

  /**
   * Zugangsdaten für Token und Server-API – wirft, wenn nicht eingerichtet.
   * Das gespeicherte Geheimnis geht nur an die gespeicherte Adresse: Wer eine andere Adresse
   * prüfen will, muss das Geheimnis mitschicken (sonst ließe es sich an einen fremden Server lenken).
   */
  credentials(override?: { url?: string; apiKey?: string; apiSecret?: string; restricted?: boolean }): {
    url: string;
    apiKey: string;
    apiSecret: string;
    /** Adresse von einer delegierten Rolle: Server-Aufrufe über safeFetch (keine internen Ziele) */
    restricted: boolean;
  } {
    const c = this.get();
    const url = override?.url || c.url;
    const apiKey = override?.apiKey || c.apiKey;
    if (override?.url && !override.apiSecret && toHttp(override.url) !== toHttp(c.url)) {
      throw new AppError(400, 'secret_required', 'Für eine andere Adresse bitte auch das API-Geheimnis angeben – das gespeicherte wird nur an die gespeicherte Adresse geschickt');
    }
    const apiSecret = override?.apiSecret || this.secret();
    if (!url || !apiKey || !apiSecret) throw new AppError(409, 'meet_not_configured', 'Die LiveKit-Anbindung ist nicht vollständig eingerichtet');
    return { url: toHttp(url), apiKey, apiSecret, restricted: !!override?.restricted || delegatedTarget.restricted('meet') };
  },
};
