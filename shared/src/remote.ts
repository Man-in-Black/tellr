/* ───────────────────────────── Fernwartung (AnyDesk) ───────────────────────────── */

/** Höchstzahl Geräte je Firma */
export const REMOTE_MAX_DEVICES = 200;

/** Ein Gerät einer Firma mit seiner AnyDesk-Adresse (für alle Benutzer des Mandanten) */
export interface RemoteDevice {
  id: string;
  domain: string;
  /** Bezeichnung, z. B. „Empfang PC“ oder „Server DC01“ */
  label: string;
  /** AnyDesk-ID (Ziffern) oder Alias (name@ad) */
  anydeskId: string;
  /** Zuständige Person (Adresse) – das Gerät erscheint dann auch auf deren Anrufkarte zuerst */
  contactEmail: string | null;
  notes: string;
  createdAt: string;
  /** Letzte eigene Sitzung (ISO) */
  lastSessionAt: string | null;
}

export interface RemoteDeviceInput {
  domain: string;
  label: string;
  anydeskId: string;
  contactEmail?: string | null;
  notes?: string;
}

/** Eine eigene Fernwartungssitzung (Beginn beim Verbinden, Ende per Klick) */
export interface RemoteSession {
  id: string;
  deviceId: string | null;
  domain: string;
  /** Firmenname zum Zeitpunkt des Starts */
  companyName: string | null;
  label: string;
  anydeskId: string;
  startedAt: string;
  endedAt: string | null;
}

/** Start einer Sitzung: Sitzung + Adresse, die AnyDesk öffnet */
export interface RemoteSessionStart {
  session: RemoteSession;
  url: string;
}

/** AnyDesk-Adresse normalisieren: Ziffern ohne Leerzeichen bzw. Alias klein – null, wenn ungültig */
export function normalizeAnydeskId(raw: string): string | null {
  const v = raw.trim();
  const digits = v.replace(/[\s-]/g, '');
  if (/^\d{6,12}$/.test(digits)) return digits;
  if (/^[a-z0-9._-]{1,64}@[a-z0-9._-]{1,64}$/i.test(v)) return v.toLowerCase();
  return null;
}

/** AnyDesk-ID lesbar gruppieren (123 456 789) */
export function formatAnydeskId(id: string): string {
  return /^\d+$/.test(id) ? id.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') : id;
}
