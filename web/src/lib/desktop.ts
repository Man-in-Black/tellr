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
  /** Fernsteuerung des geteilten Bildschirms durch eine andere Person im Anruf (ab App 1.4.0) */
  remoteControl?: DesktopRemoteControl;
}

/** Geteilter Bildschirm laut MediaStreamTrack.getSettings() – die App ordnet ihn einem Monitor zu */
export interface RemoteControlSurface {
  /** 'monitor' | 'window' | 'browser' bzw. leer, wenn der Browser es nicht meldet */
  displaySurface: string;
  width: number;
  height: number;
}

export interface DesktopRemoteControl {
  /**
   * Steuerung starten (nach „Erlauben“). Die App zeigt solange eine Leiste „… steuert diesen Bildschirm – Beenden“;
   * unter Wayland fragt zusätzlich das System, unter macOS braucht Tellr die Berechtigung „Bedienungshilfen“.
   */
  start(opts: { controller: string; name: string; surface: RemoteControlSurface }): Promise<{ ok: true } | { ok: false; error: string; message: string }>;
  /** Eingabe der steuernden Person (Koordinaten 0…1 im geteilten Bildschirm, Tasten als KeyboardEvent.code) */
  input(e: RemoteControlInput): void;
  stop(): void;
  /** Steuerung in der App beendet (Leiste, System, Fehler); liefert die Abmeldung zurück */
  onStopped(cb: (reason: string) => void): () => void;
}

export type RemoteControlInput =
  | { t: 'm'; x: number; y: number }
  | { t: 'b'; x: number; y: number; b: number; d: boolean; n: number }
  | { t: 'w'; dx: number; dy: number }
  | { t: 'k'; c: string; d: boolean };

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
