/**
 * API-Zugriffe und Hooks der 3CX-Anbindung. Bei mehreren Telefonanlagen gilt die gewählte (localStorage
 * `tellr.threecx.instance`, Auswahl im Bereich Telefon); Anfragen tragen sie als `?instance=…`.
 */
import { useCallback } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import type {
  ServicePrincipals,
  ThreeCxActiveCall,
  ThreeCxAdminConfig,
  ThreeCxAssignmentList,
  ThreeCxCallLog,
  ThreeCxCallResult,
  ThreeCxCallerMatch,
  ThreeCxColleagueList,
  ThreeCxContact,
  ThreeCxLine,
  ThreeCxMe,
} from '@tellr/shared';
import { api, errorMessage, type ApiOptions } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { getInstance, setInstance, useInstanceId } from '@/features/service-instances/api';

export const tk = {
  all: ['threecx'] as const,
  me: ['threecx', 'me'] as const,
  adminConfig: ['threecx', 'admin', 'config'] as const,
  principals: ['threecx', 'admin', 'principals'] as const,
  assignments: (instanceId: string | null) => ['threecx', 'admin', 'assignments', instanceId] as const,
  active: (instanceId: string | null) => ['threecx', 'active', instanceId] as const,
  log: (instanceId: string | null, days: number) => ['threecx', 'log', instanceId, days] as const,
  contacts: (instanceId: string | null, q: string) => ['threecx', 'contacts', instanceId, q] as const,
  colleagues: (instanceId: string | null) => ['threecx', 'colleagues', instanceId] as const,
  caller: (instanceId: string | null, number: string) => ['threecx', 'caller', instanceId, number] as const,
};

/* ───────────────────────────── Gewählte Anlage ───────────────────────────── */

/** Anfrage mit der gewählten Anlage (bzw. der angegebenen) */
export function threecxApi<T = unknown>(path: string, opts: ApiOptions = {}, instanceId?: string | null): Promise<T> {
  const instance = instanceId ?? getInstance('threecx');
  return api<T>(path, instance ? { ...opts, query: { ...opts.query, instance } } : opts);
}

/** Gespeicherte Auswahl gegen die eigenen Nebenstellen prüfen: unbekannt → erste Anlage */
function syncInstance(me: ThreeCxMe) {
  const id = getInstance('threecx');
  if (!me.lines.some((l) => l.instanceId === id)) setInstance('threecx', me.defaultInstanceId);
}

export function useThreeCxMe(enabled = true) {
  const feature = useFeature('threecx');
  return useQuery({
    queryKey: tk.me,
    queryFn: async () => {
      const me = await api<ThreeCxMe>('/threecx/me');
      syncInstance(me);
      return me;
    },
    enabled: feature && enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** Eigene Nebenstellen und die gewählte (Anrufe, Anrufliste, Kollegen) */
export function useThreeCxLine(enabled = true): {
  me: ThreeCxMe | undefined;
  lines: ThreeCxLine[];
  line: ThreeCxLine | null;
  instanceId: string | null;
  isLoading: boolean;
  refetch: () => unknown;
  isFetching: boolean;
} {
  const q = useThreeCxMe(enabled);
  const selected = useInstanceId('threecx');
  const lines = q.data?.lines ?? [];
  const line = lines.find((l) => l.instanceId === selected) ?? lines[0] ?? null;
  return { me: q.data, lines, line, instanceId: line?.instanceId ?? null, isLoading: q.isLoading, refetch: q.refetch, isFetching: q.isFetching };
}

/* ───────────────────────────── Bereich „Telefon“ ───────────────────────────── */

/** Alle Kontakte zu einer Rufnummer (für Gespräche ohne Meldung der Anlage, z. B. ausgehende) */
export function useCallerMatches(number: string | null, instanceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: tk.caller(instanceId, number ?? ''),
    queryFn: () => threecxApi<ThreeCxCallerMatch[]>('/threecx/caller', { query: { number: number! } }, instanceId),
    enabled: enabled && !!number,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Laufende Gespräche: alle 3 s, solange die Seite sichtbar ist */
export function useActiveCalls(instanceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: tk.active(instanceId),
    queryFn: () => threecxApi<ThreeCxActiveCall[]>('/threecx/calls/active', {}, instanceId),
    enabled,
    refetchInterval: 3000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

export function useCallLog(instanceId: string | null, days: number, enabled: boolean) {
  return useQuery({
    queryKey: tk.log(instanceId, days),
    queryFn: () => threecxApi<ThreeCxCallLog>('/threecx/calls/log', { query: { days } }, instanceId),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function useThreeCxContacts(instanceId: string | null, q: string, enabled: boolean) {
  return useQuery({
    queryKey: tk.contacts(instanceId, q),
    queryFn: () => threecxApi<ThreeCxContact[]>('/threecx/contacts', { query: { q: q || undefined } }, instanceId),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: false,
  });
}

export function useColleagues(instanceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: tk.colleagues(instanceId),
    queryFn: () => threecxApi<ThreeCxColleagueList>('/threecx/colleagues', {}, instanceId),
    enabled,
    refetchInterval: 20_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/* ───────────────────────────── Administration ───────────────────────────── */

export function useThreeCxAdminConfig() {
  return useQuery({ queryKey: tk.adminConfig, queryFn: () => api<ThreeCxAdminConfig>('/threecx/admin/config') });
}

export function useThreeCxPrincipals(enabled: boolean) {
  return useQuery({ queryKey: tk.principals, queryFn: () => api<ServicePrincipals>('/threecx/admin/principals'), enabled, staleTime: 60_000 });
}

export function useThreeCxAssignments(instanceId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: tk.assignments(instanceId),
    queryFn: () => api<ThreeCxAssignmentList>('/threecx/admin/assignments', { query: { instance: instanceId ?? undefined } }),
    enabled: enabled && !!instanceId,
    retry: false,
  });
}

/* ───────────────────────────── Anrufen ───────────────────────────── */

/** Anruf über 3CX starten (gewählte bzw. angegebene Anlage); true bei Erfolg */
export async function callViaThreeCx(number: string, instanceId?: string | null): Promise<boolean> {
  const id = toast.loading(`Rufe ${number} an …`);
  try {
    const r = await threecxApi<ThreeCxCallResult>('/threecx/call', { method: 'POST', body: { number } }, instanceId);
    toast.success(r.message, { id, description: 'Je nach Gerät klingelt zuerst dein Telefon – abheben, dann wird verbunden.' });
    return true;
  } catch (err) {
    toast.error(errorMessage(err), { id });
    return false;
  }
}

/**
 * Click-to-Call: `ready` ist true, wenn die Anbindung aktiv und dem Benutzer mindestens eine Nebenstelle
 * zugeordnet ist (Anruf über die gewählte Anlage). Sonst bleibt es beim normalen tel:-Link.
 */
export function useClickToCall(): { ready: boolean; extension: string | null; call: (number: string) => void } {
  const { me, line } = useThreeCxLine();
  const ready = !!me?.enabled && !!line;
  const call = useCallback((number: string) => void callViaThreeCx(number), []);
  return { ready, extension: line?.extension ?? null, call };
}
