/**
 * Einstellungen → KI-Assistent: eigener KI-Server und abweichende KI-Server je Postfach. Erscheint nur, wenn die
 * Administration weitere KI-Server freigegeben hat (oder ein Postfach noch auf einen nicht mehr verfügbaren zeigt).
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AlertTriangle, Server } from 'lucide-react';
import { AI_DEFAULT_SERVER, type AiServerChoice, type AiServerInfo, type AiStatus } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { qk, useSettings, useUpdateSettings } from '@/lib/queries';
import { Field, Select, Skeleton } from '@/components/ui';

const serversKey = ['ai', 'servers'] as const;

function serverLabel(s: AiServerInfo): string {
  return `${s.name} (${s.backend === 'openai' ? 'OpenAI-kompatibel' : 'Ollama'})`;
}

/** Modelle eines Servers (für die Auswahl je Postfach) */
function useServerModels(serverId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['ai', 'status', 'server', serverId],
    queryFn: () => api<AiStatus>(`/ai/status?${new URLSearchParams({ server: serverId }).toString()}`),
    enabled,
    staleTime: 60_000,
  });
}

function AccountRow({ account, servers, userServer }: { account: AiServerChoice['accounts'][number]; servers: AiServerInfo[]; userServer: string }) {
  const qc = useQueryClient();
  const effective = account.effective;
  const known = servers.some((s) => s.id === effective);
  const models = useServerModels(effective, known);
  const own = servers.find((s) => s.id === userServer);

  const save = useMutation({
    mutationFn: (patch: { aiServer?: string | null; aiModel?: string | null }) =>
      api(`/accounts/${encodeURIComponent(account.id)}`, { method: 'PATCH', body: { settings: patch } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: serversKey });
      void qc.invalidateQueries({ queryKey: qk.accounts });
      void qc.invalidateQueries({ queryKey: ['ai', 'status'] });
      toast.success('Gespeichert');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  return (
    <div className="space-y-2 border-t border-border py-3 first:border-t-0">
      <div className="min-w-0">
        <span className="text-sm font-medium">{account.name}</span>
        {account.email && account.email !== account.name && <span className="ml-2 text-xs text-muted">{account.email}</span>}
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <Select
          value={account.server ?? ''}
          aria-label={`KI-Server für ${account.name}`}
          disabled={save.isPending}
          // Anderer Server → Modell zurücksetzen (es gibt es dort womöglich nicht)
          onChange={(e) => save.mutate({ aiServer: e.target.value || null, aiModel: null })}
        >
          <option value="">Wie mein KI-Server{own ? ` (${own.name})` : ''}</option>
          {servers.map((s) => (
            <option key={s.id} value={s.id}>
              {serverLabel(s)}
            </option>
          ))}
          {account.server && !servers.some((s) => s.id === account.server) && <option value={account.server}>Nicht mehr verfügbar – bitte anderen wählen</option>}
        </Select>
        <Select
          value={account.model ?? ''}
          aria-label={`Modell für ${account.name}`}
          disabled={save.isPending || !known}
          onChange={(e) => save.mutate({ aiModel: e.target.value || null })}
        >
          <option value="">Standardmodell{models.data?.model && !account.model ? ` (${models.data.model})` : ''}</option>
          {(models.data?.models ?? []).map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          {account.model && !(models.data?.models ?? []).includes(account.model) && <option value={account.model}>{account.model} (nicht verfügbar)</option>}
        </Select>
      </div>
      {!known && (
        <div className="flex items-center gap-1.5 text-xs text-danger">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
          Der KI-Server dieses Postfachs ist nicht verfügbar – KI-Funktionen für seine Inhalte sind gesperrt, bis ein anderer gewählt ist.
        </div>
      )}
    </div>
  );
}

export function AiServerSettings() {
  const { settings } = useSettings();
  const update = useUpdateSettings();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: serversKey, queryFn: () => api<AiServerChoice>('/ai/servers'), staleTime: 30_000 });

  if (isLoading) return <Skeleton className="h-24 w-full rounded-lg" />;
  if (!data) return null;
  const dangling = data.accounts.some((a) => a.server && !data.servers.some((s) => s.id === a.server)) || !data.servers.some((s) => s.id === data.userServer);
  // Nur der Standard-Server und nichts Abweichendes → nichts zu wählen
  if (data.servers.length < 2 && !dangling) return null;

  const saveServer = (server: string) =>
    update.mutate(
      // Anderer Server → eigenes Modell zurücksetzen (gilt für den eigenen Server)
      { ai: { ...settings.ai, server: server === AI_DEFAULT_SERVER ? null : server, model: null } },
      {
        onSuccess: () => {
          void qc.invalidateQueries({ queryKey: ['ai'] });
          toast.success('Gespeichert');
        },
        onError: (e) => toast.error(errorMessage(e)),
      },
    );

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="mb-1 flex items-center gap-2 text-sm font-medium">
        <Server className="h-4 w-4 text-muted" /> KI-Server
      </div>
      <p className="mb-3 text-xs text-muted">
        Die Administration stellt mehrere KI-Server bereit. Inhalte eines Postfachs (Mails, Termine, Aufgaben) gehen nur an den KI-Server, der für dieses Postfach gilt –
        auch bei Suche, Wochenrückblick und Briefing werden Postfächer anderer Server nicht einbezogen. Ist ein gewählter Server nicht erreichbar, wird nicht auf einen
        anderen ausgewichen.
      </p>
      <Field label="Mein KI-Server" hint="Für den KI-Chat ohne Mail, Aufnahmen und alle Postfächer ohne eigene Wahl.">
        <Select value={data.userServer} disabled={update.isPending} onChange={(e) => saveServer(e.target.value)}>
          {data.servers.map((s) => (
            <option key={s.id} value={s.id}>
              {serverLabel(s)}
            </option>
          ))}
          {!data.servers.some((s) => s.id === data.userServer) && <option value={data.userServer}>Nicht mehr verfügbar – bitte anderen wählen</option>}
        </Select>
      </Field>
      {data.accounts.length > 0 && (
        <div className="mt-4">
          <div className="mb-1 text-sm font-medium">Je Postfach</div>
          <p className="text-xs text-muted">KI-Server und Modell für Mails, Termine und Aufgaben des jeweiligen Kontos.</p>
          {data.accounts.map((a) => (
            <AccountRow key={a.id} account={a} servers={data.servers} userServer={data.userServer} />
          ))}
        </div>
      )}
    </div>
  );
}
