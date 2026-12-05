/**
 * Statusnachricht im Tellr-Chat: Anzeige (Emoji mit Text als Hinweis) und Dialog zum Setzen
 * (Emoji, Text, Ablauf) samt Schaltern für den automatischen Status aus Kalender und Telefonanlage.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addMinutes, endOfDay, endOfWeek, format } from 'date-fns';
import { SmilePlus } from 'lucide-react';
import { CHAT_STATUS_MAX_TEXT, CHAT_STATUS_PRESETS, statusActive, statusLabel, type ChatUser, type ChatUserStatus } from '@tellr/shared';
import { Button, Input, Modal, Select, Switch } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { chatApi, chatKeys, useChatSettings, useIsGuest, useMyStatus } from './api';
import { EmojiGrid, Popover } from './components';
import { timeOf } from './format';

/* ───────────────────────────── Minutentakt ───────────────────────────── */

let minute = Math.floor(Date.now() / 60_000);
const tickListeners = new Set<() => void>();
let tickTimer: number | null = null;

/** Rendert jede Minute neu (abgelaufene Status verschwinden ohne Server-Ereignis) */
export function useMinuteTick(): number {
  return useSyncExternalStore(
    (cb) => {
      tickListeners.add(cb);
      tickTimer ??= window.setInterval(() => {
        minute = Math.floor(Date.now() / 60_000);
        tickListeners.forEach((l) => l());
      }, 30_000);
      return () => {
        tickListeners.delete(cb);
        if (!tickListeners.size && tickTimer !== null) {
          clearInterval(tickTimer);
          tickTimer = null;
        }
      };
    },
    () => minute,
  );
}

/* ───────────────────────────── Anzeige ───────────────────────────── */

/** Gültiger Status einer Person (abgelaufene = keiner) */
export function activeStatus(u: Pick<ChatUser, 'status'> | null | undefined): ChatUserStatus | null {
  return statusActive(u?.status) ? u!.status! : null;
}

export const statusText = (s: ChatUserStatus | null | undefined) => statusLabel(s, timeOf);

/** Emoji + Text in einer Zeile, z. B. „🌴 Im Urlaub“ */
export function statusLine(s: ChatUserStatus | null | undefined): string {
  if (!s) return '';
  return [s.emoji, statusText(s)].filter(Boolean).join(' ');
}

/** Status-Emoji einer Person (Text als Hinweis beim Darüberfahren); optional mit Text */
export function StatusEmoji({ user, withText, className }: { user?: Pick<ChatUser, 'status'> | null; withText?: boolean; className?: string }) {
  useMinuteTick();
  const s = activeStatus(user);
  if (!s) return null;
  const text = statusText(s);
  return (
    <span className={cn('inline-flex min-w-0 shrink items-center gap-1', className)} title={text}>
      <span className="shrink-0 leading-none">{s.emoji ?? '💬'}</span>
      {withText && text && <span className="min-w-0 truncate">{text}</span>}
    </span>
  );
}

/* ───────────────────────────── Dialog ───────────────────────────── */

type Expiry = 'm30' | 'h1' | 'today' | 'week' | 'custom' | 'never';

const EXPIRY_LABELS: Record<Expiry, string> = {
  m30: '30 Minuten',
  h1: '1 Stunde',
  today: 'Heute',
  week: 'Diese Woche',
  custom: 'Eigenes Datum …',
  never: 'Nie',
};

function expiryDate(e: Expiry, custom: string): Date | null {
  const now = new Date();
  switch (e) {
    case 'm30':
      return addMinutes(now, 30);
    case 'h1':
      return addMinutes(now, 60);
    case 'today':
      return endOfDay(now);
    case 'week':
      return endOfWeek(now, { weekStartsOn: 1 });
    case 'custom':
      return custom ? new Date(custom) : null;
    case 'never':
      return null;
  }
}

const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");

export function StatusDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const { data } = useMyStatus();
  const guest = useIsGuest();
  const phone = useFeature('threecx');
  const { settings, update } = useChatSettings();
  const manual = data?.manual ?? null;
  const [emoji, setEmoji] = useState<string | null>(manual?.emoji ?? null);
  const [text, setText] = useState(manual?.text ?? '');
  const [expiry, setExpiry] = useState<Expiry>(manual ? (manual.expiresAt ? 'custom' : 'never') : 'today');
  const [custom, setCustom] = useState(manual?.expiresAt ? toLocalInput(new Date(manual.expiresAt)) : toLocalInput(endOfDay(new Date())));
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Gespeicherten Status übernehmen, sobald er geladen ist
  const loadedKey = manual ? `${manual.emoji}|${manual.text}|${manual.expiresAt}` : '';
  useEffect(() => {
    if (!manual) return;
    setEmoji(manual.emoji);
    setText(manual.text);
    setExpiry(manual.expiresAt ? 'custom' : 'never');
    if (manual.expiresAt) setCustom(toLocalInput(new Date(manual.expiresAt)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedKey]);

  const done = (res: Awaited<ReturnType<typeof chatApi.setStatus>>) => {
    qc.setQueryData(chatKeys.myStatus, res);
    void qc.invalidateQueries({ queryKey: chatKeys.users });
    onClose();
  };

  const save = async () => {
    const until = expiryDate(expiry, custom);
    if (until && until.getTime() <= Date.now()) {
      toast.error('Der Ablauf muss in der Zukunft liegen');
      return;
    }
    setBusy(true);
    try {
      done(await chatApi.setStatus({ emoji, text: text.trim(), expiresAt: until ? until.toISOString() : null }));
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    setBusy(true);
    try {
      done(await chatApi.clearStatus());
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const setAuto = (patch: { autoStatusCalendar?: boolean; autoStatusPhone?: boolean }) =>
    update(patch)
      .then(() => toast.success('Gespeichert – wirkt innerhalb einer Minute'))
      .catch((err) => toast.error(errorMessage(err)));

  const auto = data?.effective?.auto ? data.effective : null;

  return (
    <Modal
      open
      onClose={onClose}
      title="Status festlegen"
      description="Sichtbar in der Chatliste, im Kopf der Unterhaltung und bei deinem Profilbild."
      footer={
        <>
          {manual && (
            <Button variant="ghost" className="mr-auto text-danger" onClick={() => void clear()} disabled={busy}>
              Status entfernen
            </Button>
          )}
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={busy} disabled={!text.trim() && !emoji} onClick={() => void save()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {auto && (
          <div className="rounded-lg border border-border bg-surface-2 px-3 py-2 text-sm">
            Gerade automatisch angezeigt: <strong>{statusLine(auto)}</strong>
            <span className="block text-xs text-muted">Danach erscheint wieder dein eigener Status.</span>
          </div>
        )}
        <div className="flex items-center gap-2">
          <Popover
            open={emojiOpen}
            onOpenChange={setEmojiOpen}
            side="bottom"
            trigger={
              <button
                type="button"
                onClick={() => setEmojiOpen((o) => !o)}
                className="flex h-9 w-10 shrink-0 items-center justify-center rounded-lg border border-input-border bg-input text-lg hover:bg-hover"
                title="Emoji wählen"
                aria-label="Emoji wählen"
              >
                {emoji ?? <SmilePlus className="h-4 w-4 text-muted" />}
              </button>
            }
          >
            <div className="flex flex-col gap-1">
              <EmojiGrid
                onPick={(e) => {
                  setEmoji(e);
                  setEmojiOpen(false);
                }}
              />
              {emoji && (
                <button type="button" className="self-start rounded px-1.5 py-0.5 text-xs text-muted hover:bg-hover" onClick={() => {
                    setEmoji(null);
                    setEmojiOpen(false);
                  }}>
                  Kein Emoji
                </button>
              )}
            </div>
          </Popover>
          <Input
            autoFocus
            maxLength={CHAT_STATUS_MAX_TEXT}
            placeholder="Was machst du gerade?"
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && (text.trim() || emoji) && void save()}
          />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {CHAT_STATUS_PRESETS.map((p) => (
            <button
              key={p.text}
              type="button"
              onClick={() => {
                setEmoji(p.emoji);
                setText(p.text);
                setExpiry(p.expires);
              }}
              className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-hover"
            >
              {p.emoji} {p.text}
            </button>
          ))}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-sm">
            <span className="mb-1 block text-xs font-medium text-muted">Status entfernen nach</span>
            <Select value={expiry} onChange={(e) => setExpiry(e.target.value as Expiry)}>
              {(Object.keys(EXPIRY_LABELS) as Expiry[]).map((k) => (
                <option key={k} value={k}>
                  {EXPIRY_LABELS[k]}
                </option>
              ))}
            </Select>
          </label>
          {expiry === 'custom' && (
            <label className="text-sm">
              <span className="mb-1 block text-xs font-medium text-muted">Bis</span>
              <Input type="datetime-local" value={custom} min={toLocalInput(new Date())} onChange={(e) => setCustom(e.target.value)} />
            </label>
          )}
        </div>

        {!guest && (
          <div className="space-y-2 border-t border-border pt-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted">Automatischer Status</div>
            <div className="flex items-center justify-between gap-3 text-sm">
              <span>
                „Im Termin bis …“ aus meinem Kalender
                <span className="block text-xs text-muted">Nur die Endzeit wird gezeigt, nie Betreff oder Ort.</span>
              </span>
              <Switch checked={settings.autoStatusCalendar} onChange={(v) => void setAuto({ autoStatusCalendar: v })} />
            </div>
            {phone && (
              <div className="flex items-center justify-between gap-3 text-sm">
                <span>
                  „Im Gespräch“ bei Telefonaten (3CX)
                  <span className="block text-xs text-muted">Für angenommene Anrufe an deiner Nebenstelle.</span>
                </span>
                <Switch checked={settings.autoStatusPhone} onChange={(v) => void setAuto({ autoStatusPhone: v })} />
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/** Knopf im Kopf der Chatliste: eigener Status bzw. „Status festlegen“ */
export function MyStatusButton() {
  useMinuteTick();
  const { data } = useMyStatus();
  const [open, setOpen] = useState(false);
  const s = statusActive(data?.effective) ? data!.effective : null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={s ? `Status: ${statusLine(s)}` : 'Status festlegen'}
        aria-label={s ? `Status: ${statusLine(s)}` : 'Status festlegen'}
        className={cn(
          'flex h-8 min-w-0 max-w-[45%] items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors hover:bg-hover',
          s ? 'border-border text-fg' : 'border-dashed border-border-strong text-muted',
        )}
      >
        {s ? <span className="shrink-0">{s.emoji ?? '💬'}</span> : <SmilePlus className="h-3.5 w-3.5 shrink-0" />}
        <span className="min-w-0 truncate">{s ? statusText(s) : 'Status'}</span>
      </button>
      {open && <StatusDialog onClose={() => setOpen(false)} />}
    </>
  );
}
