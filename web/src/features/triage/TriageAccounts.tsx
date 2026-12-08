/**
 * Einstellungen → KI-Triage → Postfächer: je Postfach einordnen ja/nein, KI-Server (aus den Einstellungen des
 * KI-Assistenten) und das Modell, mit dem eingeordnet wird – „Automatisch“ oder ein eigenes für die Triage.
 */
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, Server } from 'lucide-react';
import type { TriageAccountInfo, TriageSettings } from '@tellr/shared';
import { Checkbox, Select, Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';
import { fetchTriageAccounts, triageKeys } from './api';

const SOURCE_LABEL: Record<NonNullable<TriageAccountInfo['source']>, string> = {
  account: 'eigene Wahl für dieses Postfach',
  triage: 'Triage-Modell von oben',
  assistant: 'wie beim KI-Assistenten',
};

function AccountRow({ a, triage, save }: { a: TriageAccountInfo; triage: TriageSettings; save: (patch: Partial<TriageSettings>) => void }) {
  const own = triage.accountModels[a.id] ?? '';
  const setModel = (model: string) => {
    const next = { ...triage.accountModels };
    if (model) next[a.id] = model;
    else delete next[a.id];
    save({ accountModels: next });
  };
  const toggle = (on: boolean) => save({ excludedAccounts: on ? triage.excludedAccounts.filter((id) => id !== a.id) : [...triage.excludedAccounts, a.id] });

  return (
    <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 px-4 py-3 @lg:grid-cols-[auto_minmax(0,1fr)_15rem] @lg:items-center">
      <Checkbox
        checked={!a.excluded}
        onChange={toggle}
        className="mt-0.5 self-start @lg:mt-0 @lg:self-center"
        label={<span className="sr-only">{a.name} einordnen</span>}
      />
      <div className={cn('min-w-0', a.excluded && 'opacity-60')}>
        <div className="truncate text-sm font-medium" title={a.name}>
          {a.name}
        </div>
        <div className="truncate text-xs text-muted" title={a.email}>
          {a.email}
        </div>
        {a.server ? (
          <div className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <Server className="h-3 w-3 shrink-0" />
            <span className="truncate">
              {a.server.name} · {a.server.backend === 'openai' ? 'OpenAI-kompatibel' : 'Ollama'}
            </span>
          </div>
        ) : null}
        {a.error && (
          <div className="mt-1 flex items-start gap-1.5 text-xs text-danger">
            <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
            <span>
              {a.error}{' '}
              <Link to="/settings/ai" className="underline">
                KI-Server wählen
              </Link>
            </span>
          </div>
        )}
      </div>
      <div className={cn('col-start-2 min-w-0 @lg:col-start-3', a.excluded && 'opacity-60')}>
        <Select value={own} disabled={a.excluded || !a.server} aria-label={`Modell für ${a.name}`} onChange={(e) => setModel(e.target.value)}>
          <option value="">Automatisch{a.defaultModel ? ` (${a.defaultModel})` : ''}</option>
          {a.models.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          {own && !a.models.includes(own) && <option value={own}>{own} (nicht verfügbar)</option>}
        </Select>
        {!a.excluded && a.model && a.source && (
          <div className="mt-1 truncate text-xs text-muted" title={`Eingeordnet mit ${a.model} – ${SOURCE_LABEL[a.source]}`}>
            {a.source === 'account' ? `Eingeordnet mit ${a.model}` : SOURCE_LABEL[a.source]}
          </div>
        )}
        {own && !a.models.includes(own) && a.model && <div className="mt-1 text-xs text-warning">Nicht auf diesem Server – es gilt {a.model}</div>}
      </div>
    </div>
  );
}

export function TriageAccounts({ triage, save }: { triage: TriageSettings; save: (patch: Partial<TriageSettings>) => void }) {
  // Nach jeder Änderung neu laden (Modell und Herkunft hängen von den Einstellungen ab)
  const key = JSON.stringify([triage.model, triage.accountModels, triage.excludedAccounts]);
  const { data, isLoading } = useQuery({ queryKey: [...triageKeys.accounts, key], queryFn: fetchTriageAccounts, staleTime: 30_000, placeholderData: (prev) => prev });

  if (isLoading && !data) return <Skeleton className="h-32 w-full rounded-lg" />;
  if (!data?.length) return null;
  return (
    <div>
      <div className="mb-1.5 text-sm font-medium">Postfächer</div>
      <div className="@container divide-y divide-border rounded-lg border border-border bg-surface">
        {data.map((a) => (
          <AccountRow key={a.id} a={a} triage={triage} save={save} />
        ))}
      </div>
      <p className="mt-1.5 text-xs text-muted">
        Abgewählte Postfächer werden nicht automatisch eingeordnet. Den KI-Server eines Postfachs legst du unter{' '}
        <Link to="/settings/ai" className="text-primary hover:underline">
          KI-Assistent
        </Link>{' '}
        fest; hier lässt sich für die Einordnung ein eigenes Modell auf diesem Server wählen.
      </p>
    </div>
  );
}
