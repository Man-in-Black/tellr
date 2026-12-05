/** Einstellungen zum Tagesabschluss: Kernzeit, gesendete Mails als Vorschläge, „Zeit buchen?“ nach Terminende */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ClipboardCheck } from 'lucide-react';
import { errorMessage } from '@/lib/api';
import { Card, Input, Switch } from '@/components/ui';
import { useDayCloseSettings } from './day-close-api';

export function DayCloseSettingsCard() {
  const { settings, update } = useDayCloseSettings();
  const [start, setStart] = useState(settings.coreStart ?? '');
  const [end, setEnd] = useState(settings.coreEnd ?? '');
  useEffect(() => setStart(settings.coreStart ?? ''), [settings.coreStart]);
  useEffect(() => setEnd(settings.coreEnd ?? ''), [settings.coreEnd]);
  const save = (patch: Parameters<typeof update>[0]) =>
    update(patch).then(
      () => toast.success('Gespeichert'),
      (err: unknown) => toast.error(errorMessage(err)),
    );
  const commitCore = () => {
    const s = start || null;
    const e = end || null;
    if (s && e && e <= s) {
      toast.error('Das Ende der Kernzeit muss nach dem Beginn liegen');
      return;
    }
    if (s !== settings.coreStart || e !== settings.coreEnd) void save({ coreStart: s, coreEnd: e });
  };
  return (
    <Card
      title="Tagesabschluss"
      icon={<ClipboardCheck />}
      description="„Tag abschließen“ zeigt Lücken im Arbeitstag und schlägt Termine, Anrufe und auf Wunsch gesendete Mails als Zeiteinträge vor."
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="w-28 text-sm text-muted">Kernzeit</span>
          <Input type="time" value={start} onChange={(e) => setStart(e.target.value)} onBlur={commitCore} className="w-32" aria-label="Beginn der Kernzeit" />
          <span className="text-sm text-muted">bis</span>
          <Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} onBlur={commitCore} className="w-32" aria-label="Ende der Kernzeit" />
          <span className="basis-full text-xs text-muted sm:basis-auto">
            Leer = Lücken nur zwischen erstem und letztem Eintrag; mit Kernzeit zählen auch ein später Beginn und ein früher Feierabend.
          </span>
        </div>
        <Switch checked={settings.suggestMails} onChange={(v) => void save({ suggestMails: v })} label="Gesendete Mails als Vorschläge zeigen (je 15 Minuten vor dem Versand)" />
        <Switch checked={settings.bookAfterEvent} onChange={(v) => void save({ bookAfterEvent: v })} label="Nach dem Ende eines Termins fragen „Zeit buchen?“" />
      </div>
    </Card>
  );
}
