/**
 * Offene Office-Dokumente. Jedes läuft in einem eigenen iframe in einer festen Ebene (<OfficeHost>), die beim
 * Seitenwechsel bestehen bleibt – die Bearbeitung läuft im Hintergrund weiter, bis man sie ausdrücklich beendet.
 *
 * Wo ein Dokument sichtbar ist, bestimmt ein „Platz“ (Slot): Die Editor-Seite bzw. die Bühne im Anruf meldet ein
 * Element an, die Ebene legt den iframe genau darüber. Ohne Platz bleibt der iframe unsichtbar geladen.
 */
import { useSyncExternalStore } from 'react';

export interface OpenDoc {
  fileId: string;
  name: string;
  /** Im Anruf geöffnet, ohne selbst Besitzer zu sein: endet mit dem Anruf (der Zugriff gilt nur währenddessen) */
  callId?: string;
}

let docs: OpenDoc[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

export const officeDocs = {
  list: () => docs,
  get: (fileId: string) => docs.find((d) => d.fileId === fileId),
  /** Öffnen bzw. (schon offen) nur Angaben ergänzen */
  open(fileId: string, info: { name?: string; callId?: string } = {}) {
    const cur = docs.find((d) => d.fileId === fileId);
    if (cur) {
      const next = { ...cur, ...(info.name ? { name: info.name } : {}), ...(info.callId && cur.callId ? { callId: info.callId } : {}) };
      if (next.name === cur.name && next.callId === cur.callId) return;
      docs = docs.map((d) => (d.fileId === fileId ? next : d));
    } else {
      docs = [...docs, { fileId, name: info.name ?? 'Dokument', ...(info.callId ? { callId: info.callId } : {}) }];
    }
    emit();
  },
  /** Gehört das Dokument doch dauerhaft dazu (eigenes bzw. freigegebenes), endet es nicht mit dem Anruf */
  keep(fileId: string) {
    if (!docs.some((d) => d.fileId === fileId && d.callId)) return;
    docs = docs.map((d) => (d.fileId === fileId ? { fileId: d.fileId, name: d.name } : d));
    emit();
  },
  /** Bearbeitung beenden (iframe schließen – Collabora speichert dabei) */
  close(fileId: string) {
    if (!docs.some((d) => d.fileId === fileId)) return;
    docs = docs.filter((d) => d.fileId !== fileId);
    emit();
  },
};

export function useOpenDocs(): OpenDoc[] {
  return useSyncExternalStore(subscribe, () => docs);
}

/* ───────────── Plätze (wo ein Dokument gerade sichtbar ist) ───────────── */

export interface Slot {
  el: HTMLElement;
  /** z-index der Ebene (Seite: unter Dialogen, Anruf: über dem Anruf-Fenster) */
  z: number;
}

const slots = new Map<string, Slot>();
const slotListeners = new Set<() => void>();
let slotVersion = 0;
const subscribeSlots = (l: () => void) => {
  slotListeners.add(l);
  return () => void slotListeners.delete(l);
};

/** Platz anmelden; liefert die Abmeldung. Der zuletzt angemeldete Platz gewinnt. */
export function registerSlot(fileId: string, slot: Slot): () => void {
  slots.set(fileId, slot);
  slotVersion++;
  slotListeners.forEach((l) => l());
  return () => {
    if (slots.get(fileId) !== slot) return;
    slots.delete(fileId);
    slotVersion++;
    slotListeners.forEach((l) => l());
  };
}

export function useSlot(fileId: string): Slot | undefined {
  useSyncExternalStore(subscribeSlots, () => slotVersion);
  return slots.get(fileId);
}

/** Ist gerade irgendein Dokument sichtbar? (für die Tab-Leiste: aktiver Eintrag) */
export function useVisibleDocIds(): Set<string> {
  useSyncExternalStore(subscribeSlots, () => slotVersion);
  return new Set(slots.keys());
}
