/**
 * Mehrere Instanzen je Dienst (Paperless, Mail-Archiver, BookStack): Konfiguration des Benutzers, gewählte Instanz
 * und Admin-Zugriffe. Die gewählte Instanz liegt je Dienst in localStorage und wird an alle Anfragen als
 * `?instance=…` gehängt (siehe serviceApi/serviceUrl).
 */
import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { InstanceService, ServiceAdminConfig, ServicePrincipals, ServiceUserConfig, ServiceUserInstance } from '@tellr/shared';
import { api, apiUrl, type ApiOptions } from '@/lib/api';

/** URL-Präfix der Module */
export const SERVICE_PATH: Record<InstanceService, string> = { paperless: '/paperless', mailarchiver: '/mailarchiver', bookstack: '/bookstack', zammad: '/zammad', checkmk: '/checkmk' };

/* ───────────────────────────── Gewählte Instanz ───────────────────────────── */

/** Dienste mit Instanzwahl: Paperless, Mail-Archiver, BookStack und 3CX */
export type InstanceKey = InstanceService | 'threecx';

const storageKey = (s: InstanceKey) => `tellr.${s}.instance`;
const current: Partial<Record<InstanceKey, string | null>> = {};
const listeners = new Set<() => void>();

export function getInstance(s: InstanceKey): string | null {
  if (!(s in current)) {
    try {
      current[s] = localStorage.getItem(storageKey(s));
    } catch {
      current[s] = null;
    }
  }
  return current[s] ?? null;
}

export function setInstance(s: InstanceKey, id: string | null) {
  if (getInstance(s) === id) return;
  current[s] = id;
  try {
    if (id) localStorage.setItem(storageKey(s), id);
    else localStorage.removeItem(storageKey(s));
  } catch {
    /* ohne Speicher: nur für diese Sitzung */
  }
  listeners.forEach((l) => l());
}

/** Gewählte Instanz (reaktiv) – Teil der Query-Keys, damit ein Wechsel neu lädt */
export function useInstanceId(s: InstanceKey): string | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => getInstance(s),
  );
}

/** Gespeicherte Auswahl gegen die Konfiguration prüfen: unbekannt/nicht eingerichtet → Standardinstanz */
function syncInstance(s: InstanceService, cfg: ServiceUserConfig) {
  const id = getInstance(s);
  if (!cfg.instances.some((i) => i.id === id && i.configured)) setInstance(s, cfg.defaultInstanceId);
}

/** Anfrage an den Dienst mit der gewählten Instanz */
export function serviceApi<T = unknown>(s: InstanceService, path: string, opts: ApiOptions = {}): Promise<T> {
  const instance = getInstance(s);
  return api<T>(path, instance ? { ...opts, query: { ...opts.query, instance } } : opts);
}

/** Adresse (Vorschau, Download) mit der gewählten Instanz */
export function serviceUrl(s: InstanceService, path: string, query?: Record<string, string | number | undefined>): string {
  const instance = getInstance(s);
  return apiUrl(path, instance ? { ...query, instance } : query);
}

/* ───────────────────────────── Konfiguration ───────────────────────────── */

export const serviceKeys = {
  config: (s: InstanceService) => [s, 'config'] as const,
  adminConfig: (s: InstanceService) => [s, 'admin-config'] as const,
  principals: (s: InstanceService) => [s, 'principals'] as const,
};

export interface ServiceConfigView extends ServiceUserConfig {
  /** Mindestens eine Instanz eingerichtet */
  configured: boolean;
  /** Eingerichtete Instanzen (Auswahl) */
  ready: ServiceUserInstance[];
  /** Gewählte Instanz */
  active: ServiceUserInstance | null;
  /** Adresse der gewählten Instanz (Links in die Oberfläche des Dienstes) */
  baseUrl: string | null;
}

export function useServiceConfig(s: InstanceService) {
  const instanceId = useInstanceId(s);
  return useQuery({
    queryKey: serviceKeys.config(s),
    queryFn: async () => {
      const cfg = await api<ServiceUserConfig>(`${SERVICE_PATH[s]}/me/config`);
      syncInstance(s, cfg);
      return cfg;
    },
    staleTime: 60_000,
    select: (cfg): ServiceConfigView => {
      const ready = cfg.instances.filter((i) => i.configured);
      const active = ready.find((i) => i.id === instanceId) ?? ready.find((i) => i.id === cfg.defaultInstanceId) ?? null;
      return { ...cfg, configured: ready.length > 0, ready, active, baseUrl: active?.baseUrl ?? null };
    },
  });
}

export function useServiceAdminConfig(s: InstanceService) {
  return useQuery({ queryKey: serviceKeys.adminConfig(s), queryFn: () => api<ServiceAdminConfig>(`${SERVICE_PATH[s]}/admin/config`) });
}

export function useServicePrincipals(s: InstanceService, enabled = true) {
  return useQuery({ queryKey: serviceKeys.principals(s), queryFn: () => api<ServicePrincipals>(`${SERVICE_PATH[s]}/admin/principals`), enabled, staleTime: 60_000 });
}
