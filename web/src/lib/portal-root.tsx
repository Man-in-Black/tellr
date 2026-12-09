/**
 * Ziel für Portale (Dialoge, Menüs, Auswahllisten) und das Fenster, auf dessen Ereignisse sie hören
 * (Klick daneben, Escape, Scrollen, Größenänderung). Standard ist das Tellr-Fenster selbst; ein
 * ausgelagertes Fenster (Anruf auf einem zweiten Bildschirm) setzt hier seinen eigenen body, damit
 * Dialoge aus dem Anruf dort aufgehen und nicht unbemerkt im Hauptfenster.
 */
import { createContext, useContext } from 'react';

export const PortalRootContext = createContext<HTMLElement | null>(null);

export interface PortalRoot {
  /** Element, in das Portale gerendert werden */
  root: HTMLElement;
  doc: Document;
  win: Window;
}

export function usePortalRoot(): PortalRoot {
  const el = useContext(PortalRootContext);
  const root = el ?? document.body;
  const doc = root.ownerDocument;
  return { root, doc, win: doc.defaultView ?? window };
}
