/**
 * Ansicht „Wiedervorlage“ (/mail/snoozed): geplante und fällig gewordene Wiedervorlagen sowie
 * „Warten auf Antwort“ (Nachfassen) – aufheben, Zeitpunkt ändern, erledigen.
 */
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { addDays } from 'date-fns';
import { AlarmClock, BellRing, Check, ExternalLink, Trash2, Undo2 } from 'lucide-react';
import type { FollowUp, SnoozedItem } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { useAccountMap } from '@/lib/queries';
import { cn, displayAddress } from '@/lib/utils';
import { Badge, Button, ColorDot, Dropdown, EmptyState, IconButton, Spinner, type MenuItem } from '@/components/ui';
import { messageUrl } from '@/features/mail/links';
import {
  daysLabel,
  FOLLOW_UP_DAYS,
  fetchFollowUps,
  fetchSnoozes,
  followUpDone,
  formatWhen,
  removeFollowUp,
  rescheduleSnooze,
  toolKeys,
  unsnooze,
  updateFollowUp,
} from './api';
import { openTimeDialog, snoozeMenuItems } from './dialogs';

function Section({ title, count, children, hint }: { title: string; count: number; children: ReactNode; hint?: string }) {
  if (!count) return null;
  return (
    <section>
      <div className="sticky top-0 z-10 flex items-baseline gap-2 border-b border-border bg-surface-2/90 px-4 py-1.5 backdrop-blur">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted">{title}</h2>
        <span className="text-xs text-muted">{count}</span>
        {hint && <span className="ml-auto truncate text-xs text-subtle">{hint}</span>}
      </div>
      {children}
    </section>
  );
}

function Row({ color, title, sub, badge, actions, onOpen, highlight }: { color?: string; title: string; sub: ReactNode; badge?: ReactNode; actions: ReactNode; onOpen?: () => void; highlight?: boolean }) {
  return (
    <div className={cn('flex items-center gap-3 border-b border-border/60 px-4 py-2.5', highlight && 'bg-warning/5')}>
      <ColorDot color={color} />
      <button type="button" disabled={!onOpen} onClick={onOpen} className="min-w-0 flex-1 text-left disabled:cursor-default">
        <div className="truncate font-medium">{title || '(ohne Betreff)'}</div>
        <div className="truncate text-xs text-muted">{sub}</div>
      </button>
      {badge}
      <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
    </div>
  );
}

export function SnoozedView() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accounts = useAccountMap();
  const snoozes = useQuery({ queryKey: toolKeys.snoozes, queryFn: fetchSnoozes, refetchInterval: 60_000 });
  const followups = useQuery({ queryKey: toolKeys.followups, queryFn: fetchFollowUps, refetchInterval: 60_000 });

  const pending = (snoozes.data ?? []).filter((s) => s.state === 'pending');
  const woken = (snoozes.data ?? []).filter((s) => s.state === 'woken').sort((a, b) => (b.wokenAt ?? '').localeCompare(a.wokenAt ?? ''));
  const due = (followups.data ?? []).filter((f) => f.status === 'due');
  const waiting = (followups.data ?? []).filter((f) => f.status === 'pending');

  const openSnooze = (s: SnoozedItem) => navigate(messageUrl({ accountId: s.accountId, folderId: s.folderId, id: s.id }));
  const openFollowUp = (f: FollowUp) => (f.folderId && f.messageId ? () => navigate(messageUrl({ accountId: f.accountId, folderId: f.folderId!, id: f.messageId! })) : undefined);

  const snoozeChange = (s: SnoozedItem, label: string) => (
    <Dropdown
      align="right"
      trigger={
        <IconButton label={label} size="icon-sm">
          <AlarmClock className="h-4 w-4" />
        </IconButton>
      }
      items={snoozeMenuItems((d) => void rescheduleSnooze(qc, s.groupId, d))}
    />
  );

  const followUpItems = (f: FollowUp): MenuItem[] => [
    ...FOLLOW_UP_DAYS.map((d) => ({ label: daysLabel(d), onClick: () => void updateFollowUp(qc, f.id, { dueAt: addDays(new Date(), d) }) })),
    {
      label: 'Datum und Uhrzeit wählen …',
      onClick: () => openTimeDialog({ title: 'Erneut erinnern', confirmLabel: 'Erinnern', onPick: (d) => void updateFollowUp(qc, f.id, { dueAt: d }) }),
    },
  ];
  const followUpChange = (f: FollowUp, label: string) => (
    <Dropdown
      align="right"
      trigger={
        <IconButton label={label} size="icon-sm">
          <BellRing className="h-4 w-4" />
        </IconButton>
      }
      items={followUpItems(f)}
    />
  );

  const to = (f: FollowUp) => f.to.map((a) => a.name || a.address).join(', ') || '(keine Empfänger)';
  const loading = snoozes.isLoading || followups.isLoading;
  const error = snoozes.error ?? followups.error;
  const empty = !pending.length && !woken.length && !due.length && !waiting.length;

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="border-b border-border px-4 py-3">
        <h1 className="text-base font-semibold">Wiedervorlage</h1>
        <div className="text-xs text-muted">Zurückgestellte Mails und gesendete Mails, auf die du eine Antwort erwartest</div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {loading ? (
          <div className="flex justify-center p-8">
            <Spinner />
          </div>
        ) : error ? (
          <EmptyState title="Fehler">{errorMessage(error)}</EmptyState>
        ) : empty ? (
          <EmptyState icon={<AlarmClock />} title="Nichts wiedervorgelegt">
            Über das Wecker-Symbol in der Leseansicht, per Rechtsklick in der Liste oder mit <kbd className="rounded border border-border px-1">b</kbd> lässt sich
            eine Mail auf später verschieben. Beim Verfassen erinnert „Erinnern“ an ausbleibende Antworten.
          </EmptyState>
        ) : (
          <>
            <Section title="Keine Antwort erhalten" count={due.length}>
              {due.map((f) => (
                <Row
                  key={f.id}
                  highlight
                  color={accounts.get(f.accountId)?.color}
                  title={f.subject}
                  sub={`an ${to(f)} · gesendet ${formatWhen(f.sentAt)}`}
                  badge={<Badge tone="warning">fällig seit {formatWhen(f.dueAt)}</Badge>}
                  onOpen={openFollowUp(f)}
                  actions={
                    <>
                      {followUpChange(f, 'Erneut erinnern')}
                      <Button size="sm" variant="ghost" icon={<Check className="h-3.5 w-3.5" />} onClick={() => void followUpDone(qc, f.id)}>
                        Erledigt
                      </Button>
                    </>
                  }
                />
              ))}
            </Section>

            <Section title="Wieder fällig" count={woken.length} hint="der letzten drei Tage">
              {woken.map((s) => (
                <Row
                  key={s.groupId}
                  color={accounts.get(s.accountId)?.color}
                  title={s.subject}
                  sub={`${displayAddress(s.from) || 'Unbekannt'}${s.count > 1 ? ` · ${s.count} Nachrichten` : ''} · fällig ${formatWhen(s.wokenAt ?? s.until)}`}
                  onOpen={() => openSnooze(s)}
                  actions={
                    <>
                      <IconButton label="Öffnen" size="icon-sm" onClick={() => openSnooze(s)}>
                        <ExternalLink className="h-4 w-4" />
                      </IconButton>
                      {snoozeChange(s, 'Erneut wiedervorlegen')}
                    </>
                  }
                />
              ))}
            </Section>

            <Section title="Geplant" count={pending.length}>
              {pending.map((s) => (
                <Row
                  key={s.groupId}
                  color={accounts.get(s.accountId)?.color}
                  title={s.subject}
                  sub={`${displayAddress(s.from) || 'Unbekannt'}${s.count > 1 ? ` · ${s.count} Nachrichten` : ''}`}
                  badge={<Badge tone="primary">{formatWhen(s.until)}</Badge>}
                  onOpen={() => openSnooze(s)}
                  actions={
                    <>
                      {snoozeChange(s, 'Zeitpunkt ändern')}
                      <IconButton label="Aufheben (sofort wieder in der Liste)" size="icon-sm" onClick={() => void unsnooze(qc, s.groupId)}>
                        <Undo2 className="h-4 w-4" />
                      </IconButton>
                    </>
                  }
                />
              ))}
            </Section>

            <Section title="Warten auf Antwort" count={waiting.length}>
              {waiting.map((f) => (
                <Row
                  key={f.id}
                  color={accounts.get(f.accountId)?.color}
                  title={f.subject}
                  sub={`an ${to(f)} · gesendet ${formatWhen(f.sentAt)}`}
                  badge={<Badge>erinnern {formatWhen(f.dueAt)}</Badge>}
                  onOpen={openFollowUp(f)}
                  actions={
                    <>
                      {followUpChange(f, 'Zeitpunkt ändern')}
                      <IconButton label="Erinnerung entfernen" size="icon-sm" onClick={() => void removeFollowUp(qc, f.id)}>
                        <Trash2 className="h-4 w-4" />
                      </IconButton>
                    </>
                  }
                />
              ))}
            </Section>
          </>
        )}
      </div>
    </div>
  );
}
