/**
 * Tellr-Desktop-App: Electron-Hülle um diese Oberfläche, eigenes Projekt
 * https://github.com/Man-in-Black/tellr-desktop. Im Browser ist `desktop` undefined;
 * in der App stellt deren preload.js die Schnittstelle bereit. Änderungen hier nur
 * abwärtskompatibel, denn ältere App-Versionen laden immer die aktuelle Oberfläche.
 */
import type { LinkOpenMode } from '@tellr/shared';

export interface TellrDesktop {
  version: string;
  platform: string;
  /** Fenster nach vorn holen */
  show(): void;
  /** mailto:-Links aus dem System oder dem Infobereich empfangen */
  onMailto(cb: (raw: string) => void): void;
  isDefaultMailClient(): Promise<boolean>;
  setDefaultMailClient(): Promise<boolean>;
  /** Native Systembenachrichtigung (ab App 1.1.0); ein Klick holt das Fenster nach vorn und meldet `url` über onNavigate */
  notify?(n: DesktopNotification): void;
  /** Pfad in Tellr öffnen, nachdem eine Benachrichtigung angeklickt wurde (ab App 1.1.0) */
  onNavigate?(cb: (url: string) => void): void;
  /** Wie fremde Links geöffnet werden; enforced = Vorgabe des Administrators, „Auswahl merken“ entfällt (ab App 1.1.0) */
  setLinkMode?(mode: LinkOpenMode, opts: { enforced: boolean }): void;
  /** Link gezielt öffnen – Rechtsklick-Menü; 'default' = nach Einstellung (ab App 1.2.0) */
  openLink?(url: string, how: 'sandbox' | 'browser' | 'default'): void;
  /** Im Nachfragedialog der App wurde „Auswahl merken“ angehakt (ab App 1.1.0) */
  onLinkModeChosen?(cb: (mode: string) => void): void;
}

export interface DesktopNotification {
  title: string;
  body?: string;
  /** Gleiches Tag ersetzt die vorige Benachrichtigung */
  tag?: string;
  /** Pfad in Tellr, z. B. /chat/123 */
  url?: string;
  /** Bleibt stehen, bis sie weggeklickt wird (Termine) */
  requireInteraction?: boolean;
}

export const desktop: TellrDesktop | undefined =
  typeof window !== 'undefined' ? (window as unknown as { tellrDesktop?: TellrDesktop }).tellrDesktop : undefined;
