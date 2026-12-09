import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { AiStatus } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { useAccountMap, useSettings, useUpdateSettings } from '@/lib/queries';
import { Button, Checkbox, Field, Input, Select, Spinner } from '@/components/ui';
import { AI_LANGUAGES } from './InstructionDialog';
import { groupModels, modelLabel } from './models';
import { SourceIcon, useKnowledgeSources } from './sources';
import { AiServerSettings } from './AiServerSettings';
import { calKeyOf, useCalendars } from '@/features/calendar/api';
import { CalendarPicker } from '@/features/calendar/CalendarPicker';

/** Einstellungsseite "KI-Assistent" */
export function AiSettings() {
  const { settings } = useSettings();
  const update = useUpdateSettings();
  const { data: status, isLoading, error, refetch, isFetching } = useQuery({
    queryKey: ['ai', 'status'],
    queryFn: () => api<AiStatus>('/ai/status'),
    staleTime: 60_000,
  });
  const knowledge = useKnowledgeSources();
  const replySources = settings.ai.replySources ?? [];
  const accounts = useAccountMap();
  const calendars = useCalendars().data?.calendars ?? [];
  const [pickingCalendars, setPickingCalendars] = useState(false);
  const briefingHidden = settings.ai.briefingHiddenCalendars ?? [];
  const briefingCalCount = calendars.filter((c) => !briefingHidden.includes(calKeyOf(c))).length;

  const save = (patch: Partial<typeof settings.ai>) =>
    update.mutate({ ai: { ...settings.ai, ...patch } }, { onSuccess: () => toast.success('Gespeichert'), onError: (e) => toast.error(errorMessage(e)) });

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h2 className="text-lg font-semibold">KI-Assistent</h2>
        <p className="text-sm text-muted">
          Formulieren, Umschreiben, Übersetzen und Zusammenfassen mit einem lokalen Sprachmodell (Ollama). Inhalte verlassen den eigenen Server nicht.
        </p>
      </div>

      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-sm font-medium">Verbindung</div>
          <Button size="sm" variant="ghost" icon={<RefreshCw className={isFetching ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />} onClick={() => void refetch()}>
            Prüfen
          </Button>
        </div>
        {isLoading ? (
          <Spinner />
        ) : error ? (
          <div className="text-sm text-danger">{errorMessage(error)}</div>
        ) : status ? (
          <div className="space-y-1 text-sm">
            <div className="flex items-center gap-2">
              {status.reachable ? <CheckCircle2 className="h-4 w-4 text-success" /> : <XCircle className="h-4 w-4 text-danger" />}
              {!status.enabled ? 'KI ist serverseitig deaktiviert' : status.reachable ? 'Erreichbar' : 'Nicht erreichbar'}
            </div>
            {status.server && status.server.id !== 'default' && <div className="text-muted">Mein KI-Server: {status.server.name}</div>}
            {status.baseUrl && <div className="text-muted">Server: {status.baseUrl}</div>}
            {status.model && <div className="text-muted">Standardmodell: {status.model}</div>}
            {status.error && <div className="text-danger">{status.error}</div>}
          </div>
        ) : null}
      </div>

      <AiServerSettings />

      <Field
        label="Modell"
        hint={
          (status?.server && status.server.id !== 'default' ? `Auf deinem KI-Server „${status.server.name}“. ` : '') +
          (status?.restricted ? 'Zur Auswahl stehen die von der Administration freigegebenen Modelle.' : 'Server-Standard = vom Administrator festgelegtes Modell')
        }
      >
        <Select value={settings.ai.model ?? ''} onChange={(e) => save({ model: e.target.value || null })}>
          <option value="">Server-Standard{status?.serverModel ? ` (${status.serverModel})` : ''}</option>
          {groupModels(status?.modelDetails ?? (status?.models ?? []).map((name) => ({ name }))).map((g) =>
            g.family ? (
              <optgroup key={g.family} label={g.family}>
                {g.models.map((m) => (
                  <option key={m.name} value={m.name}>
                    {modelLabel(m)}
                  </option>
                ))}
              </optgroup>
            ) : (
              g.models.map((m) => (
                <option key={m.name} value={m.name}>
                  {modelLabel(m)}
                </option>
              ))
            ),
          )}
          {settings.ai.model && !status?.models.includes(settings.ai.model) && (
            <option value={settings.ai.model}>
              {settings.ai.model} ({status?.restricted ? 'nicht freigegeben' : 'nicht mehr verfügbar'} – es gilt der Server-Standard)
            </option>
          )}
        </Select>
      </Field>

      <Field label="KI-Chats aufbewahren" hint="Gespeicherte Chats (inkl. darin zitierter Mailinhalte) werden so lange nach der letzten Nachricht gelöscht.">
        <Select value={String(settings.ai.chatRetentionDays ?? 90)} onChange={(e) => save({ chatRetentionDays: Number(e.target.value) })}>
          <option value="7">7 Tage</option>
          <option value="30">30 Tage</option>
          <option value="90">90 Tage</option>
          <option value="365">1 Jahr</option>
          <option value="0">Unbegrenzt</option>
        </Select>
      </Field>

      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="text-sm font-medium">Antwortvorschläge</div>
        <p className="mb-3 text-xs text-muted">
          Vorgaben für „Antwort vorschlagen“ – im Dialog lässt sich das je Antwort ändern. Passende Inhalte werden gesucht, gekürzt mitgegeben und unter dem Vorschlag als Quellen angezeigt.
        </p>
        <div className="flex flex-col gap-2">
          <Checkbox
            checked={settings.ai.replyPastReplies ?? true}
            onChange={(v) => save({ replyPastReplies: v })}
            label="Frühere eigene Antworten an denselben Absender bzw. zu ähnlichen Themen einbeziehen (Gesendet-Ordner)"
          />
          {/* Interne Quellen (Team-Chat) sind keine Vorgabe – nur im Dialog je Antwort wählbar */}
          {(knowledge.data ?? []).filter((k) => !k.internal).map((k) => (
            <Checkbox
              key={k.id}
              checked={replySources.includes(k.id)}
              onChange={(on) => save({ replySources: on ? [...new Set([...replySources, k.id])] : replySources.filter((x) => x !== k.id) })}
              label={
                <span className="inline-flex items-center gap-1.5" title={k.description}>
                  <SourceIcon icon={k.icon} className="h-3.5 w-3.5 text-muted" />
                  {k.name} durchsuchen
                </span>
              }
            />
          ))}
        </div>
      </div>

      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="text-sm font-medium">Besprechungs-Briefings</div>
        <p className="mb-3 text-xs text-muted">
          Vor Terminen mit externen Teilnehmenden fasst die KI zusammen, was es zu ihnen gibt: Mails, Chats, Notizen,
          Aufgaben, Anrufe, Dokumente und frühere Termine. Das Briefing liegt beim Termin bereit, lässt sich dort aktualisieren und im KI-Chat befragen.
        </p>
        <div className="flex flex-col gap-3">
          <Checkbox
            checked={settings.ai.briefingAuto ?? true}
            onChange={(v) => save({ briefingAuto: v })}
            label="Briefing etwa eine Stunde vor Beginn automatisch erstellen"
          />
          <Field label="Erinnern" hint="Meldung mit Link zum Briefing (bzw. „Mit KI vorbereiten“) – auch als Push, wenn Tellr nicht offen ist.">
            <Select value={String(settings.ai.briefingRemindMinutes ?? 15)} onChange={(e) => save({ briefingRemindMinutes: Number(e.target.value) })}>
              <option value="0">Nicht erinnern</option>
              <option value="5">5 Minuten vorher</option>
              <option value="10">10 Minuten vorher</option>
              <option value="15">15 Minuten vorher</option>
              <option value="30">30 Minuten vorher</option>
            </Select>
          </Field>
          {calendars.length > 0 && (
            <Field label="Kalender" hint="Automatisches Briefing und Erinnerung nur für Termine aus diesen Kalendern. Von Hand lässt sich jeder Termin vorbereiten.">
              <div className="flex items-center gap-3">
                <span className={briefingCalCount ? 'text-sm' : 'text-sm text-warning'}>
                  {briefingCalCount === calendars.length ? 'Alle Kalender' : `${briefingCalCount} von ${calendars.length} Kalendern`}
                </span>
                <Button size="sm" onClick={() => setPickingCalendars(true)}>
                  Auswählen …
                </Button>
              </div>
            </Field>
          )}
        </div>
        <CalendarPicker
          open={pickingCalendars}
          onClose={() => setPickingCalendars(false)}
          calendars={calendars}
          accounts={accounts}
          title="Kalender für Briefings"
          description="Für Termine aus welchen Kalendern soll die KI automatisch ein Briefing erstellen und daran erinnern? Neue Kalender sind automatisch dabei."
          emptyHint="Ohne ausgewählten Kalender gibt es keine automatischen Briefings und keine Erinnerungen mehr."
          hidden={briefingHidden}
          toPatch={(next) => ({ ai: { ...settings.ai, briefingHiddenCalendars: next } })}
          onSaved={() => toast.success('Gespeichert')}
        />
      </div>

      <Field label="Standardsprache für Entwürfe und Zusammenfassungen">
        <Input
          list="tellr-ai-langs-settings"
          defaultValue={settings.ai.defaultLanguage}
          onBlur={(e) => e.target.value.trim() && e.target.value !== settings.ai.defaultLanguage && save({ defaultLanguage: e.target.value.trim() })}
        />
        <datalist id="tellr-ai-langs-settings">
          {AI_LANGUAGES.map((l) => (
            <option key={l} value={l} />
          ))}
        </datalist>
      </Field>
    </div>
  );
}
