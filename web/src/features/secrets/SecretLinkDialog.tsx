/**
 * Dialog „Sicheren Link erstellen“: Inhalt (z. B. Passwort), eigene Beschreibung, Gültigkeit, Zahl der Abrufe und
 * optionale Passphrase. Verschlüsselt im Browser; danach Link kopieren bzw. einfügen (Mail-Editor, Chat).
 */
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Check, Copy, KeyRound, ShieldCheck } from 'lucide-react';
import { SECRET_MAX_VIEWS } from '@tellr/shared';
import { Button, Checkbox, Field, Input, Modal, Select, Spinner, Textarea, copyText } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { EXPIRY_OPTIONS, VIEW_OPTIONS, useCreateSecretLink } from './api';

/** Höchstlänge des Klartexts (das Chiffrat ist etwas größer, Grenze am Server: 96 KB Base64) */
const MAX_TEXT = 60_000;

/**
 * Vorschlag für die Passphrase: 16 Zeichen aus 31 (79 Bit), ohne leicht verwechselbare (0/o, 1/l/i). Wer Link und Chiffrat
 * hat, kann beliebig oft offline raten – kurze Wortfolgen reichen dafür nicht.
 */
function randomPassphrase(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
  let chars = '';
  while (chars.length < 16) {
    const b = crypto.getRandomValues(new Uint8Array(1))[0]!;
    if (b < 248) chars += alphabet[b % 31]!; // 248 = 8 × 31, sonst wären einige Zeichen häufiger
  }
  return chars.replace(/(.{4})(?=.)/g, '$1-');
}

export function SecretLinkDialog({
  open,
  onClose,
  initialText = '',
  insertLabel,
  onInsert,
}: {
  open: boolean;
  onClose: () => void;
  initialText?: string;
  /** Beschriftung des Knopfs zum Einfügen (Mail-Editor, Chat); ohne onInsert nur Kopieren */
  insertLabel?: string;
  onInsert?: (link: string, info: { expiresLabel: string; passphrase: boolean }) => void;
}) {
  const create = useCreateSecretLink();
  const [text, setText] = useState('');
  const [label, setLabel] = useState('');
  const [hours, setHours] = useState(72);
  const [views, setViews] = useState(1);
  const [withPass, setWithPass] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ link: string } | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setText(initialText);
    setLabel('');
    setHours(72);
    setViews(1);
    setWithPass(false);
    setPassphrase('');
    setResult(null);
    setCopied(false);
  }, [open, initialText]);

  const expiresLabel = EXPIRY_OPTIONS.find((o) => o.hours === hours)?.label ?? `${hours} Stunden`;
  const valid = text.trim() && text.length <= MAX_TEXT && (!withPass || passphrase.trim().length >= 6);

  const submit = async () => {
    if (!valid) return;
    setBusy(true);
    try {
      const r = await create({ text, label: label.trim(), passphrase: withPass ? passphrase.trim() : null, expiresInHours: hours, maxViews: views });
      setResult({ link: r.link });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    if (!result) return;
    await copyText(result.link, 'Link kopiert');
    setCopied(true);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex items-center gap-2">
          <KeyRound className="h-4 w-4 text-muted" /> Sicherer Link
        </span>
      }
      description={result ? undefined : 'Der Inhalt wird in deinem Browser verschlüsselt. Tellr speichert ihn nur verschlüsselt und löscht ihn nach dem Abruf.'}
      footer={
        result ? (
          <>
            <Button onClick={onClose}>Schließen</Button>
            <Button icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} onClick={() => void copy()}>
              Kopieren
            </Button>
            {onInsert && (
              <Button
                variant="primary"
                onClick={() => {
                  onInsert(result.link, { expiresLabel, passphrase: withPass });
                  onClose();
                }}
              >
                {insertLabel ?? 'Einfügen'}
              </Button>
            )}
          </>
        ) : (
          <>
            <Button onClick={onClose} disabled={busy}>
              Abbrechen
            </Button>
            <Button variant="primary" onClick={() => void submit()} disabled={!valid || busy} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : <ShieldCheck className="h-4 w-4" />}>
              Link erstellen
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="space-y-3">
          <p className="text-sm">
            Der Link ist <strong>{views === 1 ? 'einmal' : `${views}-mal`}</strong> abrufbar und <strong>{expiresLabel}</strong> gültig. Du bekommst eine Nachricht,
            sobald er abgerufen wird.
          </p>
          <div className="break-all rounded-lg border border-border bg-surface-2 p-2.5 font-mono text-xs">{result.link}</div>
          {withPass && (
            <p className="rounded-lg bg-warning/10 p-2.5 text-sm text-fg">
              Passphrase <span className="font-mono font-semibold">{passphrase.trim()}</span> bitte auf einem <strong>anderen Weg</strong> mitteilen (z. B. am Telefon oder per SMS).
            </p>
          )}
          <p className="text-xs text-muted">Den Schlüssel enthält nur dieser Link – Tellr kann ihn später nicht erneut anzeigen.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <Field label="Geheimer Inhalt" hint="z. B. Passwort, WLAN-Schlüssel, Zugangsdaten">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} className="min-h-28 font-mono text-sm" autoFocus spellCheck={false} maxLength={MAX_TEXT} />
          </Field>
          <Field label="Beschreibung (nur für dich)" hint="Damit du in der Übersicht erkennst, worum es ging – nie den Inhalt selbst eintragen.">
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="z. B. WLAN-Zugang Muster GmbH" maxLength={120} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Gültig für">
              <Select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
                {EXPIRY_OPTIONS.map((o) => (
                  <option key={o.hours} value={o.hours}>
                    {o.label}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Abrufbar">
              <Select value={views} onChange={(e) => setViews(Number(e.target.value))}>
                {VIEW_OPTIONS.filter((v) => v <= SECRET_MAX_VIEWS).map((v) => (
                  <option key={v} value={v}>
                    {v === 1 ? 'einmal' : `${v}-mal`}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Checkbox
            checked={withPass}
            onChange={(v) => {
              setWithPass(v);
              if (v && !passphrase) setPassphrase(randomPassphrase());
            }}
            label="Zusätzlich mit Passphrase schützen (getrennt mitteilen)"
          />
          {withPass && (
            <Field label="Passphrase" error={passphrase.trim().length < 6 ? 'Mindestens 6 Zeichen' : undefined}>
              <Input value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className="font-mono" maxLength={200} />
            </Field>
          )}
        </div>
      )}
    </Modal>
  );
}
