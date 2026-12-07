/** Persönliche Einstellungen der Zeiterfassung (Einstellungen → Zeiterfassung) */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Clock, Timer } from 'lucide-react';
import type { TtSettings } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Button, Card, Input, PageHeader, Select } from '@/components/ui';
import { ttk, useTtSettings } from './api';
import { DayCloseSettingsCard } from './DayCloseSettings';

/** Einstellungsseite „Zeiterfassung“: Rundung, Status-Schlagworte und Tagesabschluss */
export function TimetrackSettingsSection() {
  return (
    <div className="space-y-5">
      <PageHeader icon={<Timer />} title="Zeiterfassung" description="Rundung, Status-Schlagworte und Tagesabschluss" />
      <RoundingCard />
      <QuickTagsCard />
      <DayCloseSettingsCard />
    </div>
  );
}

/** Status-Schlagworte (Haken „gebucht“ und Menü an jedem Eintrag) */
function QuickTagsCard() {
  const qc = useQueryClient();
  const { data } = useTtSettings();
  const [text, setText] = useState<string | null>(null);
  const value = text ?? (data?.quickTags ?? []).join(', ');
  const save = useMutation({
    mutationFn: (quickTags: string[]) => api<TtSettings>('/timetrack/settings', { method: 'PUT', body: { quickTags } }),
    onSuccess: (s) => {
      qc.setQueryData(ttk.settings, s);
      setText(null);
      toast.success('Gespeichert');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const list = [...new Set(value.split(',').map((t) => t.trim()).filter(Boolean))];
  return (
    <Card
      title="Status-Schlagworte"
      icon={<CheckCircle2 />}
      description="Lassen sich in der Übersicht direkt an jedem Eintrag abhaken. Das erste ist der Haken neben der Dauer (z. B. „gebucht“), die übrigen stehen im Schlagwort-Menü."
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(list.slice(0, 8));
        }}
      >
        <Input
          value={value}
          onChange={(e) => setText(e.target.value)}
          placeholder="gebucht, Rechnung, fakturiert"
          className="min-w-[16rem] flex-1"
          aria-label="Status-Schlagworte"
          disabled={data?.quickTagsLocked}
        />
        {!data?.quickTagsLocked && (
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!data || text === null}>
            Speichern
          </Button>
        )}
      </form>
      <p className="mt-2 text-xs text-muted">
        {data?.quickTagsLocked ? 'Vom Administrator für alle festgelegt.' : 'Durch Komma getrennt, höchstens 8. Reihenfolge zählt: das erste wird zum Haken.'}
      </p>
    </Card>
  );
}

const ROUND_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Nicht runden (minutengenau)' },
  { value: 5, label: 'Auf 5 Minuten aufrunden' },
  { value: 10, label: 'Auf 10 Minuten aufrunden' },
  { value: 15, label: 'Auf 15 Minuten aufrunden' },
  { value: 30, label: 'Auf 30 Minuten aufrunden' },
  { value: 60, label: 'Auf volle Stunden aufrunden' },
];

export const ROUND_START_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Nicht abrunden (sekundengenau)' },
  { value: 5, label: 'Auf 5 Minuten abrunden' },
  { value: 10, label: 'Auf 10 Minuten abrunden' },
  { value: 15, label: 'Auf 15 Minuten abrunden' },
];

function RoundingCard() {
  const qc = useQueryClient();
  const { data } = useTtSettings();
  const save = useMutation({
    mutationFn: (body: { roundUp?: number; roundStart?: number }) => api<TtSettings>('/timetrack/settings', { method: 'PUT', body }),
    onSuccess: (s) => {
      qc.setQueryData(ttk.settings, s);
      toast.success('Gespeichert');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const value = data?.roundUp ?? 15;
  const start = data?.roundStart ?? 5;
  const locked = !data || save.isPending || data.roundUpLocked;
  return (
    <Card title="Rundung" icon={<Clock />} description="Gilt beim Starten und Stoppen eines Timers und beim Speichern eines Eintrags. Früher übernommene Zeiten bleiben, wie sie sind, bis du sie bearbeitest.">
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="w-28 text-sm text-muted">Dauer</span>
          <Select value={String(value)} onChange={(e) => save.mutate({ roundUp: Number(e.target.value) })} className="w-72 max-w-full" disabled={locked} aria-label="Rundung der Dauer">
            {ROUND_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {value > 0 && !data?.roundUpLocked && (
            <span className="text-xs text-muted">
              Beispiel: 6 min → {value} min, {value + 2} min → {value * 2} min
            </span>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span className="w-28 text-sm text-muted">Start</span>
          <Select value={String(start)} onChange={(e) => save.mutate({ roundStart: Number(e.target.value) })} className="w-72 max-w-full" disabled={locked} aria-label="Rundung des Starts">
            {ROUND_START_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
          {start > 0 && !data?.roundUpLocked && <span className="text-xs text-muted">Beispiel: Start um 13:59 → 13:{String(60 - start).padStart(2, '0')}</span>}
        </div>
        {data?.roundUpLocked && <span className="text-xs text-muted">Vom Administrator für alle festgelegt.</span>}
      </div>
    </Card>
  );
}
