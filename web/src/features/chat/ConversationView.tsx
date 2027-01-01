import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowDown, ArrowLeft, Bell, BellOff, ExternalLink, Flag, Info, NotebookPen, Phone, Search, Star, Upload, Video, X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import type { ChatCall, ChatConversation, ChatConversationPrefs, ChatMessage, ChatUser } from '@tellr/shared';
import { useFeature } from '@/lib/queries';
import { GuestBadge } from '@/components/GuestBadge';
import { joinCall, useActiveCall } from '@/features/meet/store';
import { CHAT_NOTE_PERIODS, useChatNotes } from '@/features/notes/chat-note';
import { Button, Dropdown, IconButton, Spinner, useConfirm } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn, openExternal, safeHttpUrl } from '@/lib/utils';
import {
  activeChat,
  applyRead,
  capsOf,
  chatApi,
  chatKeys,
  conversationGuest,
  conversationTitle,
  isMessage,
  otherMember,
  patchConversations,
  replaceConversation,
  setMessageFlag,
  sourceShort,
  userName,
  upsertMessage,
  useIsGuest,
  useMe,
  useMessages,
  useTyping,
  useUserMap,
  withSenders,
  type MessagesData,
} from './api';
import { ChatTaskDialog, ConversationTasksBar, createChatTask, tasksOf, useChatTaskIndex, type ChatTaskPreset, type ChatTaskSource } from './chat-tasks';
import { Composer, type ComposerHandle } from './Composer';
import { ConversationAvatar, PRESENCE_LABEL, presenceOf } from './components';
import { ConversationInfo } from './ConversationInfo';
import { bodyOf, dayLabel, previewOf, sameDay, timeOf } from './format';
import { MessageItem } from './MessageItem';
import { PollDialog } from './PollCard';
import { activeStatus, statusLine, useMinuteTick } from './status';
import { ThreadPanel } from './ThreadPanel';

const GROUP_GAP_MS = 5 * 60_000;

/** Nachrichten nach Kalendertag gruppieren (Index im Gesamtverlauf bleibt erhalten) */
function dayGroups<T extends { createdAt: string }>(messages: T[]): { m: T; i: number }[][] {
  const days: { m: T; i: number }[][] = [];
  messages.forEach((m, i) => {
    const last = days[days.length - 1];
    if (last && sameDay(last[0]!.m.createdAt, m.createdAt)) last.push({ m, i });
    else days.push([{ m, i }]);
  });
  return days;
}

export function ConversationView({
  conversation: c,
  onBack,
  onClose,
  jumpSeq,
  jumpThread,
  onJumpDone,
  onSearch,
}: {
  conversation: ChatConversation;
  onBack?: () => void;
  /** Im Anruf-Fenster eingebettet: schmale Kopfzeile ohne Anruf-, Favoriten- und Markierungsknöpfe, dafür „Schließen“ */
  onClose?: () => void;
  jumpSeq?: number | null;
  /** Thread dieser Nachricht öffnen (Suche, Benachrichtigung) */
  jumpThread?: string | null;
  onJumpDone?: () => void;
  /** Knopf „In dieser Unterhaltung suchen“ (nur, wo eine Nachrichtensuche daneben sitzt) */
  onSearch?: () => void;
}) {
  const qc = useQueryClient();
  const me = useMe();
  const baseUsers = useUserMap();
  const q = useMessages(c.id);
  const caps = capsOf(c);
  const { confirm, dialog } = useConfirm();

  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [jumpTarget, setJumpTarget] = useState<string | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showJump, setShowJump] = useState(false);
  const [newBelow, setNewBelow] = useState(0);
  const [taskDialog, setTaskDialog] = useState<{ source: ChatTaskSource } | null>(null);
  /** Geöffneter Thread (ID der Ausgangsnachricht bzw. einer Antwort darin) */
  const [thread, setThread] = useState<string | null>(jumpThread ?? null);
  const [pollKind, setPollKind] = useState<'poll' | 'schedule' | null>(null);
  useMinuteTick();
  const navigate = useNavigate();
  const guest = useIsGuest();
  const taskIndex = useChatTaskIndex();

  const scroller = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const atBottom = useRef(true);
  const restore = useRef<{ height: number; top: number } | null>(null);
  const initialized = useRef(false);
  const lastMarked = useRef(0);

  const myMember = c.members.find((m) => m.userId === me);
  // Lesestand beim Öffnen → Trenner "Neue Nachrichten" bleibt stehen, bis man die Unterhaltung verlässt
  const initialRead = useRef<number | null>(null);
  if (initialRead.current === null && myMember) initialRead.current = myMember.lastReadSeq;

  const messages = useMemo(
    () => (q.data ? q.data.pages.slice().reverse().flatMap((p) => (Array.isArray(p?.items) ? p.items : [])).filter(isMessage) : []),
    [q.data],
  );
  // Verbundene Dienste: Absender, die nicht in der Teilnehmerliste stehen, über ihren Namen aus der Nachricht ergänzen
  const users = useMemo(() => (c.source ? withSenders(baseUsers, messages) : baseUsers), [c.source, baseUsers, messages]);
  const oldestSeq = messages[0]?.seq ?? 0;
  const newest = messages[messages.length - 1];

  // Einmal beim ersten Laden bestimmen – später eintreffende Nachrichten verschieben den Trenner nicht
  const divider = useRef<string | null | undefined>(undefined);
  if (divider.current === undefined && q.data && me) {
    const from = initialRead.current ?? 0;
    divider.current = messages.find((m) => m.seq > from && m.kind === 'text' && m.senderId !== me)?.id ?? null;
  }
  const dividerId = divider.current ?? null;

  /* ───────────── Aktive Unterhaltung (für Benachrichtigungen) ───────────── */
  useEffect(() => {
    // Vorherige wiederherstellen: Im Anruf liegt dieselbe Unterhaltung womöglich zusätzlich offen dahinter
    const prev = activeChat.id;
    activeChat.id = c.id;
    return () => {
      if (activeChat.id === c.id) activeChat.id = prev === c.id ? prev : null;
    };
  }, [c.id]);

  /* ───────────── Scrollen ───────────── */
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottom.current = true;
    setNewBelow(0);
    setShowJump(false);
  }, []);

  const fetchRef = useRef(q.fetchNextPage);
  fetchRef.current = q.fetchNextPage;
  const loadOlder = useCallback(async () => {
    const el = scroller.current;
    if (el) restore.current = { height: el.scrollHeight, top: el.scrollTop };
    return fetchRef.current();
  }, []);

  // Ältere Nachrichten oben eingefügt → Position halten
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !restore.current) return;
    el.scrollTop = el.scrollHeight - restore.current.height + restore.current.top;
    restore.current = null;
  }, [oldestSeq]);

  // Neueste Nachricht beim letzten Rendern (erkennt neu eingetroffene Nachrichten)
  const newestSeq = newest?.seq ?? 0;
  const prevNewest = useRef(newestSeq);

  // Erstes Laden: zum ersten ungelesenen Beitrag bzw. ans Ende
  useLayoutEffect(() => {
    if (initialized.current || !q.data) return;
    initialized.current = true;
    prevNewest.current = newestSeq;
    const divider = dividerId ? document.getElementById(`msg-${dividerId}`) : null;
    if (divider && scroller.current) {
      divider.scrollIntoView({ block: 'center' });
      const el = scroller.current;
      atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    } else scrollToBottom();
  }, [q.data, dividerId, newestSeq, scrollToBottom]);

  // Inhalt geändert (Reaktion, Bearbeitung, Antwortleiste …) → unten bleiben, wenn man dort war
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && initialized.current && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [q.data]);

  // Verlauf wird kleiner (Eingabefeld wächst, Antwortleiste, Fenstergröße) → ebenfalls unten bleiben
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (initialized.current && atBottom.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Neue Nachricht unten angekommen
  useLayoutEffect(() => {
    if (!initialized.current || newestSeq <= prevNewest.current) return;
    prevNewest.current = newestSeq;
    if (atBottom.current || newest?.senderId === me) scrollToBottom();
    else if (newest?.kind === 'text') setNewBelow((n) => n + 1);
  }, [newestSeq, newest?.senderId, newest?.kind, me, scrollToBottom]);

  /* ───────────── Gelesen markieren ───────────── */
  const markRead = useCallback(() => {
    if (!newestSeq || document.hidden || !atBottom.current) return;
    if (newestSeq <= (myMember?.lastReadSeq ?? 0) || newestSeq <= lastMarked.current) return;
    lastMarked.current = newestSeq;
    if (me) applyRead(qc, c.id, me, newestSeq, me);
    chatApi.read(c.id, newestSeq).catch(() => {
      lastMarked.current = 0;
    });
  }, [newestSeq, myMember?.lastReadSeq, me, qc, c.id]);

  // Als ungelesen markiert, aber nichts wirklich ungelesen: Öffnen hebt die Markierung auf
  // (mit echten ungelesenen Nachrichten erledigt das markRead, sobald man unten angekommen ist)
  const markedAtOpen = useRef(!!c.markedUnread && c.unread === 0);
  useEffect(() => {
    if (!markedAtOpen.current) return;
    markedAtOpen.current = false;
    patchConversations(qc, (l) => l.map((x) => (x.id === c.id ? { ...x, markedUnread: false } : x)));
    chatApi.read(c.id).catch(() => void qc.invalidateQueries({ queryKey: chatKeys.conversations }));
  }, [c.id, qc]);

  // Verlauf nicht ladbar (z. B. Teams-Chat einer fremden Organisation): Öffnen gilt trotzdem als gelesen
  const failedRead = useRef<string | null>(null);
  useEffect(() => {
    if (!q.error || c.unread <= 0 || failedRead.current === c.id) return;
    failedRead.current = c.id;
    chatApi
      .read(c.id)
      .then(() => qc.invalidateQueries({ queryKey: chatKeys.conversations }))
      .catch(() => {
        failedRead.current = null;
      });
  }, [q.error, c.unread, c.id, qc]);

  useEffect(() => {
    const t = setTimeout(markRead, 400);
    const onVis = () => !document.hidden && markRead();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('focus', onVis);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('focus', onVis);
    };
  }, [markRead]);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = dist < 80;
    setShowJump(dist > 400);
    if (atBottom.current) {
      setNewBelow(0);
      markRead();
    }
    if (el.scrollTop < 300 && q.hasNextPage && !q.isFetchingNextPage) void loadOlder();
  };

  /* ───────────── Zu Nachricht springen (Antwortzitat, Suche) ───────────── */
  const jump = useCallback(
    async (match: (m: ChatMessage) => boolean) => {
      for (let i = 0; i < 40; i++) {
        const data = qc.getQueryData<MessagesData>(chatKeys.messages(c.id));
        const found = data?.pages.flatMap((p) => p?.items ?? []).find((m) => isMessage(m) && match(m));
        if (found) {
          // Gescrollt wird erst, wenn React die (evtl. gerade nachgeladene) Nachricht gerendert hat
          setHighlight(found.id);
          setJumpTarget(found.id);
          setTimeout(() => setHighlight((h) => (h === found.id ? null : h)), 2500);
          return;
        }
        const last = data?.pages[data.pages.length - 1];
        if (data && !last?.hasMore) break;
        await loadOlder();
      }
      toast.info('Nachricht nicht mehr vorhanden');
    },
    [qc, c.id, loadOlder],
  );

  useLayoutEffect(() => {
    if (!jumpTarget) return;
    const el = document.getElementById(`msg-${jumpTarget}`);
    if (!el) return; // noch nicht gerendert → nächster Durchlauf (messages ändert sich)
    atBottom.current = false;
    el.scrollIntoView({ block: 'center' });
    setJumpTarget(null);
  }, [jumpTarget, messages]);

  useEffect(() => {
    if (!jumpThread) return;
    setThread(jumpThread);
    if (!jumpSeq) onJumpDone?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpThread]);

  useEffect(() => {
    if (!jumpSeq || !q.data) return;
    void jump((m) => m.seq === jumpSeq).finally(() => onJumpDone?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpSeq, !!q.data]);

  /* ───────────── Aktionen ───────────── */
  const onReply = useCallback((m: ChatMessage) => {
    setEditing(null);
    setReplyTo(m);
  }, []);
  const onEdit = useCallback((m: ChatMessage) => {
    setReplyTo(null);
    setEditing(m);
  }, []);
  const confirmRef = useRef(confirm);
  confirmRef.current = confirm;
  const onDelete = useCallback(
    async (m: ChatMessage) => {
      if (!(await confirmRef.current('Diese Nachricht für alle löschen?', { danger: true }))) return;
      try {
        upsertMessage(qc, await chatApi.remove(m.id));
      } catch (err) {
        toast.error(errorMessage(err));
      }
    },
    [qc],
  );
  const onReact = useCallback(
    (m: ChatMessage, emoji: string) => {
      chatApi
        .react(m.id, emoji)
        .then((msg) => upsertMessage(qc, msg))
        .catch((err) => toast.error(errorMessage(err)));
    },
    [qc],
  );
  const onJump = useCallback((id: string) => void jump((m) => m.id === id), [jump]);
  const onThread = useCallback((m: ChatMessage) => setThread(m.threadRootId ?? m.id), []);

  /* Markierung „wichtig“ und Aufgaben aus Nachrichten */
  const usersRef = useRef(baseUsers);
  usersRef.current = users;
  const titleRef = useRef('');
  const onFlag = useCallback(
    (m: ChatMessage) => {
      const flagged = !m.flagged;
      setMessageFlag(qc, c.id, m.id, flagged);
      chatApi
        .flag(m.id, {
          flagged,
          seq: m.seq,
          senderName: usersRef.current.get(m.senderId ?? '')?.name ?? m.senderName ?? null,
          excerpt: previewOf(bodyOf(m), m.attachments.length),
          messageAt: m.createdAt,
        })
        .then(() => qc.invalidateQueries({ queryKey: chatKeys.flagged }))
        .catch((err) => {
          setMessageFlag(qc, c.id, m.id, !flagged);
          toast.error(errorMessage(err));
        });
    },
    [qc, c.id],
  );
  const taskSource = useCallback(
    (m: ChatMessage): ChatTaskSource => {
      const sender = m.senderId === me ? null : (usersRef.current.get(m.senderId ?? '')?.name ?? m.senderName ?? null);
      return {
        conversationId: c.id,
        conversationTitle: titleRef.current,
        messageId: m.id,
        seq: m.seq,
        // Eigene Nachricht: Rückruf/Antwort gilt dem Gegenüber bzw. der Gruppe
        from: sender ?? titleRef.current,
        excerpt: previewOf(bodyOf(m), m.attachments.length),
      };
    },
    [c.id, me],
  );
  const onTask = useCallback(
    (m: ChatMessage, preset: ChatTaskPreset | null) => {
      if (preset) void createChatTask(qc, taskSource(m), preset, () => navigate('/tasks'));
      else setTaskDialog({ source: taskSource(m) });
    },
    [qc, taskSource, navigate],
  );
  const onMediaLoad = useCallback(() => {
    if (atBottom.current) scrollToBottom();
  }, [scrollToBottom]);

  const editLast = () => {
    if (!caps.edit) return;
    // Umfragen und Sprachnachrichten lassen sich nicht bearbeiten
    const mine = [...messages].reverse().find((m) => m.senderId === me && m.kind === 'text' && !m.deleted && !m.poll && !m.attachments.some((a) => a.voice));
    if (mine) onEdit(mine);
  };

  const setPrefs = async (prefs: ChatConversationPrefs) => {
    try {
      replaceConversation(qc, await chatApi.prefs(c.id, prefs));
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  /* ───────────── Anzeige ───────────── */
  const title = conversationTitle(c, me, users);
  titleRef.current = title;
  const notes = useChatNotes(c, title, users);
  const guestPeer = conversationGuest(c, me, users);
  const other = c.kind === 'direct' ? users.get(otherMember(c, me) ?? '') : undefined;
  const typingIds = useTyping(c.id).filter((id) => id !== me);
  const typingText = useMemo(() => {
    const names = typingIds.map((id) => users.get(id)?.name.split(' ')[0] ?? 'Jemand');
    if (!names.length) return null;
    if (c.kind === 'direct') return 'schreibt …';
    if (names.length === 1) return `${names[0]} schreibt …`;
    if (names.length === 2) return `${names[0]} und ${names[1]} schreiben …`;
    return 'Mehrere Personen schreiben …';
  }, [typingIds, users, c.kind]);

  const onlineCount = c.members.filter((m) => users.get(m.userId)?.online).length;
  const memberCount = c.memberCount ?? c.members.length;
  const subtitle = c.source
    ? c.kind === 'direct'
      ? [other?.online ? PRESENCE_LABEL[presenceOf(other)] : null, c.source.label].filter(Boolean).join(' · ')
      : [c.memberCount ? `${memberCount} ${memberCount === 1 ? 'Mitglied' : 'Mitglieder'}` : null, c.source.context, c.source.label].filter(Boolean).join(' · ')
    : c.kind === 'direct'
      ? other?.disabled
        ? 'Gesperrt'
        : other?.foreign
          ? 'Anderer Mandant – nur lesbar'
          : [statusLine(activeStatus(other)), other?.online ? 'Online' : [other?.jobTitle, other?.department].filter(Boolean).join(' · ') || other?.email || '']
            .filter(Boolean)
            .join(' · ')
      : `${c.members.length} ${c.members.length === 1 ? 'Mitglied' : 'Mitglieder'}${onlineCount ? ` · ${onlineCount} online` : ''}`;

  // Lesestatus unter der letzten eigenen Nachricht
  const lastMine = useMemo(() => [...messages].reverse().find((m) => m.senderId === me && m.kind === 'text' && !m.deleted), [messages, me]);
  const readState = useMemo(() => {
    if (!lastMine || !caps.readReceipts) return null;
    const others = c.members.filter((m) => m.userId !== me);
    if (!others.length) return null;
    const readers = others.filter((m) => m.lastReadSeq >= lastMine.seq);
    if (c.kind === 'direct') return { read: readers.length > 0, label: readers.length ? 'Gelesen' : 'Zugestellt' };
    if (readers.length === others.length) return { read: true, label: 'Von allen gelesen' };
    return { read: false, label: readers.length ? `Gelesen von ${readers.length} von ${others.length}` : 'Zugestellt' };
  }, [lastMine, c.members, c.kind, me, caps.readReceipts]);

  const canModerate = c.kind === 'group' && c.myRole === 'owner';
  // Anrufe laufen im Dienst selbst: Beitreten/Starten öffnet die Unterhaltung dort
  // Adressen kommen vom fremden Dienst: nur http(s) (kein javascript: o. Ä.)
  const callUrl = safeHttpUrl(c.call?.joinUrl) ?? safeHttpUrl(c.source?.callUrl) ?? safeHttpUrl(c.source?.webUrl);
  const webUrl = safeHttpUrl(c.source?.webUrl);
  // Tellr-Anrufe (Modul meet) nur im Tellr-Chat; verbundene Dienste telefonieren im Dienst selbst
  const meet = useFeature('meet') && !c.source;
  const activeCall = useActiveCall();
  const inThisCall = activeCall?.conversationId === c.id;
  const tellrCall = c.call?.tellr ? c.call : null;
  const onJoinCall = useCallback(() => void joinCall(c.id), [c.id]);

  const memberIds = useMemo(() => c.members.map((m) => m.userId), [c.members]);

  return (
    <div className="@container relative flex h-full min-h-0 bg-bg">
      <div
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col"
        onDragOver={(e) => {
          if (!caps.files || !e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node)) return;
          setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragging(false);
          composer.current?.addFiles([...e.dataTransfer.files]);
        }}
      >
        {/* Kopfzeile */}
        <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-surface px-2 sm:px-4">
          {onBack && (
            <IconButton label="Zurück" onClick={onBack}>
              <ArrowLeft className="h-5 w-5" />
            </IconButton>
          )}
          <button type="button" onClick={() => setInfoOpen(true)} className="flex min-w-0 flex-1 items-center gap-3 rounded-lg px-1.5 py-1 text-left hover:bg-hover">
            <ConversationAvatar conversation={c} users={users} me={me} size={36} />
            <span className="min-w-0">
              <span className="flex min-w-0 items-center gap-1.5 text-[15px] font-semibold leading-5">
                {guestPeer && <GuestBadge />}
                <span className="min-w-0 truncate">{title}</span>
              </span>
              <span className={cn('block truncate text-xs', typingText ? 'text-primary' : 'text-muted')}>{typingText ?? subtitle}</span>
            </span>
          </button>
          {meet && !onClose && (
            <>
              <IconButton
                label={inThisCall ? 'Zum Anruf' : tellrCall ? 'Anruf beitreten' : 'Audioanruf starten'}
                onClick={() => void joinCall(c.id)}
                className={cn((tellrCall || inThisCall) && 'text-success hover:text-success')}
              >
                <Phone className="h-[18px] w-[18px]" />
              </IconButton>
              {!tellrCall && !inThisCall && (
                <IconButton label="Videoanruf starten" onClick={() => void joinCall(c.id, { video: true })}>
                  <Video className="h-[18px] w-[18px]" />
                </IconButton>
              )}
            </>
          )}
          {caps.calls && callUrl && !onClose && (
            <IconButton
              label={c.call ? 'Anruf beitreten' : `Anruf in ${c.source ? sourceShort(c.source.type) : 'Mattermost'} starten`}
              onClick={() => openExternal(callUrl)}
              className={cn(c.call && 'text-success hover:text-success')}
            >
              <Phone className="h-[18px] w-[18px]" />
            </IconButton>
          )}
          {!onClose && (
            <>
              <IconButton
                label={c.pinned ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen'}
                onClick={() => void setPrefs({ pinned: !c.pinned })}
                className={cn(c.pinned && 'text-warning hover:text-warning')}
              >
                <Star className={cn('h-[18px] w-[18px]', c.pinned && 'fill-current')} />
              </IconButton>
              <IconButton
                label={c.important ? 'Markierung „wichtig“ entfernen' : 'Als wichtig markieren'}
                onClick={() => void setPrefs({ important: !c.important })}
                className={cn(c.important && 'text-danger hover:text-danger')}
              >
                <Flag className={cn('h-[18px] w-[18px]', c.important && 'fill-current')} />
              </IconButton>
            </>
          )}
          {/* In sehr schmalen Ansichten nur über das Menü der Nachrichten („Ab hier als Notiz speichern“) */}
          {notes && !onClose && (
            <div className="hidden @lg:block">
              <Dropdown
                align="right"
                trigger={
                  <IconButton label="Chat als Notiz speichern" disabled={notes.busy}>
                    {notes.busy ? <Spinner className="h-[18px] w-[18px]" /> : <NotebookPen className="h-[18px] w-[18px]" />}
                  </IconButton>
                }
                items={[{ label: 'Als Notiz speichern:', disabled: true }, ...CHAT_NOTE_PERIODS.map((p) => ({ label: p.label, onClick: () => void notes.savePeriod(p.id) }))]}
              />
            </div>
          )}
          <IconButton label={c.muted ? 'Benachrichtigungen einschalten' : 'Stummschalten'} onClick={() => void setPrefs({ muted: !c.muted })} className={cn(c.muted && 'text-warning')}>
            {c.muted ? <BellOff className="h-[18px] w-[18px]" /> : <Bell className="h-[18px] w-[18px]" />}
          </IconButton>
          {c.source && webUrl && !onClose && (
            <IconButton label={`In ${c.source.label} öffnen`} onClick={() => openExternal(webUrl)}>
              <ExternalLink className="h-[18px] w-[18px]" />
            </IconButton>
          )}
          {onSearch && !onClose && (
            <IconButton label="In dieser Unterhaltung suchen" onClick={onSearch}>
              <Search className="h-[18px] w-[18px]" />
            </IconButton>
          )}
          <IconButton label="Details" onClick={() => setInfoOpen(true)}>
            <Info className="h-[18px] w-[18px]" />
          </IconButton>
          {onClose && (
            <IconButton label="Chat schließen" onClick={onClose}>
              <X className="h-[18px] w-[18px]" />
            </IconButton>
          )}
        </header>

        <ConversationTasksBar tasks={tasksOf(taskIndex.byConversation, c.id)} onJump={onJump} />

        {c.call && !inThisCall && (
          <CallBanner
            call={c.call}
            users={users}
            me={me}
            joinUrl={tellrCall ? null : callUrl}
            onJoin={tellrCall && meet ? onJoinCall : undefined}
            service={c.source?.label ?? 'Mattermost'}
          />
        )}

        {/* Verlauf */}
        <div className="relative min-h-0 flex-1">
          <div ref={scroller} onScroll={onScroll} className="h-full overflow-y-auto overscroll-contain pb-4 pt-2">
            {q.isLoading ? (
              <div className="flex h-full items-center justify-center">
                <Spinner />
              </div>
            ) : q.error ? (
              <div className="p-6 text-center text-sm">
                <div className="text-danger">{errorMessage(q.error)}</div>
                {c.source && webUrl && (
                  <a className="mt-2 inline-flex items-center gap-1 text-primary hover:underline" href={webUrl} target="_blank" rel="noopener noreferrer">
                    In {c.source.type === 'teams' ? 'Teams' : c.source.label} öffnen <ExternalLink className="h-3.5 w-3.5" />
                  </a>
                )}
              </div>
            ) : (
              <>
                {q.hasNextPage ? (
                  <div className="flex h-10 items-center justify-center">{q.isFetchingNextPage && <Spinner className="h-4 w-4" />}</div>
                ) : (
                  <div className="flex flex-col items-center gap-2 px-6 pb-4 pt-8 text-center">
                    <ConversationAvatar conversation={c} users={users} me={me} size={64} />
                    <div className="flex max-w-full items-center gap-1.5 text-base font-semibold">
                      {guestPeer && <GuestBadge />}
                      <span className="min-w-0 truncate">{title}</span>
                    </div>
                    <div className="max-w-sm text-sm text-muted">
                      {c.kind === 'direct' ? `Das ist der Anfang deiner Unterhaltung mit ${title}.` : c.description || `Willkommen in der Gruppe „${title}“.`}
                    </div>
                    {c.source && <div className="text-xs text-subtle">Unterhaltung aus {c.source.label}</div>}
                  </div>
                )}

                {/* Je Tag ein eigener Abschnitt: die Datums-Pille klebt nur innerhalb ihres Tages
                    und wird vom nächsten Tag weggeschoben, statt sich oben zu stapeln */}
                {dayGroups(messages).map((day) => (
                  <section key={new Date(day[0]!.m.createdAt).toDateString()}>
                    <div className="sticky top-0 z-[5] flex justify-center py-2">
                      <span className="rounded-full border border-border bg-surface/90 px-3 py-0.5 text-[11px] font-medium text-muted shadow-soft backdrop-blur">{dayLabel(day[0]!.m.createdAt)}</span>
                    </div>
                    {day.map(({ m, i }) => {
                      const prev = messages[i - 1];
                      const first =
                        i === day[0]!.i ||
                        !prev ||
                        m.id === dividerId ||
                        prev.kind !== 'text' ||
                        prev.senderId !== m.senderId ||
                        new Date(m.createdAt).getTime() - new Date(prev.createdAt).getTime() > GROUP_GAP_MS;
                      return (
                        <Fragment key={m.id}>
                          {m.id === dividerId && (
                            <div className="my-2 flex items-center gap-3 px-5 text-[11px] font-semibold uppercase tracking-wide text-danger">
                              <span className="h-px flex-1 bg-danger/40" />
                              Neue Nachrichten
                              <span className="h-px flex-1 bg-danger/40" />
                            </div>
                          )}
                          <MessageItem
                            message={m}
                            me={me}
                            users={users}
                            isGroup={c.kind === 'group'}
                            first={first}
                            canModerate={canModerate}
                            readState={m.id === lastMine?.id ? readState : null}
                            highlighted={highlight === m.id}
                            caps={caps}
                            onReply={onReply}
                            onEdit={onEdit}
                            onDelete={onDelete}
                            onReact={onReact}
                            onJump={onJump}
                            onMediaLoad={onMediaLoad}
                            callJoinUrl={c.call && !tellrCall ? callUrl : null}
                            onJoinCall={tellrCall && meet ? onJoinCall : undefined}
                            onFlag={onFlag}
                            onTask={guest ? undefined : onTask}
                            onNote={notes?.saveMessage}
                            tasks={tasksOf(taskIndex.byMessage, m.id)}
                            onThread={caps.threads ? onThread : undefined}
                            memberIds={memberIds}
                          />
                        </Fragment>
                      );
                    })}
                  </section>
                ))}
              </>
            )}
          </div>

          {(showJump || newBelow > 0) && (
            <button
              type="button"
              onClick={() => scrollToBottom(true)}
              className="absolute bottom-4 right-4 flex h-10 animate-scale-in items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-sm font-medium shadow-pop hover:bg-hover"
            >
              <ArrowDown className="h-4 w-4" />
              {newBelow > 0 ? `${newBelow} neu` : 'Ans Ende'}
            </button>
          )}
        </div>

        {/* Direktnachricht mit einer Person aus einem anderen Mandanten: nur noch lesbar (der Server lehnt Neues ab) */}
        {!c.source && c.kind === 'direct' && other?.foreign ? (
          <div className="border-t border-border px-4 py-3 text-center text-sm text-muted">
            {other.name} gehört zu einem anderen Mandanten – die Unterhaltung bleibt lesbar, neue Nachrichten sind nicht möglich.
          </div>
        ) : (
          <Composer
            key={c.id}
            ref={composer}
            conversationId={c.id}
            me={me}
            users={users}
            replyTo={replyTo}
            onCancelReply={() => setReplyTo(null)}
            editing={editing}
            onCancelEdit={() => setEditing(null)}
            onEditLast={editLast}
            onSent={() => scrollToBottom()}
            caps={caps}
            kind={c.kind}
            source={c.source?.type}
            onPoll={caps.polls ? setPollKind : undefined}
          />
        )}

        {dragging && (
          <div className="pointer-events-none absolute inset-2 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-primary bg-primary-soft/90 text-primary">
            <Upload className="h-8 w-8" />
            <span className="text-sm font-medium">Dateien zum Senden hier ablegen</span>
          </div>
        )}

        {infoOpen && <ConversationInfo conversation={c} onClose={() => setInfoOpen(false)} />}
        {taskDialog && <ChatTaskDialog source={taskDialog.source} onClose={() => setTaskDialog(null)} onShow={() => navigate('/tasks')} />}
        {pollKind && <PollDialog conversationId={c.id} me={me} initialKind={pollKind} onClose={() => setPollKind(null)} onCreated={() => scrollToBottom()} />}
        {dialog}
      </div>
      {thread && caps.threads && (
        <ThreadPanel
          key={thread}
          rootId={thread}
          conversation={c}
          title={title}
          me={me}
          users={users}
          caps={caps}
          canModerate={canModerate}
          onClose={() => setThread(null)}
          onDelete={onDelete}
          onReact={onReact}
          onFlag={onFlag}
          onTask={guest ? undefined : onTask}
          notes={notes}
        />
      )}
    </div>
  );
}

/** Hinweis auf einen laufenden Anruf mit Teilnehmenden und "Beitreten" */
function CallBanner({
  call,
  users,
  me,
  joinUrl,
  onJoin,
  service,
}: {
  call: ChatCall;
  users: Map<string, ChatUser>;
  me?: string;
  joinUrl: string | null;
  /** Tellr-Anruf: in Tellr beitreten */
  onJoin?: () => void;
  service: string;
}) {
  const names = call.participantIds.map((id) => userName(id, users, me).split(' ')[0]!);
  const who = names.length ? (names.length > 3 ? `${names.slice(0, 3).join(', ')} und ${names.length - 3} weitere` : names.join(', ')) : null;
  return (
    <div className="flex shrink-0 items-center gap-3 border-b border-border bg-success/10 px-3 py-2 sm:px-5">
      <span className="relative flex h-2.5 w-2.5 shrink-0">
        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-success opacity-60" />
        <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-success" />
      </span>
      <span className="min-w-0 flex-1 text-sm">
        <span className="font-medium">Anruf läuft</span>
        <span className="text-muted"> · seit {timeOf(call.startedAt)}</span>
        {who && <span className="block truncate text-xs text-muted">Dabei: {who}</span>}
      </span>
      {onJoin ? (
        <Button size="sm" variant="primary" icon={<Phone className="h-4 w-4" />} onClick={onJoin}>
          Beitreten
        </Button>
      ) : joinUrl && (
        <Button size="sm" variant="primary" icon={<Phone className="h-4 w-4" />} onClick={() => openExternal(joinUrl)} title={`Öffnet den Anruf in ${service}`}>
          Beitreten
        </Button>
      )}
    </div>
  );
}
