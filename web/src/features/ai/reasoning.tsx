/**
 * Denkmodus der KI-Server und Verbrauchsstatistik (Admin → KI-Server, Dienste & Anmeldung).
 */
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gauge } from 'lucide-react';
import type { AiReasoningMode, AiTask, AiUsageView } from '@tellr/shared';
import { api } from '@/lib/api';
import { Card, Select, Skeleton, Table, Td, Th } from '@/components/ui';

export const REASONING_OPTIONS: { value: AiReasoningMode; label: string }[] = [
  { value: 'auto', label: 'Automatisch (empfohlen)' },
  { value: 'low', label: 'Immer wenig denken' },
  { value: 'off', label: 'Nie denken' },
  { value: 'server', label: 'Wie vom Server vorgegeben' },
];

export const REASONING_HINT =
  'Denkmodelle (z. B. Kolibri, Qwen3, gpt-oss) „denken“ vor der Antwort – das kostet Zeit und wird als Ausgabe abgerechnet. ' +
  'Automatisch: Einordnungen und Suchanfragen ohne Denken, Texte mit wenig Denken. Kennt der Server die Einstellung nicht, fragt Tellr ohne sie.';

export const reasoningLabel = (m: AiReasoningMode) => REASONING_OPTIONS.find((o) => o.value === m)?.label ?? m;

const TASK_LABELS: Record<AiTask, string> = {
  triage: 'E-Mail-Triage',
  search: 'Chat: Postfachsuche',
  'knowledge-search': 'Chat: Wissenssuche',
  'reply-search': 'Antwort: Wissenssuche',
  summary: 'Besprechung: Zusammenfassung',
  action: 'Schreibhilfe',
  chat: 'Chat',
  briefing: 'Termin-Briefing',
};

const fmt = (n: number) => n.toLocaleString('de-DE');

/** Token-Verbrauch je Funktion (nur Zahlen, keine Inhalte) */
export function AiUsageCard() {
  const [days, setDays] = useState(30);
  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'ai-usage', days],
    queryFn: () => api<AiUsageView>(`/ai/admin/usage?days=${days}`),
    staleTime: 30_000,
  });
  const rows = data?.rows ?? [];
  const sum = rows.reduce(
    (a, r) => ({ calls: a.calls + r.calls, prompt: a.prompt + r.promptTokens, cached: a.cached + r.cachedTokens, out: a.out + r.completionTokens, think: a.think + r.reasoningTokens }),
    { calls: 0, prompt: 0, cached: 0, out: 0, think: 0 },
  );

  return (
    <Card
      title="Verbrauch"
      icon={<Gauge />}
      description="Tokens je Funktion, soweit der KI-Server sie meldet (OpenAI-kompatibel nur außerhalb des Denkmodus „Wie vom Server vorgegeben“)."
      actions={
        <Select className="w-36" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Zeitraum">
          <option value={1}>Heute</option>
          <option value={7}>7 Tage</option>
          <option value={30}>30 Tage</option>
          <option value={90}>90 Tage</option>
        </Select>
      }
    >
      {isLoading ? (
        <Skeleton className="h-24 w-full" />
      ) : !rows.length ? (
        <p className="text-sm text-muted">Noch keine Daten in diesem Zeitraum.</p>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Funktion</Th>
              <Th className="hidden md:table-cell">Server / Modell</Th>
              <Th className="text-right">Aufrufe</Th>
              <Th className="text-right">Eingabe</Th>
              <Th className="hidden text-right sm:table-cell">davon Cache</Th>
              <Th className="text-right">Ausgabe</Th>
              <Th className="hidden text-right sm:table-cell">davon Denken</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.task}|${r.serverId}|${r.model}`}>
                <Td>{TASK_LABELS[r.task] ?? r.task}</Td>
                <Td className="hidden text-muted md:table-cell">
                  {r.serverName} · {r.model}
                </Td>
                <Td className="text-right tabular-nums">{fmt(r.calls)}</Td>
                <Td className="text-right tabular-nums">{fmt(r.promptTokens)}</Td>
                <Td className="hidden text-right tabular-nums text-muted sm:table-cell">{fmt(r.cachedTokens)}</Td>
                <Td className="text-right tabular-nums">{fmt(r.completionTokens)}</Td>
                <Td className="hidden text-right tabular-nums text-muted sm:table-cell">{fmt(r.reasoningTokens)}</Td>
              </tr>
            ))}
            <tr className="font-medium">
              <Td>Summe</Td>
              <Td className="hidden md:table-cell" />
              <Td className="text-right tabular-nums">{fmt(sum.calls)}</Td>
              <Td className="text-right tabular-nums">{fmt(sum.prompt)}</Td>
              <Td className="hidden text-right tabular-nums sm:table-cell">{fmt(sum.cached)}</Td>
              <Td className="text-right tabular-nums">{fmt(sum.out)}</Td>
              <Td className="hidden text-right tabular-nums sm:table-cell">{fmt(sum.think)}</Td>
            </tr>
          </tbody>
        </Table>
      )}
    </Card>
  );
}
