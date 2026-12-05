/**
 * Leseansicht: Bereich des Team-Posteingangs über dem Inhalt – Zuweisung, Status, Kollisionshinweis,
 * interne Kommentare (mit @-Erwähnung) und Verlauf. Dazu der Knopf „Übernehmen“ in der Aktionsleiste.
 */
import { Fragment, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp, History, MessageSquare, Send, Trash2, UserCheck, UserMinus, Users } from 'lucide-react';
import {
  mentionHandle,
  TEAM_STATUS_LABELS,
  TEAM_STATUSES,
  type TeamHistoryEntry,
  type TeamInboxInfo,
  type TeamItemDetail,
  type TeamMember,
  type TeamStatus,
} from '@tellr/shared';
import { Avatar, Button, Dropdown, IconButton, Spinner, Textarea, type MenuItem } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useAppInfo } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { relativeTime } from '@/features/profile/format';
import type { MessageExtensionProps } from '@/features/mail/extension-types';
import { addTeamComment, deleteTeamComment, metaOf, teamKeys, updateTeamItem, useTeamItem } from './api';
import { PresenceHint, TeamStatusBadge, usePresenceHeartbeat } from './parts';

const fail = (err: unknown) => toast.error(errorMessage(err));

export function TeamBanner({ message }: MessageExtensionProps) {
  const team = message.team;
  if (!team) return null;
  return <TeamPanel key={`${team.boxId}\n${team.key}`} team={team} message={message} />;
}

function TeamPanel({ team, message }: { team: TeamInboxInfo; message: MessageExtensionProps['message'] }) {
  const qc = useQueryClient();
  const me = useAppInfo().data?.user?.id;
  const { data, isLoading } = useTeamItem(team);
  const [open, setOpen] = useState<'comments' | 'history' | null>(null);
  usePresenceHeartbeat(team, 'viewing');

  // Aktueller Stand: Detail (live per Ereignis) vor dem Stand aus der Liste
  const info = data?.info ?? team;
  const members = data?.members ?? [];
  const assignee = members.find((m) => m.id === info.assigneeId);
  const meta = metaOf(message);

  const update = (patch: { assigneeId?: string | null; status?: TeamStatus }) => void updateTeamItem(qc, team, patch, meta).catch(fail);
  const takeOver = () => update({ assigneeId: me ?? null, ...(info.status === 'open' ? { status: 'progress' as const } : {}) });

  const assignItems: MenuItem[] = [
    ...(me && info.assigneeId !== me ? [{ label: 'Mir zuweisen (Übernehmen)', icon: <UserCheck />, onClick: takeOver }] : []),
    ...members
      .filter((m) => m.id !== me)
      .map((m) => ({
        label: m.name,
        icon: <Avatar name={m.name} email={m.email} src={m.avatarUrl} size={18} />,
        checked: m.id === info.assigneeId,
        onClick: () => update({ assigneeId: m.id }),
      })),
    ...(info.assigneeId ? [{ divider: true, label: '' }, { label: 'Zuweisung aufheben', icon: <UserMinus />, onClick: () => update({ assigneeId: null }) }] : []),
  ];
  const statusItems: MenuItem[] = TEAM_STATUSES.map((s) => ({ label: TEAM_STATUS_LABELS[s], checked: s === info.status, onClick: () => update({ status: s }) }));

  return (
    <div className="rounded-xl border border-border bg-surface-2/50 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-muted" title={data?.box.address}>
          <Users className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">{data?.box.name ?? 'Team-Postfach'}</span>
        </span>
        <Dropdown
          items={assignItems}
          trigger={
            <button type="button" className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 hover:bg-hover" title="Zuständig">
              {assignee ? (
                <>
                  <Avatar name={assignee.name} email={assignee.email} src={assignee.avatarUrl} size={20} />
                  <span className="max-w-[12rem] truncate">{assignee.id === me ? 'Ich' : assignee.name}</span>
                </>
              ) : (
                <span className="text-muted">{info.assigneeId ? 'Unbekannt' : 'Nicht zugewiesen'}</span>
              )}
              <ChevronDown className="h-3.5 w-3.5 text-muted" />
            </button>
          }
        />
        <Dropdown
          items={statusItems}
          trigger={
            <button type="button" className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-hover" title="Status">
              <TeamStatusBadge status={info.status} />
              <ChevronDown className="h-3.5 w-3.5 text-muted" />
            </button>
          }
        />
        {me && info.assigneeId !== me && (
          <Button size="sm" variant="soft" icon={<UserCheck className="h-3.5 w-3.5" />} onClick={takeOver}>
            Übernehmen
          </Button>
        )}
        <span className="flex-1" />
        <button
          type="button"
          className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs hover:bg-hover', open === 'comments' ? 'text-primary' : 'text-muted')}
          onClick={() => setOpen(open === 'comments' ? null : 'comments')}
        >
          <MessageSquare className="h-3.5 w-3.5" />
          Kommentare{info.comments ? ` (${info.comments})` : ''}
          {open === 'comments' ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
        </button>
        <button
          type="button"
          className={cn('inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs hover:bg-hover', open === 'history' ? 'text-primary' : 'text-muted')}
          onClick={() => setOpen(open === 'history' ? null : 'history')}
        >
          <History className="h-3.5 w-3.5" />
          Verlauf
        </button>
      </div>
      {data && <PresenceHint presence={data.presence} members={members} className="px-3 pb-2" />}
      {open && (
        <div className="border-t border-border px-3 py-3">
          {isLoading || !data ? (
            <div className="flex justify-center py-3">
              <Spinner />
            </div>
          ) : open === 'comments' ? (
            <Comments detail={data} team={team} meta={meta} />
          ) : (
            <HistoryList entries={data.history} members={members} />
          )}
        </div>
      )}
    </div>
  );
}

/* ───────────────────────────── Kommentare ───────────────────────────── */

/** @kürzel hervorheben */
function CommentText({ text }: { text: string }) {
  const parts = text.split(/((?<![\w@.])@[\w.+-]+)/g);
  return (
    <span className="whitespace-pre-wrap break-words">
      {parts.map((p, i) => (p.startsWith('@') && i % 2 === 1 ? <span key={i} className="font-medium text-primary">{p}</span> : <Fragment key={i}>{p}</Fragment>))}
    </span>
  );
}

function Comments({ detail, team, meta }: { detail: TeamItemDetail; team: TeamInboxInfo; meta: ReturnType<typeof metaOf> }) {
  const qc = useQueryClient();
  const me = useAppInfo().data?.user?.id;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const byId = useMemo(() => new Map(detail.members.map((m) => [m.id, m])), [detail.members]);

  // Erwähnung: Vorschläge zum Wort mit @ vor dem Cursor
  const [caret, setCaret] = useState(0);
  const mention = /(?:^|\s)@([\w.+-]*)$/.exec(text.slice(0, caret));
  const suggestions = mention
    ? detail.members
        .filter((m) => m.id !== me)
        .map((m) => ({ m, handle: mentionHandle(m.email) }))
        .filter((x): x is { m: TeamMember; handle: string } => !!x.handle)
        .filter((x) => x.handle.startsWith(mention[1]!.toLowerCase()) || x.m.name.toLowerCase().includes(mention[1]!.toLowerCase()))
        .slice(0, 6)
    : [];
  const insertMention = (handle: string) => {
    const start = caret - (mention?.[1]?.length ?? 0);
    const next = `${text.slice(0, start)}${handle} ${text.slice(caret)}`;
    setText(next);
    const pos = start + handle.length + 1;
    setCaret(pos);
    requestAnimationFrame(() => {
      ref.current?.focus();
      ref.current?.setSelectionRange(pos, pos);
    });
  };

  const submit = async () => {
    const t = text.trim();
    if (!t || busy) return;
    setBusy(true);
    try {
      await addTeamComment(team, t, meta);
      setText('');
      setCaret(0);
      void qc.invalidateQueries({ queryKey: teamKeys.item(team.boxId, team.key) });
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void submit();
    }
  };
  const remove = (id: string) =>
    void deleteTeamComment(id)
      .then(() => qc.invalidateQueries({ queryKey: teamKeys.item(team.boxId, team.key) }))
      .catch(fail);

  return (
    <div className="space-y-3">
      {detail.comments.length === 0 && <div className="text-xs text-muted">Noch keine internen Kommentare. Kommentare sieht nur das Team, nicht der Absender.</div>}
      {detail.comments.map((c) => {
        const author = c.userId ? byId.get(c.userId) : undefined;
        return (
          <div key={c.id} className="group flex gap-2">
            <Avatar name={author?.name ?? 'Ehemaliges Mitglied'} email={author?.email} src={author?.avatarUrl} size={24} className="mt-0.5" />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-medium">{author?.name ?? 'Ehemaliges Mitglied'}</span>
                <span className="text-subtle" title={new Date(c.createdAt).toLocaleString('de-DE')}>
                  {relativeTime(c.createdAt)}
                </span>
                {c.userId === me && (
                  <IconButton label="Kommentar löschen" size="icon-sm" className="h-5 w-5 opacity-0 group-hover:opacity-100" onClick={() => remove(c.id)}>
                    <Trash2 className="h-3 w-3" />
                  </IconButton>
                )}
              </div>
              <div className="text-sm">
                <CommentText text={c.text} />
              </div>
            </div>
          </div>
        );
      })}
      <div className="relative">
        <Textarea
          ref={ref}
          rows={2}
          maxLength={4000}
          value={text}
          placeholder="Interner Kommentar … (@kürzel erwähnt, Strg+Enter sendet)"
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onKeyDown={onKey}
        />
        {suggestions.length > 0 && (
          <div className="absolute bottom-full left-0 z-30 mb-1 min-w-48 rounded-lg border border-border bg-surface p-1 shadow-pop">
            {suggestions.map(({ m, handle }) => (
              <button
                key={m.id}
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-hover"
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(handle);
                }}
              >
                <Avatar name={m.name} email={m.email} src={m.avatarUrl} size={18} />
                <span className="truncate">{m.name}</span>
                <span className="ml-auto text-xs text-subtle">@{handle}</span>
              </button>
            ))}
          </div>
        )}
        <div className="mt-2 flex justify-end">
          <Button size="sm" variant="primary" loading={busy} disabled={!text.trim()} icon={<Send className="h-3.5 w-3.5" />} onClick={() => void submit()}>
            Kommentieren
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Verlauf ───────────────────────────── */

function HistoryList({ entries, members }: { entries: TeamHistoryEntry[]; members: TeamMember[] }) {
  const me = useAppInfo().data?.user?.id;
  const name = (id: string | null) => (id ? (id === me ? 'Ich' : (members.find((m) => m.id === id)?.name ?? 'Ehemaliges Mitglied')) : 'Tellr');
  const status = (s: string | null) => (s && s in TEAM_STATUS_LABELS ? TEAM_STATUS_LABELS[s as TeamStatus] : '–');
  if (!entries.length) return <div className="text-xs text-muted">Noch keine Änderungen.</div>;
  const text = (e: TeamHistoryEntry) => {
    switch (e.action) {
      case 'assign':
        return e.to ? `${name(e.userId)} hat ${e.to === e.userId ? 'übernommen' : `${name(e.to)} zugewiesen`}` : `${name(e.userId)} hat die Zuweisung aufgehoben`;
      case 'status':
        return `${name(e.userId)}: ${status(e.from)} → ${status(e.to)}`;
      case 'auto':
        return `Nach Antwort von ${name(e.userId)}: ${status(e.from)} → ${status(e.to)}`;
      case 'comment':
        return `${name(e.userId)} hat kommentiert`;
      default:
        return e.action;
    }
  };
  return (
    <ul className="space-y-1.5">
      {entries.map((e) => (
        <li key={e.id} className="flex items-baseline justify-between gap-3 text-xs">
          <span>{text(e)}</span>
          <span className="shrink-0 text-subtle" title={new Date(e.createdAt).toLocaleString('de-DE')}>
            {relativeTime(e.createdAt)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/* ───────────────────────────── Aktionsleiste ───────────────────────────── */

/** „Übernehmen“ in der Aktionsleiste der Leseansicht */
export function TeamTakeOverAction({ message }: MessageExtensionProps) {
  const qc = useQueryClient();
  const me = useAppInfo().data?.user?.id;
  const team = message.team;
  const { data } = useTeamItem(team);
  const info = data?.info ?? team;
  if (!team || !info || !me || info.assigneeId === me) return null;
  return (
    <IconButton
      label="Übernehmen (mir zuweisen)"
      size="icon-sm"
      onClick={() =>
        void updateTeamItem(qc, team, { assigneeId: me, ...(info.status === 'open' ? { status: 'progress' as const } : {}) }, metaOf(message))
          .then(() => toast.success('Übernommen'))
          .catch(fail)
      }
    >
      <UserCheck className="h-4 w-4" />
    </IconButton>
  );
}
