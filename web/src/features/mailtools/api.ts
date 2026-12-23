/**
 * Mail-Werkzeuge (Wiedervorlage, Nachfassen, Regeln, Newsletter): API-Zugriffe, Query-Keys und
 * Zeitvorschläge. Die Keys für Wiedervorlage/Nachfassen liegen unter ['mail', …] – so laden sie bei
 * jedem mail.new/mail.changed automatisch neu.
 */
import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { addDays, addHours, format, isSameDay, nextMonday, setHours, setMinutes, startOfMinute } from 'date-fns';
import { de } from 'date-fns/locale';
import type {
  FollowUp,
  FollowUpForMessage,
  MailRule,
  MailRuleApplyResult,
  MailRuleInput,
  MessageSummary,
  NewsletterScan,
  ServerMailRule,
  ServerMailRuleInput,
  ServerRuleMailbox,
  SnoozedItem,
  SnoozeTarget,
  UnsubscribeResult,
} from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { notifyOtherWindows } from '@/lib/events';
import { mailKeys, pathId, removeMessages, toRef } from '@/features/mail/api';

export const toolKeys = {
  snoozes: ['mail', 'tools', 'snoozes'] as const,
  followups: ['mail', 'tools', 'followups'] as const,
  rules: ['mailtools', 'rules'] as const,
  newsletter: (weeks: number, accounts: string[] = []) => ['mailtools', 'newsletter', weeks, [...accounts].sort().join(',')] as const,
};

/* ───────────────────────────── Zeitvorschläge ───────────────────────────── */

export interface TimePreset {
  label: string;
  date: Date;
}

const at = (d: Date, h: number) => setMinutes(setHours(startOfMinute(d), h), 0);

/** Vorschläge für die Wiedervorlage: später heute, morgen, Montag, nächste Woche */
export function snoozePresets(now = new Date()): TimePreset[] {
  const list: TimePreset[] = [
    { label: 'Später heute', date: startOfMinute(addHours(now, 3)) },
    { label: 'Morgen', date: at(addDays(now, 1), 8) },
  ];
  const monday = at(nextMonday(now), 8);
  // Sonntag: Montag ist morgen – dann nicht doppelt
  if (!isSameDay(monday, addDays(now, 1))) list.push({ label: 'Montag', date: monday });
  list.push({ label: 'Nächste Woche', date: at(addDays(now, 7), 8) });
  return list;
}

/** Vorschläge fürs Nachfassen (Tage) */
export const FOLLOW_UP_DAYS = [1, 3, 7] as const;

export const daysLabel = (d: number) => (d === 1 ? 'In 1 Tag' : `In ${d} Tagen`);

export const formatWhen = (d: Date | string) => format(typeof d === 'string' ? new Date(d) : d, "EEE, d. MMM 'um' HH:mm", { locale: de });

export const toLocalInput = (d: Date) => format(d, "yyyy-MM-dd'T'HH:mm");

/* ───────────────────────────── Wiedervorlage ───────────────────────────── */

export const fetchSnoozes = () => api<SnoozedItem[]>('/mailtools/snoozes');

export function toSnoozeTarget(m: MessageSummary): SnoozeTarget {
  return {
    accountId: m.accountId,
    folderId: m.folderId,
    id: m.id,
    messageIdHeader: m.messageIdHeader,
    threadId: m.threadId,
    subject: m.subject,
    from: m.from,
    date: m.date,
  };
}

/** Wiedervorlegen: sofort aus den Listen nehmen, Rückgängig per Toast */
export async function snoozeMessages(qc: QueryClient, messages: MessageSummary[], until: Date): Promise<void> {
  if (!messages.length) return;
  removeMessages(qc, messages.map(toRef));
  try {
    const res = await api<{ groupId: string; until: string }>('/mailtools/snoozes', {
      method: 'POST',
      body: { targets: messages.map(toSnoozeTarget), until: until.toISOString() },
    });
    toast.success(`Wiedervorlage ${formatWhen(res.until)}`, {
      action: { label: 'Rückgängig', onClick: () => void unsnooze(qc, res.groupId) },
    });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: mailKeys.all });
    notifyOtherWindows(mailKeys.all);
  }
}

export async function unsnooze(qc: QueryClient, groupId: string) {
  try {
    await api(`/mailtools/snoozes/${pathId(groupId)}`, { method: 'DELETE' });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: mailKeys.all });
  }
}

export async function rescheduleSnooze(qc: QueryClient, groupId: string, until: Date) {
  try {
    const res = await api<{ until: string }>(`/mailtools/snoozes/${pathId(groupId)}`, { method: 'PATCH', body: { until: until.toISOString() } });
    toast.success(`Wiedervorlage ${formatWhen(res.until)}`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: mailKeys.all });
  }
}

/* ───────────────────────────── Nachfassen ───────────────────────────── */

export const fetchFollowUps = () => api<FollowUp[]>('/mailtools/followups');

export async function followUpMessage(qc: QueryClient, m: MessageSummary, dueAt: Date, task?: boolean) {
  const body: FollowUpForMessage = {
    accountId: m.accountId,
    folderId: m.folderId,
    id: m.id,
    messageIdHeader: m.messageIdHeader,
    threadId: m.threadId,
    subject: m.subject,
    to: m.to,
    cc: m.cc,
    date: m.date,
    dueAt: dueAt.toISOString(),
    task,
  };
  try {
    await api<FollowUp>('/mailtools/followups', { method: 'POST', body });
    toast.success(`Erinnerung ${formatWhen(dueAt)}, falls bis dahin keine Antwort kommt`);
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: toolKeys.followups });
  }
}

export async function updateFollowUp(qc: QueryClient, id: string, patch: { dueAt?: Date; task?: boolean }) {
  try {
    await api(`/mailtools/followups/${pathId(id)}`, { method: 'PATCH', body: { dueAt: patch.dueAt?.toISOString(), task: patch.task } });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: toolKeys.followups });
  }
}

export async function followUpDone(qc: QueryClient, id: string) {
  try {
    await api(`/mailtools/followups/${pathId(id)}/done`, { method: 'POST', body: {} });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: toolKeys.followups });
  }
}

export async function removeFollowUp(qc: QueryClient, id: string) {
  try {
    await api(`/mailtools/followups/${pathId(id)}`, { method: 'DELETE' });
  } catch (err) {
    toast.error(errorMessage(err));
  } finally {
    void qc.invalidateQueries({ queryKey: toolKeys.followups });
  }
}

/* ───────────────────────────── Regeln ───────────────────────────── */

export const fetchRules = () => api<MailRule[]>('/mailtools/rules');
export const createRule = (input: MailRuleInput) => api<MailRule>('/mailtools/rules', { method: 'POST', body: input });
export const updateRule = (id: string, input: MailRuleInput) => api<MailRule>(`/mailtools/rules/${pathId(id)}`, { method: 'PUT', body: input });
export const setRuleEnabled = (id: string, enabled: boolean) => api<MailRule>(`/mailtools/rules/${pathId(id)}`, { method: 'PATCH', body: { enabled } });
export const deleteRule = (id: string) => api(`/mailtools/rules/${pathId(id)}`, { method: 'DELETE' });
export const reorderRules = (ids: string[]) => api<MailRule[]>('/mailtools/rules/reorder', { method: 'POST', body: { ids } });
export const applyRules = (ruleId?: string) => api<MailRuleApplyResult>('/mailtools/rules/apply', { method: 'POST', body: { ruleId } });

/* ───────────────────────────── Newsletter ───────────────────────────── */

export const scanNewsletters = (weeks: number, accounts: string[] = []) =>
  api<NewsletterScan>('/mailtools/newsletter', { query: { weeks: String(weeks), ...(accounts.length ? { accounts: accounts.join(',') } : {}) } });
/**
 * confirmTarget: bestätigtes Abmeldeziel (nötig, wenn es nicht zur Absenderdomain passt); confirmText: bestätigter Inhalt der
 * Abmelde-Mail (nötig, wenn der Absender ihn vorgibt – der Server antwortet sonst mit 409 unsubscribe_confirm_text)
 */
export const unsubscribeSender = (accountId: string, address: string, confirmTarget?: string, confirmText?: string) =>
  api<UnsubscribeResult>('/mailtools/newsletter/unsubscribe', { method: 'POST', body: { accountId, address, ...(confirmTarget ? { confirmTarget } : {}), ...(confirmText ? { confirmText } : {}) } });
export const markSender = (accountId: string, address: string, unsubscribed: boolean) =>
  api('/mailtools/newsletter/mark', { method: 'POST', body: { accountId, address, unsubscribed } });

/* ───────────────── Posteingangsregeln im Postfach (Exchange) ───────────────── */

export const serverRuleKeys = {
  all: ['mailtools', 'server-rules'] as const,
  account: (accountId: string) => ['mailtools', 'server-rules', accountId] as const,
};

const serverRulesPath = (accountId: string, mailboxId?: string, ruleId?: string) =>
  `/mail/accounts/${pathId(accountId)}/server-rules${mailboxId ? `/${pathId(mailboxId)}` : ''}${ruleId ? `/${pathId(ruleId)}` : ''}`;

export const fetchServerRules = (accountId: string) => api<ServerRuleMailbox[]>(serverRulesPath(accountId));

export const saveServerRule = (accountId: string, mailboxId: string, ruleId: string | null, input: ServerMailRuleInput) =>
  api<ServerMailRule>(serverRulesPath(accountId, mailboxId, ruleId ?? undefined), { method: ruleId ? 'PUT' : 'POST', body: input });

export const setServerRuleEnabled = (accountId: string, mailboxId: string, ruleId: string, enabled: boolean) =>
  api(serverRulesPath(accountId, mailboxId, ruleId), { method: 'PATCH', body: { enabled } });

export const reorderServerRules = (accountId: string, mailboxId: string, ids: string[]) =>
  api(`${serverRulesPath(accountId, mailboxId)}/reorder`, { method: 'POST', body: { ids } });

export const deleteServerRule = (accountId: string, mailboxId: string, ruleId: string) => api(serverRulesPath(accountId, mailboxId, ruleId), { method: 'DELETE' });
