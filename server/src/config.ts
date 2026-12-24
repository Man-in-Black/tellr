import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AI_REASONING_MODES, type AiReasoningMode } from '@tellr/shared';

function env(name: string, fallback = ''): string {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

/** Ungültige Werte (Tippfehler in der .env) fallen auf „auto“ zurück */
export function aiReasoning(v: unknown): AiReasoningMode {
  return AI_REASONING_MODES.includes(v as AiReasoningMode) ? (v as AiReasoningMode) : 'auto';
}

function list(name: string): string[] {
  return env(name)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Version aus server/package.json – gebündelt liegt der Code in server/dist/,
 * im Dev-Betrieb (tsx) in server/src/; in beiden Fällen ist sie eine Ebene höher.
 */
function appVersion(): string {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version || 'unbekannt';
  } catch {
    return 'unbekannt';
  }
}

const dataDir = path.resolve(env('DATA_DIR', './data'));
fs.mkdirSync(dataDir, { recursive: true });

/** Liest ein persistentes Secret aus der Umgebung oder erzeugt es einmalig im Datenverzeichnis. */
function persistentSecret(envName: string, file: string, gen: () => string): string {
  const fromEnv = env(envName);
  if (fromEnv) return fromEnv;
  const p = path.join(dataDir, file);
  if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim();
  const value = gen();
  fs.writeFileSync(p, value, { mode: 0o600 });
  return value;
}

/* ───────────── Dienste: .env-Vorgaben + Laufzeit-Überschreibungen aus dem Admin-Bereich ───────────── */

export interface ServiceConfig {
  microsoft: { clientId: string; clientSecret: string; tenant: string };
  google: {
    clientId: string;
    clientSecret: string;
    /** API-Schlüssel für die Ortssuche (Places API New) im Termin-Dialog */
    placesApiKey: string;
  };
  ai: { enabled: boolean; backend: 'ollama' | 'openai'; baseUrl: string; apiKey: string; model: string; temperature: number; reasoning: AiReasoningMode };
  search: {
    enabled: boolean;
    /** Meilisearch-URL, z. B. http://meilisearch:7700 (leer = kein Index, Live-Suche beim Anbieter) */
    url: string;
    apiKey: string;
    /** Nachrichtentext indizieren (sonst nur Betreff, Absender, Empfänger, Vorschau, Anhangnamen) */
    indexBodies: boolean;
    /** Inhalt von Anhängen indizieren (PDF, Office, OpenDocument, Text; nur mit indexBodies) */
    indexAttachments: boolean;
    /** Nur Nachrichten der letzten n Tage (0 = alle) */
    maxAgeDays: number;
    /** Papierkorb und Spam mit indizieren */
    includeTrash: boolean;
    /** Abgleich-Intervall für neue Nachrichten in Minuten */
    syncIntervalMin: number;
  };
  /** Ortssuche im Termin-Dialog ohne Google-Schlüssel: OpenStreetMap über einen Photon-Server */
  places: {
    osmEnabled: boolean;
    /** Photon-Instanz, Standard ist der öffentliche Server von komoot (fair use) */
    photonUrl: string;
  };
  /** Anmeldung über einen OpenID-Connect-Anbieter (Authentik, Keycloak, Entra ID, …) */
  sso: {
    enabled: boolean;
    /** Issuer-URL, z. B. https://auth.firma.de/application/o/tellr/ */
    issuer: string;
    clientId: string;
    clientSecret: string;
    /** Angefragte Scopes (Leerzeichen-getrennt) */
    scopes: string;
    buttonLabel: string;
    /** false = Passwort-Anmeldung nur noch für Administratoren (Notzugang) */
    passwordLogin: boolean;
    /** Unbekannte Benutzer beim ersten SSO-Login automatisch anlegen */
    autoCreate: boolean;
    /** Nur Mitglieder dieser Gruppe (Claim "groups") dürfen sich anmelden – leer = alle */
    allowedGroup: string;
    /** Mitglieder dieser Gruppe werden Administratoren, alle anderen nicht – leer = Admin-Rechte nicht abgleichen */
    adminGroup: string;
    /** Beim Abmelden auch die Sitzung beim Anbieter beenden (end_session_endpoint) */
    logoutAtProvider: boolean;
  };
  /** Spracherkennung über eine OpenAI-kompatible Schnittstelle (/v1/audio/transcriptions, z. B. Speaches/faster-whisper) */
  transcription: {
    enabled: boolean;
    /** openai = OpenAI-kompatibel (Speaches, faster-whisper, LocalAI, OpenAI), ollama = Ollama mit Audio-Modell */
    provider: 'openai' | 'ollama';
    /** Basisadresse, z. B. http://speaches:8000 (mit oder ohne /v1) */
    url: string;
    model: string;
    apiKey: string;
    /** ISO-639-1-Code (z. B. de); auto = automatisch erkennen */
    language: string;
    /** Höchstgröße einer Audiodatei in MB */
    maxMb: number;
  };
  /** Office-Editor: Collabora Online (oder ein anderer WOPI-Client) bearbeitet Dateien aus den Cloud-Speichern */
  office: {
    enabled: boolean;
    /** Adresse von Collabora, wie Browser sie erreichen, z. B. https://office.firma.de */
    url: string;
    /** Optional: Adresse, über die Tellr Collabora erreicht (Discovery), z. B. http://collabora:9980 – leer = url */
    internalUrl: string;
    /** Optional: Adresse, über die Collabora Tellr erreicht (WOPI), z. B. http://tellr:8080 – leer = PUBLIC_URL */
    wopiUrl: string;
  };
}

export type ServiceOverrides = { [K in keyof ServiceConfig]?: Partial<ServiceConfig[K]> };

const envDefaults: ServiceConfig = {
  microsoft: {
    clientId: env('MS_CLIENT_ID'),
    clientSecret: env('MS_CLIENT_SECRET'),
    tenant: env('MS_TENANT', 'common'),
  },
  google: {
    clientId: env('GOOGLE_CLIENT_ID'),
    clientSecret: env('GOOGLE_CLIENT_SECRET'),
    placesApiKey: env('GOOGLE_PLACES_API_KEY'),
  },
  ai: {
    enabled: env('AI_ENABLED', env('OLLAMA_ENABLED', 'true')) !== 'false',
    backend: env('AI_BACKEND', 'ollama') as 'ollama' | 'openai',
    baseUrl: env('AI_BASE_URL', env('OLLAMA_URL', 'http://ollama:11434')).replace(/(?<!\/)\/+$/, ''),
    apiKey: env('AI_API_KEY'),
    model: env('AI_MODEL', env('OLLAMA_MODEL', 'llama3.1:8b')),
    temperature: Number(env('AI_TEMPERATURE', '0.4')),
    reasoning: aiReasoning(env('AI_REASONING', 'auto')),
  },
  search: {
    enabled: env('SEARCH_ENABLED', 'true') !== 'false',
    url: env('MEILI_URL').replace(/(?<!\/)\/+$/, ''),
    apiKey: env('MEILI_MASTER_KEY', env('MEILI_API_KEY')),
    indexBodies: env('SEARCH_INDEX_BODIES', 'true') !== 'false',
    indexAttachments: env('SEARCH_INDEX_ATTACHMENTS', 'true') !== 'false',
    maxAgeDays: Number(env('SEARCH_MAX_AGE_DAYS', '0')),
    includeTrash: env('SEARCH_INCLUDE_TRASH', 'false') === 'true',
    syncIntervalMin: Number(env('SEARCH_SYNC_INTERVAL', '5')),
  },
  places: {
    osmEnabled: env('PLACES_OSM_ENABLED', 'true') !== 'false',
    photonUrl: env('PHOTON_URL', 'https://photon.komoot.io').replace(/(?<!\/)\/+$/, ''),
  },
  sso: {
    enabled: env('OIDC_ENABLED', 'false') === 'true',
    issuer: env('OIDC_ISSUER'),
    clientId: env('OIDC_CLIENT_ID'),
    clientSecret: env('OIDC_CLIENT_SECRET'),
    scopes: env('OIDC_SCOPES', 'openid email profile'),
    buttonLabel: env('OIDC_BUTTON_LABEL', 'Mit SSO anmelden'),
    passwordLogin: env('OIDC_PASSWORD_LOGIN', 'true') !== 'false',
    autoCreate: env('OIDC_AUTO_CREATE', 'true') !== 'false',
    allowedGroup: env('OIDC_ALLOWED_GROUP'),
    adminGroup: env('OIDC_ADMIN_GROUP'),
    logoutAtProvider: env('OIDC_LOGOUT_AT_PROVIDER', 'false') === 'true',
  },
  transcription: {
    enabled: env('TRANSCRIBE_ENABLED', env('TRANSCRIBE_URL') ? 'true' : 'false') === 'true',
    provider: env('TRANSCRIBE_PROVIDER', 'openai') === 'ollama' ? 'ollama' : 'openai',
    url: env('TRANSCRIBE_URL').replace(/(?<!\/)\/+$/, ''),
    model: env('TRANSCRIBE_MODEL', 'Systran/faster-whisper-small'),
    apiKey: env('TRANSCRIBE_API_KEY'),
    language: env('TRANSCRIBE_LANGUAGE', 'de'),
    maxMb: Number(env('TRANSCRIBE_MAX_MB', '100')),
  },
  office: {
    enabled: env('OFFICE_ENABLED', env('COLLABORA_URL') ? 'true' : 'false') === 'true',
    url: env('COLLABORA_URL').replace(/(?<!\/)\/+$/, ''),
    internalUrl: env('COLLABORA_INTERNAL_URL').replace(/(?<!\/)\/+$/, ''),
    wopiUrl: env('OFFICE_WOPI_URL').replace(/(?<!\/)\/+$/, ''),
  },
};

let overrides: ServiceOverrides = {};

/** Wird von core/system-settings.ts gesetzt (Start + jede Änderung im Admin-Bereich). */
export function setServiceOverrides(o: ServiceOverrides) {
  overrides = o;
}

function merged<K extends keyof ServiceConfig>(key: K): ServiceConfig[K] {
  const result = { ...envDefaults[key] } as Record<string, unknown>;
  for (const [k, v] of Object.entries(overrides[key] ?? {})) {
    if (v !== undefined && v !== null && v !== '') result[k] = v;
  }
  return result as ServiceConfig[K];
}

const publicUrl = env('PUBLIC_URL', `http://localhost:${env('PORT', '8080')}`).replace(/(?<!\/)\/+$/, '');

/**
 * PUBLIC_LINK_URL: eigene Adresse für Externe (sichere Links, Terminbuchung, Gast-Links zu Anrufen), siehe
 * core/external-host.ts. Leer = PUBLIC_URL. Braucht einen eigenen Hostnamen – daran erkennt Tellr die Anfragen;
 * Tippfehler brechen den Start ab, damit die Beschränkung nicht unbemerkt fehlt.
 */
function linkUrl(): string {
  const v = env('PUBLIC_LINK_URL').trim().replace(/(?<!\/)\/+$/, '');
  if (!v || v === publicUrl) return publicUrl;
  let u: URL | null = null;
  try {
    u = new URL(v);
  } catch {
    /* unten */
  }
  if (!u || !/^https?:$/.test(u.protocol) || u.pathname !== '/' || u.search || u.hash || u.username) {
    throw new Error('PUBLIC_LINK_URL ist ungültig – erwartet wird eine Adresse ohne Pfad, z. B. https://link.example.com');
  }
  if (u.hostname === new URL(publicUrl).hostname) {
    throw new Error('PUBLIC_LINK_URL braucht einen anderen Hostnamen als PUBLIC_URL (ein anderer Port genügt nicht)');
  }
  return u.origin;
}

/**
 * TRUST_PROXY: welchen vorgeschalteten Proxys X-Forwarded-For/-Proto geglaubt wird.
 * Leer (Standard) = nur Loopback (127.0.0.0/8, ::1) – nginx/Caddy auf demselben Host ohne Docker.
 * Bewusst NICHT pauschal private Netze: Clients im Büro-LAN (10/8, 192.168/16 …) könnten ihre IP sonst per
 * X-Forwarded-For fälschen (Rate-Limits, Anmeldesperren, Audit-Log), und bei Docker kommt jede Verbindung über
 * docker-proxy vom Gateway des Docker-Netzes (z. B. 172.18.0.1) – auch die direkten aus dem Internet (IPv6).
 * Proxy auf dem Host vor Docker → TRUST_PROXY=<Gateway-IP> bzw. 172.16.0.0/12 und den Port nur lokal veröffentlichen.
 * false = keinem, true = jedem, Zahl = Anzahl Proxy-Hops, sonst kommagetrennte IPs/CIDR-Netze
 * (Kürzel loopback, linklocal, uniquelocal wie bei proxy-addr).
 */
function trustProxy(): boolean | string[] | ((addr: string, hop: number) => boolean) {
  const v = env('TRUST_PROXY').trim();
  // Gateway für Externe (docker-compose.extern.yml): eigenes internes Netz, meldet die geprüfte Client-IP
  const gateway = list('GATEWAY_NET');
  if (!v) return ['loopback', ...gateway];
  if (v.toLowerCase() === 'false' || v === '0') return gateway.length ? gateway : false;
  if (v.toLowerCase() === 'true') return true;
  if (/^\d+$/.test(v)) {
    // Die ersten n Hops (vom Server aus gesehen) sind Proxys – wie Fastifys trustProxy: <Zahl>
    const hops = Number(v);
    return (_addr, hop) => hop < hops;
  }
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .concat(gateway);
}

export const config = {
  appName: env('APP_NAME', 'Tellr'),
  version: appVersion(),
  port: Number(env('PORT', '8080')),
  host: env('HOST', '0.0.0.0'),
  publicUrl,
  /** Adresse in Links für Externe (PUBLIC_LINK_URL, sonst = publicUrl) */
  linkUrl: linkUrl(),
  secureCookies: publicUrl.startsWith('https://'),
  /** Vertrauenswürdige Reverse Proxys (bestimmt req.ip für Rate-Limits, Sitzungen und Audit-Log) */
  trustProxy: trustProxy(),
  dataDir,
  appSecret: persistentSecret('APP_SECRET', 'app-secret.key', () => crypto.randomBytes(48).toString('base64url')),
  logLevel: env('LOG_LEVEL', 'info'),
  /** Statische Dateien des Web-Clients (Produktion) */
  webDist: path.resolve(env('WEB_DIST', path.join(process.cwd(), '../web/dist'))),
  allowRegistration: env('ALLOW_REGISTRATION', 'false') === 'true',
  /** Standard für die Richtlinie „interne Ziele“ (kommagetrennt: Hosts, IPs, CIDR-Netze) */
  internalTargets: env('INTERNAL_TARGETS')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean),
  sessionDays: Number(env('SESSION_DAYS', '30')),
  /** Nur diese Module laden (leer = alle) */
  enabledModules: list('TELLR_MODULES'),
  /** Diese Module nicht laden */
  disabledModules: list('TELLR_DISABLED_MODULES'),
  pollIntervalSec: Number(env('POLL_INTERVAL', '60')),
  /** Gmail-Quota je Nutzer und Minute (Google-Standard 15.000; Instanzen mit gleichem OAuth-Projekt teilen sie) */
  gmailQuotaPerMin: Math.max(500, Number(env('GMAIL_QUOTA_PER_MIN', '15000')) || 15000),
  uploadMaxMb: Number(env('UPLOAD_MAX_MB', '35')),
  /** Dauerhaft gespeicherte Chat-Dateien je Benutzer (MB, 0 = unbegrenzt); Gäste ein Zehntel */
  chatFileQuotaMb: Math.max(0, Number(env('CHAT_FILE_QUOTA_MB', '5120')) || 0),

  /** Microsoft 365 – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get microsoft(): ServiceConfig['microsoft'] {
    return merged('microsoft');
  },
  /** Google – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get google(): ServiceConfig['google'] {
    return merged('google');
  },
  /** KI-Backend: "ollama" (Standard) oder "openai" (OpenAI-kompatibel: LM Studio, vLLM, LocalAI …) */
  get ai(): ServiceConfig['ai'] {
    return merged('ai');
  },
  /** Volltext-Suchindex (Meilisearch) – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get search(): ServiceConfig['search'] {
    return merged('search');
  },
  /** Ortssuche über OpenStreetMap (Photon) – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get places(): ServiceConfig['places'] {
    return merged('places');
  },
  /** Anmeldung per SSO (OIDC) – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get sso(): ServiceConfig['sso'] {
    return merged('sso');
  },
  /** Spracherkennung (Transkription) – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get transcription(): ServiceConfig['transcription'] {
    return merged('transcription');
  },
  /** Office-Editor (Collabora Online über WOPI) – .env-Vorgabe, im Admin-Bereich überschreibbar */
  get office(): ServiceConfig['office'] {
    return merged('office');
  },
  /** Ursprüngliche Werte aus der Umgebung (.env), ohne Admin-Überschreibungen */
  envDefaults,
  vapid: {
    subject: env('VAPID_SUBJECT', 'mailto:admin@localhost'),
    publicKey: env('VAPID_PUBLIC_KEY'),
    privateKey: env('VAPID_PRIVATE_KEY'),
  },
  smime: {
    opensslBin: env('OPENSSL_BIN', 'openssl'),
    caFile: env('SMIME_CA_FILE', '/etc/ssl/certs/ca-certificates.crt'),
    /**
     * Mozilla-Wurzeln mit E-Mail-Vertrauensbit (server/assets/) – das Systembundle enthält nur
     * TLS-Wurzeln, reine S/MIME-CAs (Sectigo, HARICA, D-Trust SBR, …) fehlen dort.
     * Liegt wie package.json eine Ebene über src/ bzw. dist/.
     */
    emailRootsFile: env('SMIME_ROOTS_FILE', fileURLToPath(new URL('../assets/smime-roots.pem', import.meta.url))),
    /** Zusätzliche vertrauenswürdige CAs, z. B. eine firmeninterne Zertifizierungsstelle (PEM) */
    extraCaFile: env('SMIME_EXTRA_CA_FILE', ''),
  },
  /** Redirect-URI für alle OAuth-Provider */
  get oauthRedirectUri() {
    return `${publicUrl}/api/oauth/callback`;
  },
  /** Redirect-URI für die Anmeldung per SSO (OIDC) */
  get ssoRedirectUri() {
    return `${publicUrl}/api/auth/sso/callback`;
  },
};

export type AppConfig = typeof config;
