/**
 * Dialog „Antwort vorschlagen“: freie Anweisung plus optionaler Hintergrund – frühere eigene Antworten
 * auf ähnliche Mails und Wissensquellen (Wiki, Notizen …). Vorgaben aus Einstellungen → KI-Assistent.
 */
import { useEffect, useState } from 'react';
import { Button, Checkbox, Field, Modal, Textarea } from '@/components/ui';
import { useSettings } from '@/lib/queries';
import { SourceIcon, useKnowledgeSources } from './sources';

export interface ReplyOptions {
  instruction?: string;
  pastReplies: boolean;
  sources: string[];
}

/** Vorgaben aus den Einstellungen (nur verfügbare Quellen) */
export function useReplyDefaults() {
  const { settings } = useSettings();
  const sources = useKnowledgeSources();
  const available = sources.data ?? [];
  return {
    pastReplies: settings.ai.replyPastReplies ?? true,
    // Interne Quellen (Team-Chat) nie vorausgewählt – nur ausdrücklich je Antwort
    sources: (settings.ai.replySources ?? []).filter((id) => available.some((k) => k.id === id && !k.internal)),
    available,
  };
}

export function ReplyDialog({ open, title, onClose, onSubmit }: { open: boolean; title: string; onClose: () => void; onSubmit: (opts: ReplyOptions) => void }) {
  const defaults = useReplyDefaults();
  const [instruction, setInstruction] = useState('');
  const [pastReplies, setPastReplies] = useState(defaults.pastReplies);
  const [sources, setSources] = useState<string[]>(defaults.sources);

  useEffect(() => {
    if (!open) return;
    setInstruction('');
    setPastReplies(defaults.pastReplies);
    setSources(defaults.sources);
    // Nur beim Öffnen übernehmen – Änderungen der Vorgaben sollen eine laufende Eingabe nicht überschreiben
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = () => {
    onSubmit({ instruction: instruction.trim() || undefined, pastReplies, sources });
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      size="md"
      title={title}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={submit}>
            Los
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Anweisung an die KI">
          <Textarea
            autoFocus
            rows={3}
            value={instruction}
            placeholder="Optional: Worauf soll die Antwort hinauslaufen? z. B. „höflich absagen“ oder „Termin bestätigen“"
            onChange={(e) => setInstruction(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit();
            }}
          />
        </Field>
        <div className="space-y-2">
          <div className="text-sm font-medium">Hintergrund einbeziehen</div>
          <Checkbox checked={pastReplies} onChange={setPastReplies} label="Frühere eigene Antworten an diesen Absender bzw. zu ähnlichen Themen" />
          {defaults.available.map((k) => (
            <Checkbox
              key={k.id}
              checked={sources.includes(k.id)}
              onChange={(on) => setSources((list) => (on ? [...new Set([...list, k.id])] : list.filter((x) => x !== k.id)))}
              label={
                <span className="inline-flex items-center gap-1.5" title={k.description}>
                  <SourceIcon icon={k.icon} className="h-3.5 w-3.5 text-muted" />
                  {k.name}
                  {k.internal && (
                    <span className="rounded bg-surface-2 px-1 text-[10px] font-medium uppercase tracking-wide text-muted" title="Interne Inhalte – werden nur sinngemäß und soweit nötig verwendet">
                      intern
                    </span>
                  )}
                </span>
              }
            />
          ))}
          <p className="text-xs text-muted">Passende Inhalte werden gesucht und gekürzt mitgegeben; die verwendeten Quellen stehen unter dem Vorschlag.</p>
        </div>
      </div>
    </Modal>
  );
}
