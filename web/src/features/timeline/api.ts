/** API und Hilfen des Kontakt-Zeitstrahls (Verlauf je Person bzw. Firma). */
import { useSyncExternalStore } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { FREEMAIL_DOMAINS, type TimelineMode, type TimelineRequest, type TimelineResult } from '@tellr/shared';
import { api } from '@/lib/api';

/** Ausgangspunkt eines Verlaufs: Person (Adressen, Nummern, Name) und ggf. Firma */
export interface TimelineSeed {
  emails?: string[];
  phones?: string[];
  name?: string | null;
  company?: string | null;
  /** Firmen-Domain direkt (Firmenseite) */
  domain?: string | null;
}

export function fetchTimeline(req: TimelineRequest, signal?: AbortSignal): Promise<TimelineResult> {
  return api<TimelineResult>('/timeline/query', { method: 'POST', body: req, signal });
}

const norm = (seed: TimelineSeed) => ({
  emails: [...new Set((seed.emails ?? []).map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@')))].slice(0, 20),
  phones: [...new Set((seed.phones ?? []).map((p) => p.trim()).filter(Boolean))].slice(0, 20),
  name: seed.name?.trim() || null,
  company: seed.company?.trim() || null,
  domain: seed.domain?.trim().toLowerCase() || null,
});

export const hasSeed = (seed: TimelineSeed) => {
  const n = norm(seed);
  return n.emails.length > 0 || n.phones.length > 0 || !!n.name || !!n.company || !!n.domain;
};

/** Verlauf abfragen (kurz zwischengespeichert, beim Umschalten bleibt das alte Ergebnis sichtbar) */
export function useTimeline(seed: TimelineSeed, mode: TimelineMode, opts: { enabled?: boolean; limit?: number; timeoutMs?: number; sources?: string[] } = {}) {
  const n = norm(seed);
  const req: TimelineRequest = { mode, ...n, limit: opts.limit, timeoutMs: opts.timeoutMs, sources: opts.sources };
  return useQuery({
    queryKey: ['timeline', req],
    queryFn: ({ signal }) => fetchTimeline(req, signal),
    enabled: (opts.enabled ?? true) && hasSeed(seed),
    staleTime: 60_000,
    placeholderData: keepPreviousData,
    retry: false,
  });
}

/* ───────────── Verlauf als Dialog (aus der Leseansicht, dem Anruf-Popup …) ───────────── */

let current: { seed: TimelineSeed; mode: TimelineMode } | null = null;
const listeners = new Set<() => void>();

export function openTimeline(seed: TimelineSeed, mode: TimelineMode = 'person') {
  current = { seed, mode };
  listeners.forEach((l) => l());
}

export function closeTimeline() {
  current = null;
  listeners.forEach((l) => l());
}

let hosts = 0;

/** Dialog-Host eingehängt (nicht z. B. im eigenständigen Nachrichtenfenster) */
export function canOpenTimeline(): boolean {
  return hosts > 0;
}

export function registerTimelineHost(): () => void {
  hosts++;
  return () => {
    hosts--;
  };
}

export function useTimelineDialog() {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
  );
}

/* ───────────── Intern/extern ───────────── */

const FREEMAIL = new Set<string>(FREEMAIL_DOMAINS);
export const domainOf = (address: string) => address.slice(address.lastIndexOf('@') + 1).toLowerCase();

/**
 * Eigene Adressen bzw. Domains (Konten, Profil): Teilnehmer damit gelten als intern. Freemail-Domains
 * zählen nicht als eigene Domain – sonst wären alle Gmail-Nutzer „Kollegen“.
 */
export function ownMatcher(ownAddresses: string[]) {
  const addresses = new Set(ownAddresses.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const domains = new Set([...addresses].map(domainOf).filter((d) => d && !FREEMAIL.has(d)));
  return (address: string) => {
    const a = address.trim().toLowerCase();
    return addresses.has(a) || domains.has(domainOf(a));
  };
}
