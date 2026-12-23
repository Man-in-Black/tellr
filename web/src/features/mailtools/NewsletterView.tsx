/**
 * Newsletter-Aufräumer (/mail/newsletters): Absender der letzten Wochen mit Abmeldelink bzw. vielen Mails,
 * je Absender abbestellen sowie alle Mails archivieren oder in den Papierkorb legen.
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Archive, MailMinus, RefreshCw, Trash2, Zap } from 'lucide-react';
import type { NewsletterScan, NewsletterSender } from '@tellr/shared';
import { ApiError, errorMessage } from '@/lib/api';
import { useAccountMap, useAccounts, useAccountsWith } from '@/lib/queries';
import { AccountMultiSelect } from '@/components/AccountMultiSelect';
import { formatListDate, openExternal } from '@/lib/utils';
import { Avatar, Badge, Button, EmptyState, IconButton, Select, Spinner, useConfirm } from '@/components/ui';
import { deleteMessages, moveToRole } from '@/features/mail/api';
import { markSender, scanNewsletters, toolKeys, unsubscribeSender } from './api';

const WEEKS = [2, 4, 8, 12];
const ACCOUNTS_KEY = 'tellr.newsletter.accounts';

function loadAccounts(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
const senderKey = (s: Pick<NewsletterSender, 'accountId' | 'address'>) => `${s.accountId}|${s.address}`;

function methodBadge(s: NewsletterSender) {
  if (s.unsubscribedAt) return <Badge tone="success">abbestellt</Badge>;
  if (s.unsubscribe?.oneClick) return <Badge tone="primary">Ein-Klick</Badge>;
  if (s.unsubscribe?.mailto) return <Badge>per Mail</Badge>;
  if (s.unsubscribe?.http) return <Badge>Link</Badge>;
  return <Badge tone="neutral">Massenmail</Badge>;
}

export function NewsletterView() {
  const qc = useQueryClient();
  const accounts = useAccountMap();
  const accountsLoaded = useAccounts().isSuccess;
  const mailAccounts = useAccountsWith('mail');
  const [weeks, setWeeks] = useState(4);
  const [selected, setSelected] = useState<string[]>(loadAccounts);
  // Nur noch vorhandene Konten (gelöschte fallen still heraus)
  const chosen = selected.filter((id) => mailAccounts.some((a) => a.id === id));
  const chooseAccounts = (ids: string[]) => {
    setSelected(ids);
    try {
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(ids));
    } catch {
      /* egal */
    }
  };
  const [busy, setBusy] = useState<string | null>(null);
  const { confirm, dialog } = useConfirm();
  const key = toolKeys.newsletter(weeks, chosen);
  const scan = useQuery({ queryKey: key, queryFn: () => scanNewsletters(weeks, chosen), enabled: accountsLoaded, staleTime: 10 * 60_000, refetchOnWindowFocus: false, retry: false });

  const patchSender = (s: NewsletterSender, patch: Partial<NewsletterSender> | null) =>
    qc.setQueryData<NewsletterScan>(key, (d) =>
      d ? { ...d, senders: patch ? d.senders.map((x) => (senderKey(x) === senderKey(s) ? { ...x, ...patch } : x)) : d.senders.filter((x) => senderKey(x) !== senderKey(s)) } : d,
    );

  const withBusy = async (s: NewsletterSender, fn: () => Promise<void>) => {
    setBusy(senderKey(s));
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const refs = (s: NewsletterSender) => s.refs.map((r) => ({ accountId: s.accountId, folderId: r.folderId, id: r.id }));

  const archiveAll = (s: NewsletterSender) =>
    withBusy(s, async () => {
      await moveToRole(qc, refs(s), 'archive');
      toast.success(`${s.refs.length} Mails von ${s.name || s.address} archiviert`);
      patchSender(s, s.unsubscribedAt ? null : { count: 0, refs: [] });
    });

  const deleteAll = async (s: NewsletterSender) => {
    if (!(await confirm(`Alle ${s.refs.length} Mails von ${s.name || s.address} aus dem durchsuchten Zeitraum in den Papierkorb legen?`, { danger: true }))) return;
    await withBusy(s, async () => {
      await deleteMessages(qc, refs(s));
      toast.success(`${s.refs.length} Mails in den Papierkorb gelegt`);
      patchSender(s, s.unsubscribedAt ? null : { count: 0, refs: [] });
    });
  };

  const unsubscribe = async (s: NewsletterSender) => {
    // Abmeldeziel einer fremden Domain (z. B. gefälschter Header): Ziel zeigen und bestätigen lassen
    const target = s.unsubscribe?.target;
    if (target && s.unsubscribe?.sameOrg === false) {
      const ok = await confirm(
        <>
          Die Abmeldung geht an <b>{target}</b> – das passt nicht zur Absenderadresse <b>{s.address}</b>. Nur fortfahren, wenn du dem Absender vertraust.
        </>,
        { danger: true },
      );
      if (!ok) return;
    }
    await withBusy(s, async () => {
      const confirmTarget = s.unsubscribe?.sameOrg === false ? target : undefined;
      let r;
      try {
        r = await unsubscribeSender(s.accountId, s.address, confirmTarget);
      } catch (err) {
        if (!(err instanceof ApiError) || err.code !== 'unsubscribe_confirm_text') throw err;
        // Betreff und Text gibt der Absender vor: erst zeigen, dann unter eigenem Namen verschicken
        const d = err.details as { address: string; subject: string; text: string; confirmText: string };
        const ok = await confirm(
          <>
            Zum Abmelden schickt Tellr in deinem Namen diese E-Mail an <b>{d.address}</b>. Den Inhalt gibt der Absender vor – nur senden, wenn er nach einer Abmeldung aussieht.
            <span className="mt-3 block max-h-60 overflow-y-auto whitespace-pre-wrap break-words rounded-md border border-border p-2 text-sm">
              <b>Betreff:</b> {d.subject}
              {'\n'}
              <b>Text:</b> {d.text}
            </span>
          </>,
          { danger: true },
        );
        if (!ok) return;
        r = await unsubscribeSender(s.accountId, s.address, confirmTarget, d.confirmText);
      }
      patchSender(s, { unsubscribedAt: new Date().toISOString() });
      if (r.method === 'link') {
        openExternal(r.url);
        toast.info('Abmeldeseite geöffnet', { description: 'Bitte dort die Abmeldung bestätigen.' });
      } else {
        toast.success(r.method === 'one-click' ? `Von ${s.name || s.address} abgemeldet` : `Abmelde-Mail an ${s.name || s.address} gesendet`, {
          description: `Ziel: ${r.target}`,
          action: s.refs.length ? { label: `Alle ${s.refs.length} archivieren`, onClick: () => void archiveAll(s) } : undefined,
        });
      }
    });
  };

  const toggleMark = (s: NewsletterSender) =>
    withBusy(s, async () => {
      await markSender(s.accountId, s.address, !s.unsubscribedAt);
      patchSender(s, { unsubscribedAt: s.unsubscribedAt ? null : new Date().toISOString() });
    });

  const senders = scan.data?.senders ?? [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold">Newsletter aufräumen</h1>
          <div className="text-xs text-muted">
            Absender im Posteingang mit Abmeldelink oder vielen Mails
            {scan.data ? ` · ${scan.data.scanned.toLocaleString('de-DE')} Mails durchsucht` : ''}
          </div>
        </div>
        {mailAccounts.length > 1 && <AccountMultiSelect accounts={mailAccounts} value={chosen} onChange={chooseAccounts} />}
        <Select className="w-auto!" value={String(weeks)} onChange={(e) => setWeeks(Number(e.target.value))} aria-label="Zeitraum">
          {WEEKS.map((w) => (
            <option key={w} value={w}>
              letzte {w} Wochen
            </option>
          ))}
        </Select>
        <IconButton label="Neu durchsuchen" onClick={() => void scan.refetch()} disabled={scan.isFetching}>
          <RefreshCw className={scan.isFetching ? 'h-4 w-4 animate-spin' : 'h-4 w-4'} />
        </IconButton>
      </div>
      {scan.data?.errors.map((e) => (
        <div key={e.accountId} className="border-b border-border bg-warning/10 px-4 py-1.5 text-xs text-warning">
          {accounts.get(e.accountId)?.name ?? 'Konto'}: {e.message}
        </div>
      ))}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {scan.isPending ? (
          <div className="flex flex-col items-center gap-2 p-10 text-sm text-muted">
            <Spinner />
            Posteingang wird durchsucht – das kann einen Moment dauern …
          </div>
        ) : scan.error ? (
          <EmptyState title="Fehler">{errorMessage(scan.error)}</EmptyState>
        ) : !senders.length ? (
          <EmptyState icon={<MailMinus />} title="Keine Newsletter gefunden">
            Im gewählten Zeitraum gibt es keine Absender mit Abmeldelink oder auffällig vielen Mails.
          </EmptyState>
        ) : (
          senders.map((s) => {
            const k = senderKey(s);
            const acc = accounts.get(s.accountId);
            return (
              <div key={k} className="flex items-center gap-3 border-b border-border/60 px-4 py-2.5">
                <Avatar name={s.name} email={s.address} size={32} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{s.name || s.address}</div>
                  <div className="truncate text-xs text-muted">
                    {s.name ? `${s.address} · ` : ''}
                    {s.count} {s.count === 1 ? 'Mail' : 'Mails'}
                    {s.count ? ` · zuletzt ${formatListDate(s.lastDate)}` : ''}
                    {accounts.size > 1 && acc ? ` · ${acc.name}` : ''}
                    {s.unsubscribe?.target && !s.unsubscribedAt && (
                      <span className={s.unsubscribe.sameOrg === false ? 'text-warning' : undefined}> · Abmeldung über {s.unsubscribe.target}</span>
                    )}
                  </div>
                </div>
                {methodBadge(s)}
                <div className="flex shrink-0 items-center gap-1">
                  {busy === k && <Spinner className="h-4 w-4" />}
                  {s.unsubscribe && !s.unsubscribedAt && (
                    <Button
                      size="sm"
                      variant="soft"
                      icon={s.unsubscribe.oneClick ? <Zap className="h-3.5 w-3.5" /> : <MailMinus className="h-3.5 w-3.5" />}
                      disabled={busy !== null}
                      onClick={() => void unsubscribe(s)}
                      title={s.unsubscribe.target ? `Abmelden über ${s.unsubscribe.target}${s.unsubscribe.sameOrg === false ? ' (andere Domain als der Absender)' : ''}` : undefined}
                    >
                      Abbestellen
                    </Button>
                  )}
                  {(s.unsubscribedAt || !s.unsubscribe) && (
                    <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void toggleMark(s)} title={s.unsubscribedAt ? 'Markierung „abbestellt“ entfernen' : 'Als abbestellt markieren'}>
                      {s.unsubscribedAt ? 'Zurücksetzen' : 'Als abbestellt markieren'}
                    </Button>
                  )}
                  <IconButton label={`Alle ${s.refs.length} archivieren`} size="icon-sm" disabled={busy !== null || !s.refs.length} onClick={() => void archiveAll(s)}>
                    <Archive className="h-4 w-4" />
                  </IconButton>
                  <IconButton label={`Alle ${s.refs.length} in den Papierkorb`} size="icon-sm" disabled={busy !== null || !s.refs.length} onClick={() => void deleteAll(s)}>
                    <Trash2 className="h-4 w-4" />
                  </IconButton>
                </div>
              </div>
            );
          })
        )}
      </div>
      {dialog}
    </div>
  );
}
