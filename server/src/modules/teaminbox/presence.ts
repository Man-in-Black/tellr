/**
 * Kollisionshinweis: wer sieht sich eine Team-Mail gerade an bzw. antwortet darauf.
 * Nur im Speicher – Browser melden sich per Heartbeat, Einträge verfallen nach PRESENCE_TTL_MS.
 */
import type { TeamPresence, TeamPresenceMode } from '@tellr/shared';

/** Browser schicken alle 20 s ein Lebenszeichen; ohne Meldung verfällt der Eintrag nach 50 s */
export const PRESENCE_TTL_MS = 50_000;
/** Obergrenze gleichzeitig verfolgter Nachrichten (Schutz vor Speicherwachstum) */
const MAX_ITEMS = 20_000;

interface Entry {
  mode: TeamPresenceMode;
  expires: number;
  /** Mehrere Tabs desselben Benutzers: „antwortet“ geht vor „sieht sich an“ */
  tabs: Map<string, { mode: TeamPresenceMode; expires: number }>;
}

const itemKey = (boxId: string, key: string) => `${boxId}\n${key}`;

export class PresenceTracker {
  private items = new Map<string, Map<string, Entry>>();

  /** Liefert true, wenn sich die sichtbare Anwesenheit geändert hat */
  set(boxId: string, key: string, userId: string, tabId: string, mode: TeamPresenceMode | null, now = Date.now()): boolean {
    const k = itemKey(boxId, key);
    let users = this.items.get(k);
    const before = this.snapshot(users);
    if (mode) {
      if (!users) {
        if (this.items.size >= MAX_ITEMS) return false;
        this.items.set(k, (users = new Map()));
      }
      let e = users.get(userId);
      if (!e) users.set(userId, (e = { mode, expires: 0, tabs: new Map() }));
      e.tabs.set(tabId, { mode, expires: now + PRESENCE_TTL_MS });
      if (e.tabs.size > 20) e.tabs.delete(e.tabs.keys().next().value!);
      this.recompute(e, now);
    } else if (users) {
      const e = users.get(userId);
      if (e) {
        e.tabs.delete(tabId);
        if (!this.recompute(e, now)) users.delete(userId);
      }
      if (!users.size) this.items.delete(k);
    }
    return before !== this.snapshot(this.items.get(k));
  }

  get(boxId: string, key: string, now = Date.now()): TeamPresence[] {
    const users = this.items.get(itemKey(boxId, key));
    if (!users) return [];
    const out: TeamPresence[] = [];
    for (const [userId, e] of users) if (e.expires > now) out.push({ userId, mode: e.mode });
    return out;
  }

  /** Abgelaufene Einträge entfernen; liefert die betroffenen Nachrichten */
  sweep(now = Date.now()): { boxId: string; key: string }[] {
    const changed: { boxId: string; key: string }[] = [];
    for (const [k, users] of this.items) {
      const before = this.snapshot(users);
      for (const [userId, e] of users) if (!this.recompute(e, now)) users.delete(userId);
      if (!users.size) this.items.delete(k);
      if (before !== this.snapshot(this.items.get(k))) {
        const i = k.indexOf('\n');
        changed.push({ boxId: k.slice(0, i), key: k.slice(i + 1) });
      }
    }
    return changed;
  }

  /** Alle Einträge eines Team-Postfachs entfernen (gelöscht bzw. Adresse geändert) */
  dropBox(boxId: string) {
    for (const k of this.items.keys()) if (k.startsWith(`${boxId}\n`)) this.items.delete(k);
  }

  /** false = keine gültigen Tabs mehr */
  private recompute(e: Entry, now: number): boolean {
    let mode: TeamPresenceMode | null = null;
    let expires = 0;
    for (const [id, t] of e.tabs) {
      if (t.expires <= now) {
        e.tabs.delete(id);
        continue;
      }
      if (mode !== 'replying') mode = t.mode;
      expires = Math.max(expires, t.expires);
    }
    if (!mode) return false;
    e.mode = mode;
    e.expires = expires;
    return true;
  }

  private snapshot(users: Map<string, Entry> | undefined): string {
    if (!users) return '';
    return [...users.entries()]
      .map(([u, e]) => `${u}:${e.mode}`)
      .sort()
      .join(',');
  }
}
