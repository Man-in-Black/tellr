/** API und Hilfen der Fernwartung (AnyDesk). */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { RemoteDevice, RemoteDeviceInput, RemoteSession, RemoteSessionStart } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';

export const rk = {
  all: ['remote'] as const,
  devices: (domain: string, email?: string) => ['remote', 'devices', domain, email ?? ''] as const,
  sessions: (domain: string) => ['remote', 'sessions', domain] as const,
  active: ['remote', 'active'] as const,
};

export function useDevices(domain: string, opts: { email?: string; enabled?: boolean } = {}) {
  return useQuery({
    queryKey: rk.devices(domain, opts.email),
    queryFn: ({ signal }) => api<RemoteDevice[]>('/remote/devices', { query: { domain, email: opts.email }, signal }),
    enabled: opts.enabled ?? true,
    staleTime: 60_000,
    retry: false,
  });
}

export function useSessions(domain: string) {
  return useQuery({
    queryKey: rk.sessions(domain),
    queryFn: ({ signal }) => api<RemoteSession[]>('/remote/sessions', { query: { domain, limit: 5 }, signal }),
    staleTime: 30_000,
  });
}

export function useActiveSession(enabled = true) {
  return useQuery({
    queryKey: rk.active,
    queryFn: () => api<RemoteSession | null>('/remote/sessions/active'),
    enabled,
    refetchInterval: 5 * 60_000,
    staleTime: 30_000,
  });
}

/** Programm-Adresse (anydesk:…) öffnen – über einen Link, damit Browser und Tellr Desktop sie ans System geben */
function launch(url: string) {
  const a = document.createElement('a');
  a.href = url;
  a.rel = 'noopener';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function useRemoteActions() {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: rk.all });
    void qc.invalidateQueries({ queryKey: ['timeline'] });
  };
  return {
    /** Sitzung beginnen und AnyDesk öffnen */
    async connect(device: RemoteDevice, companyName?: string | null) {
      try {
        const r = await api<RemoteSessionStart>('/remote/sessions', { method: 'POST', body: { deviceId: device.id, companyName: companyName ?? null } });
        launch(r.url);
        qc.setQueryData(rk.active, r.session);
        refresh();
        toast.success(`AnyDesk verbindet mit ${device.label}`, { description: 'Die Sitzung läuft – beende sie unten in der Leiste, wenn du fertig bist.' });
      } catch (e) {
        toast.error(errorMessage(e));
      }
    },
    async end(session: RemoteSession) {
      const s = await api<RemoteSession>(`/remote/sessions/${encodeURIComponent(session.id)}/end`, { method: 'POST' });
      qc.setQueryData(rk.active, null);
      refresh();
      return s;
    },
    async saveDevice(input: RemoteDeviceInput, id?: string) {
      const d = await api<RemoteDevice>(id ? `/remote/devices/${encodeURIComponent(id)}` : '/remote/devices', { method: id ? 'PUT' : 'POST', body: input });
      refresh();
      return d;
    },
    async deleteDevice(id: string) {
      await api(`/remote/devices/${encodeURIComponent(id)}`, { method: 'DELETE' });
      refresh();
    },
  };
}

/** Dauer in Minuten bzw. Stunden:Minuten */
export function formatDuration(fromIso: string, toIso: string | null, now = Date.now()): string {
  const ms = (toIso ? Date.parse(toIso) : now) - Date.parse(fromIso);
  const min = Math.max(0, Math.round(ms / 60_000));
  return min >= 60 ? `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')} h` : `${min} min`;
}
