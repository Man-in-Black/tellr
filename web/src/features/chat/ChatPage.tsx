import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownUp, Bell, BellOff, CheckCheck, ChevronDown, Copy, Flag, ListPlus, ListTodo, Lock, LogOut, Mail, MailOpen, MessageSquare, MessageSquareText, X, MessageSquarePlus, MessagesSquare, Phone, Search, SlidersHorizontal, Star, Users, UserRound, Zap } from 'lucide-react';
import type { ChatCategory, ChatConversation, ChatConversationPrefs, ChatRevokedConversation, ChatUser, Task } from '@tellr/shared';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { Combobox, type ComboItem } from '@/components/ui/Combobox';
import { Button, Dropdown, EmptyState, IconButton, Input, Spinner, copyText, useConfirm, useContextMenu, type MenuItem } from '@/components/ui';
import { canCompose, openCompose } from '@/features/mail/compose-api';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { cn, formatListDate } from '@/lib/utils';
import { useIsMobile } from '@/lib/useIsMobile';
import { useSwipeNav } from '@/lib/gestures';
import { useAppInfo, useFeature } from '@/lib/queries';
import { GuestBadge } from '@/components/GuestBadge';
import { startAdhocMeeting } from '@/features/meet/store';
import {
  chatApi,
  chatKeys,
  chatPath,
  conversationGuest,
  conversationTitle,
  isImportant,
  otherMember,
  patchConversations,
  replaceConversation,
  sourceShort,
  useCategories,
  useChatSearch,
  useChatSettings,
  useConnections,
  useConversations,
  useFlaggedMessages,
  useMe,
  useRevokedConversations,
  useTyping,
  useUserMap,
  unreadOf,
  type ChatSearchScope,
} from './api';
import { ChatTaskDialog, ChatTaskLine, chatTaskMenuItems, createChatTask, tasksOf, useChatTaskIndex, type ChatTaskPreset, type ChatTaskSource } from './chat-tasks';
import { TaskHint } from '@/features/tasks/linked-tasks';
import { ConversationAvatar } from './components';
import { ConversationView } from './ConversationView';
import { bodyOf, previewOf, systemText } from './format';
import { NewChatDialog, type NewChatMode } from './NewChatDialog';
import { rememberChatView } from './last-view';
import { MyStatusButton, StatusEmoji } from './status';

export default function ChatPage() {
  const params = useParams();
  const id = (params['*'] ?? '').split('/')[0] || null;
  const [searchParams, setSearchParams] = useSearchParams();
  const jumpSeq = Number(searchParams.get('m')) || null;
  const jumpThread = searchParams.get('t') || null;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isMobile = useIsMobile();
  // Unterhaltung merken, damit „Chat“ in der Navigation später hierher zurückführt
  useEffect(() => rememberChatView(id ? chatPath(id) : '/chat'), [id]);
  // Mobil: in einer Unterhaltung nach rechts wischen = zurück zur Übersicht
  const detailBox = useRef<HTMLDivElement>(null);
  useSwipeNav(detailBox, { onSwipeRight: () => navigate('/chat'), onEdgeBack: () => navigate('/chat') }, isMobile && !!id);
  const [newChat, setNewChat] = useState<NewChatMode | null>(null);
  const guest = !!useAppInfo().data?.user?.isGuest;
  const { data: list, isLoading, error } = useConversations();

  // Unterhaltung nicht in der Liste (z. B. leere Direktnachricht eines anderen) → einzeln laden
  const fromList = list?.find((c) => c.id === id);
  const single = useQuery({
    queryKey: ['chat', 'conversation', id],
    queryFn: () => api<ChatConversation>(`/chat/conversations/${encodeURIComponent(id ?? '')}`),
    enabled: !!id && !!list && !fromList,
    retry: false,
  });
  useEffect(() => {
    if (single.data && !fromList) replaceConversation(qc, single.data);
  }, [single.data, fromList, qc]);
  const conversation = fromList ?? single.data ?? null;

  const listPane = (
    <ConversationList
      list={list}
      loading={isLoading}
      error={error}
      activeId={id}
      onNew={setNewChat}
      onOpen={(cid, seq, thread) => navigate(chatPath(cid, seq, thread))}
    />
  );

  const detail = conversation ? (
    <ErrorBoundary key={conversation.id} label="Unterhaltung">
      <ConversationView
        conversation={conversation}
        onBack={isMobile ? () => navigate('/chat') : undefined}
        jumpSeq={jumpSeq}
        jumpThread={jumpThread}
        onJumpDone={() => setSearchParams({}, { replace: true })}
        // Suche links auf diese Unterhaltung eingrenzen (mobil zurück zur Liste, dort sitzt die Suche)
        onSearch={() => navigate(`${isMobile ? '/chat' : chatPath(conversation.id)}?in=${encodeURIComponent(conversation.id)}`)}
      />
    </ErrorBoundary>
  ) :id && (single.isLoading || isLoading) ? (
    <div className="flex h-full items-center justify-center">
      <Spinner />
    </div>
  ) : id ? (
    <EmptyState icon={<MessagesSquare />} title="Unterhaltung nicht gefunden">
      Die Unterhaltung existiert nicht oder du bist kein Mitglied mehr.
    </EmptyState>
  ) : (
    <EmptyState icon={<MessagesSquare />} title="Team-Chat">
      <p>Wähle links eine Unterhaltung aus oder starte eine neue – mit einzelnen Kolleginnen und Kollegen oder als Gruppe.</p>
      <p className="mt-2 text-xs">Mattermost und Nextcloud Talk lassen sich unter Einstellungen → Chat zusätzlich anbinden.</p>
      <div className="mt-4 flex justify-center gap-2">
        <Button icon={<UserRound className="h-4 w-4" />} onClick={() => setNewChat('direct')}>
          Direktnachricht
        </Button>
        {!guest && (
          <Button variant="primary" icon={<Users className="h-4 w-4" />} onClick={() => setNewChat('group')}>
            Gruppe erstellen
          </Button>
        )}
      </div>
    </EmptyState>
  );

  return (
    <>
      {isMobile ? (
        <div ref={detailBox} className="h-full min-h-0">
          {id ? detail : listPane}
        </div>
      ) : (
        <div className="flex h-full min-h-0">
          <aside className="flex w-[clamp(280px,30%,360px)] shrink-0 flex-col border-r border-border bg-surface">{listPane}</aside>
          <section className="min-h-0 min-w-0 flex-1 bg-bg">{detail}</section>
        </div>
      )}
      {newChat && <NewChatDialog mode={newChat} onClose={() => setNewChat(null)} />}
    </>
  );
}

/* ═════════════════════════════ Liste ═════════════════════════════ */

/** Ungelesenes in der Unterhaltung (inkl. Antworten in gefolgten Threads) */
const hasUnread = (c: ChatConversation) => unreadOf(c) > 0 || (c.threadUnread ?? 0) > 0;

/** Gehört die Unterhaltung zum Dienst-Filter ('all', 'tellr', 'important' oder Verbindungs-ID)? */
const inSource = (c: ChatConversation, id: string) =>
  id === 'all' || (id === 'important' ? isImportant(c) : id === 'tellr' ? !c.source : c.source?.connectionId === id);

export function ConversationList({
  list,
  loading,
  error,
  activeId,
  onNew,
  onOpen,
  headerExtra,
}: {
  list?: ChatConversation[];
  loading: boolean;
  error: unknown;
  activeId: string | null;
  onNew(mode: NewChatMode): void;
  /** Unterhaltung öffnen; seq = zu Nachricht springen, thread = Thread dieser Nachricht öffnen */
  onOpen(id: string, seq?: number, thread?: string): void;
  /** Zusätzliche Knöpfe im Kopf (z. B. im Panel der Seitenleiste „Im Chat öffnen“) */
  headerExtra?: ReactNode;
}) {
  const me = useMe();
  const users = useUserMap();
  const meetEnabled = useFeature('meet');
  // Gäste legen keine Gruppen an (der Server lehnt es ab)
  const isGuest = !!useAppInfo().data?.user?.isGuest;
  const { data: connections } = useConnections();
  /** 'all' | 'tellr' | 'important' | Verbindungs-ID */
  const [source, setSource] = useState('all');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  /** Nachrichtensuche eingrenzen: in einer Unterhaltung und/oder mit einer Person */
  const [scope, setScope] = useState<ChatSearchScope>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const scoped = !!(scope.conversationId || scope.userId);
  const searchInput = useRef<HTMLInputElement>(null);
  const searchWithin = (next: ChatSearchScope) => {
    setScope(next);
    setFiltersOpen(true);
    requestAnimationFrame(() => searchInput.current?.focus());
  };
  // „Alle Chat-Treffer“ aus der zentralen Suche: /chat?q=… belegt die Suche vor, ?in=…/?with=… die Eingrenzung
  // (nur im Chat-Bereich, nicht im Seitenpanel)
  const location = useLocation();
  const [urlParams, setUrlParams] = useSearchParams();
  const onChat = location.pathname.startsWith('/chat');
  const urlQ = onChat ? urlParams.get('q') : null;
  const urlIn = onChat ? urlParams.get('in') : null;
  const urlWith = onChat ? urlParams.get('with') : null;
  useEffect(() => {
    if (urlQ === null && urlIn === null && urlWith === null) return;
    if (urlQ !== null) setQ(urlQ);
    if (urlIn !== null || urlWith !== null) searchWithin({ conversationId: urlIn || undefined, userId: urlWith || undefined });
    setUrlParams(
      (p) => {
        const next = new URLSearchParams(p);
        for (const k of ['q', 'in', 'with']) next.delete(k);
        return next;
      },
      { replace: true },
    );
  }, [urlQ, urlIn, urlWith, setUrlParams]);
  const hits = useChatSearch(debounced, scope);

  /* Rechtsklick auf eine Unterhaltung */
  const qc = useQueryClient();
  const navigate = useNavigate();
  const ctx = useContextMenu();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const guard = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  const setPrefs = (c: ChatConversation, prefs: ChatConversationPrefs) =>
    void guard(async () => replaceConversation(qc, await chatApi.prefs(c.id, prefs)));
  /** Lokal als gelesen vermerken (inkl. Threads; Zähler an den Ausgangsnachrichten neu laden) */
  const applyReadLocal = (ids: Set<string>) => {
    for (const c of list ?? []) if (ids.has(c.id) && c.threadUnread) void qc.invalidateQueries({ queryKey: chatKeys.messages(c.id) });
    patchConversations(qc, (l) => l.map((x) => (ids.has(x.id) ? { ...x, unread: 0, markedUnread: false, threadUnread: 0 } : x)));
  };
  const markRead = (c: ChatConversation) =>
    void guard(async () => {
      await chatApi.read(c.id, undefined, { threads: true });
      applyReadLocal(new Set([c.id]));
    });
  /** Mehrere Unterhaltungen als gelesen markieren (Abschnitt, Dienst-Filter, ganze Liste) */
  const markAllRead = async (items: ChatConversation[]) => {
    const todo = items.filter(hasUnread);
    if (!todo.length) return;
    const done = new Set<string>();
    let firstError: unknown;
    const queue = [...todo];
    // Höchstens 4 gleichzeitig (verbundene Dienste werden je Unterhaltung angesprochen)
    await Promise.all(
      Array.from({ length: Math.min(4, queue.length) }, async () => {
        for (let c = queue.shift(); c; c = queue.shift()) {
          try {
            await chatApi.read(c.id, undefined, { threads: true });
            done.add(c.id);
          } catch (err) {
            firstError ??= err;
          }
        }
      }),
    );
    applyReadLocal(done);
    if (firstError) toast.error(`${todo.length - done.size} Unterhaltung${todo.length - done.size === 1 ? '' : 'en'} nicht als gelesen markiert: ${errorMessage(firstError)}`);
  };
  const readAllMenu = (items: ChatConversation[]): MenuItem[] => [
    { label: 'Alle als gelesen markieren', icon: <CheckCheck />, disabled: !items.some(hasUnread), onClick: () => void markAllRead(items) },
  ];
  const markUnread = (c: ChatConversation) => {
    patchConversations(qc, (l) => l.map((x) => (x.id === c.id ? { ...x, markedUnread: true } : x)));
    void guard(async () => replaceConversation(qc, await chatApi.prefs(c.id, { markedUnread: true })));
  };

  /* Aufgaben aus der Unterhaltung (Bezug: letzte Nachricht des Gegenübers) */
  const [taskDialog, setTaskDialog] = useState<ChatTaskSource | null>(null);
  const taskSource = (c: ChatConversation): ChatTaskSource => {
    const title = conversationTitle(c, me, users);
    const last = c.lastMessage && c.lastMessage.kind === 'text' && !c.lastMessage.deleted ? c.lastMessage : null;
    const fromOther = last && last.senderId !== me ? last : null;
    return {
      conversationId: c.id,
      conversationTitle: title,
      messageId: fromOther?.id,
      seq: fromOther?.seq,
      from: fromOther ? (users.get(fromOther.senderId ?? '')?.name ?? fromOther.senderName ?? title) : title,
      excerpt: fromOther ? previewOf(bodyOf(fromOther), fromOther.attachments.length) : undefined,
    };
  };
  const onTask = (c: ChatConversation, preset: ChatTaskPreset | null) => {
    if (preset) void createChatTask(qc, taskSource(c), preset, () => navigate('/tasks'));
    else setTaskDialog(taskSource(c));
  };
  const leave = (c: ChatConversation) =>
    void guard(async () => {
      if (!me || !(await confirm(`Gruppe „${c.name ?? 'Gruppe'}“ verlassen? Du erhältst danach keine Nachrichten mehr.`, { danger: true }))) return;
      await chatApi.removeMember(c.id, me);
      patchConversations(qc, (l) => l.filter((x) => x.id !== c.id));
      qc.removeQueries({ queryKey: chatKeys.messages(c.id) });
      if (c.id === activeId) navigate('/chat');
    });
  const conversationMenu = (c: ChatConversation): MenuItem[] => {
    const title = conversationTitle(c, me, users);
    const other = c.kind === 'direct' ? users.get(otherMember(c, me) ?? '') : undefined;
    const email = other?.email;
    return [
      { label: 'Öffnen', icon: <MessageSquare />, onClick: () => onOpen(c.id) },
      { label: 'In dieser Unterhaltung suchen', icon: <Search />, onClick: () => searchWithin({ conversationId: c.id }) },
      ...(other ? [{ label: `Alle Nachrichten mit ${other.name} suchen`, icon: <UserRound />, onClick: () => searchWithin({ userId: other.id }) }] : []),
      hasUnread(c)
        ? { label: 'Als gelesen markieren', icon: <CheckCheck />, onClick: () => markRead(c) }
        : { label: 'Als ungelesen markieren', icon: <MailOpen />, onClick: () => markUnread(c) },
      { divider: true, label: '' },
      { label: c.important ? 'Markierung „wichtig“ entfernen' : 'Als wichtig markieren', icon: <Flag />, onClick: () => setPrefs(c, { important: !c.important }) },
      { label: c.pinned ? 'Aus Favoriten entfernen' : 'Zu Favoriten hinzufügen', icon: <Star />, onClick: () => setPrefs(c, { pinned: !c.pinned }) },
      { label: c.muted ? 'Benachrichtigungen einschalten' : 'Stummschalten', icon: c.muted ? <Bell /> : <BellOff />, onClick: () => setPrefs(c, { muted: !c.muted }) },
      ...(isGuest ? [] : [{ divider: true, label: '' }, ...chatTaskMenuItems((preset) => onTask(c, preset), <ListPlus />)]),
      { divider: true, label: '' },
      ...(email && canCompose() ? [{ label: 'E-Mail schreiben', icon: <Mail />, onClick: () => openCompose({ to: [{ name: other?.name, address: email }] }) }] : []),
      ...(email ? [{ label: 'E-Mail-Adresse kopieren', icon: <Copy />, onClick: () => void copyText(email, 'Adresse kopiert') }] : []),
      { label: 'Namen kopieren', icon: <Copy />, onClick: () => void copyText(title, 'Name kopiert') },
      // Gruppen verbundener Dienste werden dort verwaltet
      ...(c.kind === 'group' && !c.source ? [{ divider: true, label: '' }, { label: 'Gruppe verlassen', icon: <LogOut />, danger: true, onClick: () => leave(c) }] : []),
    ];
  };

  const { settings, update: updateSettings } = useChatSettings();
  const sortMode = settings.listSort;
  const { data: allCategories } = useCategories(!!connections?.some((c) => c.type === 'mattermost'));
  // Abschnitte wie im Dienst nur, wenn genau eine Mattermost-Verbindung gefiltert ist
  const categories = useMemo(() => (allCategories ?? []).filter((c) => c.connectionId === source), [allCategories, source]);
  const [collapsed, setCollapsed] = useCollapsedSections();

  const filtered = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    return (list ?? [])
      .filter((c) => inSource(c, source))
      .filter((c) => {
        if (!term) return true;
        const names = c.members.map((m) => users.get(m.userId)?.name ?? '').join(' ');
        return `${conversationTitle(c, me, users)} ${names}`.toLocaleLowerCase('de').includes(term);
      });
  }, [list, q, users, me, source]);

  // Gruppen, aus denen man entfernt wurde: nur noch als Hinweis, gehören zum Tellr-Chat
  const { data: revokedAll } = useRevokedConversations();
  const revoked = useMemo(() => {
    const term = q.trim().toLocaleLowerCase('de');
    if (source !== 'all' && source !== 'tellr') return [];
    return (revokedAll ?? []).filter((r) => !term || (r.name ?? '').toLocaleLowerCase('de').includes(term));
  }, [revokedAll, q, source]);

  /** Ungelesene je Filter (ohne stummgeschaltete), für die Zähler an den Dienst-Filtern */
  const unreadBySource = useMemo(() => {
    const counts = new Map<string, number>();
    const add = (key: string, n: number) => counts.set(key, (counts.get(key) ?? 0) + n);
    for (const c of list ?? []) {
      const n = unreadOf(c);
      if (c.muted || n <= 0) continue;
      add('all', n);
      add(c.source ? c.source.connectionId : 'tellr', n);
    }
    return counts;
  }, [list]);

  /** Filter „Wichtig“: markierte Unterhaltungen plus Liste der markierten Nachrichten */
  const importantCount = useMemo(() => (list ?? []).filter(isImportant).length, [list]);
  const flagged = useFlaggedMessages(source === 'important');

  /* Auswahl für die eingegrenzte Suche: Tellr zuerst, dann die Verbindungen in ihrer Reihenfolge */
  const sourceKey = (id: string) => (id.startsWith('x~') ? (id.split('~')[1] ?? '') : 'tellr');
  const sourceOrder = (key: string) => (key === 'tellr' ? 0 : 1 + (connections?.findIndex((c) => c.id === key) ?? 0));
  const sourceLabel = (key: string) => (key === 'tellr' ? 'Tellr' : (connections?.find((c) => c.id === key)?.label ?? 'Verbunden'));
  const grouped = !!connections?.length;
  const byGroup = (items: (ComboItem & { key: string })[]): ComboItem[] =>
    items
      .sort((a, b) => sourceOrder(a.key) - sourceOrder(b.key) || a.label.localeCompare(b.label, 'de'))
      .map(({ key, ...it }) => ({ ...it, group: grouped ? sourceLabel(key) : undefined }));
  const scopeConversations = useMemo(
    (): ComboItem[] => [
      { id: '', label: 'Alle Unterhaltungen' },
      ...byGroup((list ?? []).map((c) => ({ id: c.id, key: sourceKey(c.id), label: conversationTitle(c, me, users), hint: c.kind === 'direct' ? 'Direkt' : undefined }))),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, me, users, connections],
  );
  // Mit eingegrenzter Unterhaltung nur Personen desselben Dienstes (Tellr-Personen kommen in Mattermost & Co. nicht vor)
  const scopePeople = useMemo((): ComboItem[] => {
    const only = scope.conversationId ? sourceKey(scope.conversationId) : null;
    const people = [...users.values()].filter((u) => u.id !== me && (!only || sourceKey(u.id) === only));
    return [
      { id: '', label: 'Alle Personen' },
      ...byGroup(people.map((u) => ({ id: u.id, key: sourceKey(u.id), label: u.name || u.email || 'Unbekannt', search: u.email, hint: u.guest ? 'Gast' : undefined }))),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [users, me, scope.conversationId, connections]);
  const scopeTitle = useMemo(() => {
    const conv = scope.conversationId ? scopeConversations.find((i) => i.id === scope.conversationId)?.label : null;
    const person = scope.userId ? (users.get(scope.userId)?.name ?? null) : null;
    return [conv && `in „${conv}“`, person && `mit ${person}`].filter(Boolean).join(' ');
  }, [scope, scopeConversations, users]);

  const sections = useMemo((): Section[] => {
    const sortBy = (items: ChatConversation[], mode: ChatCategory['sorting']) => {
      if (mode === 'manual') return items;
      const copy = [...items];
      if (mode === 'alpha') return copy.sort((a, b) => conversationTitle(a, me, users).localeCompare(conversationTitle(b, me, users), 'de'));
      return copy.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    };
    // Suche und „Wichtig“: eine flache Liste
    if (q.trim() || source === 'important') return [{ key: source === 'important' ? 'important' : 'search', title: null, items: sortBy(filtered, sortMode) }];
    // Mattermost: Abschnitte, Reihenfolge und Sortierung wie im echten Client
    if (categories.length) {
      const byId = new Map(filtered.map((c) => [c.id, c]));
      const used = new Set<string>();
      const out: Section[] = [];
      for (const cat of categories) {
        const items = cat.conversationIds.map((id) => byId.get(id)).filter((c): c is ChatConversation => !!c && !used.has(c.id));
        items.forEach((c) => used.add(c.id));
        if (!items.length) continue;
        out.push({ key: cat.id, title: cat.name, context: cat.context, items: sortBy(items, cat.sorting), defaultCollapsed: cat.collapsed });
      }
      const rest = filtered.filter((c) => !used.has(c.id));
      if (rest.length) out.push({ key: `${source}:rest`, title: 'Weitere', items: sortBy(rest, 'recent') });
      return out;
    }
    // Sonst: Favoriten oben, darunter alle übrigen
    const favorites = filtered.filter((c) => c.pinned);
    const others = filtered.filter((c) => !c.pinned);
    if (!favorites.length) return [{ key: 'all', title: null, items: sortBy(others, sortMode) }];
    return [
      { key: 'favorites', title: 'Favoriten', items: sortBy(favorites, sortMode) },
      ...(others.length ? [{ key: 'others', title: 'Unterhaltungen', items: sortBy(others, sortMode) }] : []),
    ];
  }, [filtered, categories, q, sortMode, me, users, source]);

  const convMap = useMemo(() => new Map((list ?? []).map((c) => [c.id, c])), [list]);

  /** Offene Aufgaben aus dem Chat: Abschnitt „Aufgaben“ über den Favoriten (folgt dem Dienst-Filter) */
  const taskIndex = useChatTaskIndex();
  const chatTasks = useMemo(
    () =>
      taskIndex.all.filter((t) => {
        if (source === 'all') return true;
        const c = convMap.get(t.chatRef!.conversationId);
        if (!c) return false;
        if (source === 'important') return isImportant(c);
        return source === 'tellr' ? !c.source : c.source?.connectionId === source;
      }),
    [taskIndex.all, convMap, source],
  );
  const tasksCollapsed = collapsed['chat-tasks'] ?? false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-14 shrink-0 items-center gap-2 border-b border-border px-4" onContextMenu={(e) => ctx.open(e, () => readAllMenu(list ?? []))}>
        <h1 className="text-[15px] font-semibold tracking-tight">Chat</h1>
        <MyStatusButton />
        <span className="flex-1" />
        <Dropdown
          align="right"
          trigger={
            <IconButton label="Sortierung">
              <ArrowDownUp className="h-[18px] w-[18px]" />
            </IconButton>
          }
          items={[
            { label: 'Neueste zuerst', checked: sortMode === 'recent', onClick: () => void updateSettings({ listSort: 'recent' }) },
            { label: 'Alphabetisch', checked: sortMode === 'alpha', onClick: () => void updateSettings({ listSort: 'alpha' }) },
            ...(categories.length
              ? [{ divider: true, label: '' }, { label: <span className="block whitespace-normal text-xs text-muted">Die Abschnitte folgen der Sortierung aus Mattermost</span>, disabled: true }]
              : []),
          ]}
        />
        <Dropdown
          align="right"
          trigger={
            <IconButton label="Neue Unterhaltung" variant="soft" className="text-primary hover:text-primary">
              <MessageSquarePlus className="h-[18px] w-[18px]" />
            </IconButton>
          }
          items={[
            { label: 'Neue Direktnachricht', icon: <UserRound />, onClick: () => onNew('direct') },
            ...(isGuest ? [] : [{ label: 'Neue Gruppe', icon: <Users />, onClick: () => onNew('group') }]),
            ...(meetEnabled && !isGuest
              ? [{ divider: true, label: '' }, { label: 'Spontanmeeting starten', icon: <Zap />, onClick: () => void startAdhocMeeting({ video: true }) }]
              : []),
          ]}
        />
        {headerExtra}
      </div>
      <div className="shrink-0 p-3 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input
            ref={searchInput}
            className="pl-8 pr-9"
            placeholder={scoped ? 'Nachrichten durchsuchen' : 'Unterhaltungen & Nachrichten suchen'}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <button
            type="button"
            title={filtersOpen || scoped ? 'Eingrenzung aufheben' : 'Suche auf Unterhaltung oder Person eingrenzen'}
            aria-label="Suche eingrenzen"
            aria-pressed={filtersOpen || scoped}
            onClick={() => {
              if (filtersOpen || scoped) {
                setFiltersOpen(false);
                setScope({});
              } else setFiltersOpen(true);
            }}
            className={cn(
              'absolute right-1 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-md text-muted transition-colors hover:bg-hover hover:text-fg',
              (filtersOpen || scoped) && 'bg-primary-soft text-primary hover:text-primary',
            )}
          >
            <SlidersHorizontal className="h-4 w-4" />
          </button>
        </div>
        {(filtersOpen || scoped) && (
          <div className="mt-2 grid gap-1.5">
            <Combobox
              items={scopeConversations}
              value={scope.conversationId ?? ''}
              onChange={(id) =>
                setScope((s) => ({
                  conversationId: id || undefined,
                  // Person aus einem anderen Dienst passt nicht mehr zur Unterhaltung
                  userId: s.userId && (!id || sourceKey(id) === sourceKey(s.userId)) ? s.userId : undefined,
                }))
              }
              placeholder="In allen Unterhaltungen"
              display={(i) => (i.id ? `In: ${i.label}` : 'In allen Unterhaltungen')}
              ariaLabel="Suche auf eine Unterhaltung eingrenzen"
              searchPlaceholder="Unterhaltung suchen …"
              dots={false}
              className="h-8 text-xs"
            />
            <Combobox
              items={scopePeople}
              value={scope.userId ?? ''}
              onChange={(id) => setScope((s) => ({ ...s, userId: id || undefined }))}
              placeholder="Mit allen Personen"
              display={(i) => (i.id ? `Mit: ${i.label}` : 'Mit allen Personen')}
              ariaLabel="Suche auf eine Person eingrenzen"
              searchPlaceholder="Person suchen …"
              dots={false}
              className="h-8 text-xs"
            />
          </div>
        )}
        {(!!connections?.length || importantCount > 0 || source === 'important') && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[
              { id: 'all', label: 'Alle' },
              ...(connections?.length ? [{ id: 'tellr', label: 'Tellr' }, ...connections.map((c) => ({ id: c.id, label: c.label }))] : []),
              ...(importantCount > 0 || source === 'important' ? [{ id: 'important', label: 'Wichtig' }] : []),
            ].map((f) => {
              const unread = unreadBySource.get(f.id) ?? 0;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setSource(f.id)}
                  onContextMenu={(e) => ctx.open(e, () => readAllMenu((list ?? []).filter((c) => inSource(c, f.id))))}
                  title={unread ? `${f.label} · ${unread} ungelesen` : f.label}
                  className={cn(
                    'flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors',
                    source === f.id ? 'border-primary/40 bg-primary-soft text-primary' : 'border-border text-muted hover:bg-hover',
                  )}
                >
                  {f.id === 'important' && <Flag className="h-3 w-3 shrink-0 fill-current text-danger" />}
                  <span className="truncate">{f.label}</span>
                  {f.id === 'important' && importantCount > 0 && <span className="shrink-0 tabular-nums text-subtle">{importantCount}</span>}
                  {unread > 0 && (
                    <span className="shrink-0 rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 tabular-nums text-primary-fg">
                      {unread > 99 ? '99+' : unread}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" onContextMenu={(e) => !scoped && ctx.open(e, () => readAllMenu(filtered))}>
        {scoped ? (
          debounced.length < 2 && (
            <div className="px-3 py-4 text-center text-sm text-muted">
              Suchbegriff eingeben, um Nachrichten {scopeTitle || 'gezielt'} zu finden.
              {scope.userId && !scope.conversationId && <span className="mt-1 block text-xs text-subtle">Gefunden werden ihre Nachrichten überall und eure Direktnachricht.</span>}
            </div>
          )
        ) : loading ? (
          <div className="flex justify-center p-6">
            <Spinner />
          </div>
        ) : error ? (
          <div className="p-4 text-sm text-danger">{errorMessage(error)}</div>
        ) : source === 'important' && !filtered.length && !flagged.data?.length ? (
          <EmptyState icon={<Flag />} title="Nichts als wichtig markiert">
            Unterhaltungen per Rechtsklick, einzelne Nachrichten über das Fähnchen markieren.
          </EmptyState>
        ) : !list?.length && !revoked.length ? (
          <EmptyState icon={<MessagesSquare />} title="Noch keine Unterhaltungen">
            <Button variant="primary" size="sm" className="mt-2" icon={<MessageSquarePlus className="h-4 w-4" />} onClick={() => onNew('direct')}>
              Unterhaltung starten
            </Button>
          </EmptyState>
        ) : (
          <>
            {chatTasks.length > 0 && !q.trim() && (
              <div className="mb-1.5">
                <button
                  type="button"
                  onClick={() => setCollapsed('chat-tasks', !tasksCollapsed)}
                  className="group flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-fg"
                >
                  <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', tasksCollapsed && '-rotate-90')} />
                  <ListTodo className="h-3.5 w-3.5 shrink-0 text-primary" />
                  <span className="min-w-0 truncate">Aufgaben</span>
                  <span className="ml-auto pl-2 font-normal tabular-nums text-subtle">{chatTasks.length}</span>
                </button>
                {!tasksCollapsed &&
                  chatTasks.map((t) => {
                    const ref = t.chatRef!;
                    const c = convMap.get(ref.conversationId);
                    return (
                      <ChatTaskLine
                        key={t.id}
                        t={t}
                        className={cn('rounded-xl px-2.5 py-1.5 hover:bg-hover', ref.conversationId === activeId && 'bg-primary-soft')}
                        onOpen={() => onOpen(ref.conversationId, ref.seq)}
                        sub={c ? conversationTitle(c, me, users) : (ref.title ?? 'Chat')}
                      />
                    );
                  })}
              </div>
            )}
            {sections.map((sec) => {
              const isCollapsed = sec.title ? (collapsed[sec.key] ?? !!sec.defaultCollapsed) : false;
              // Eingeklappt: wie in Mattermost bleiben ungelesene und die geöffnete Unterhaltung sichtbar
              const visible = isCollapsed ? sec.items.filter((c) => (unreadOf(c) > 0 && !c.muted) || c.id === activeId) : sec.items;
              const unread = sec.items.reduce((n, c) => n + (c.muted ? 0 : unreadOf(c)), 0);
              return (
                <div key={sec.key} className={cn(sec.title && 'mt-1.5 first:mt-0')}>
                  {sec.title && (
                    <button
                      type="button"
                      onClick={() => setCollapsed(sec.key, !isCollapsed)}
                      onContextMenu={(e) => ctx.open(e, () => readAllMenu(sec.items))}
                      className="group flex w-full items-center gap-1 rounded-md px-2 py-1 text-left text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-fg"
                    >
                      <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', isCollapsed && '-rotate-90')} />
                      <span className="min-w-0 truncate">{sec.title}</span>
                      {sec.context && <span className="min-w-0 truncate font-normal normal-case text-subtle">· {sec.context}</span>}
                      <span className="ml-auto pl-2 font-normal tabular-nums text-subtle">{isCollapsed && unread ? unread : sec.items.length}</span>
                    </button>
                  )}
                  {visible.map((c) => (
                    <ConversationRow
                      key={c.id}
                      c={c}
                      me={me}
                      users={users}
                      active={c.id === activeId}
                      tasks={tasksOf(taskIndex.byConversation, c.id)}
                      onClick={() => onOpen(c.id)}
                      onContextMenu={(e) => ctx.open(e, () => conversationMenu(c))}
                    />
                  ))}
                </div>
              );
            })}
            {revoked.length > 0 && (
              <div className="mt-1.5">
                <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wide text-muted">Zugriff entzogen</div>
                {revoked.map((r) => (
                  <RevokedRow key={r.id} r={r} />
                ))}
              </div>
            )}
            {q.trim() && !filtered.length && !revoked.length && <div className="px-3 py-4 text-center text-sm text-muted">Keine passende Unterhaltung</div>}
            {source === 'important' && !!flagged.data?.length && (
              <div className="mt-3">
                <div className="flex items-center gap-2 px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted">
                  Wichtige Nachrichten {flagged.isFetching && <Spinner className="h-3 w-3" />}
                </div>
                {flagged.data.map((f) => {
                  const c = convMap.get(f.conversationId);
                  return (
                    <button
                      key={f.messageId}
                      type="button"
                      onClick={() => onOpen(f.conversationId, f.seq || undefined)}
                      className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-hover"
                    >
                      <span className="flex items-baseline gap-2 text-xs text-muted">
                        <Flag className="h-3 w-3 shrink-0 self-center fill-current text-danger" />
                        <span className="min-w-0 flex-1 truncate font-medium text-fg">
                          {f.senderName ?? 'Unbekannt'}
                          {c && <span className="font-normal text-muted"> · {conversationTitle(c, me, users)}</span>}
                          {c?.source && <span className="font-normal text-subtle"> · {sourceShort(c.source.type)}</span>}
                        </span>
                        {formatListDate(f.messageAt)}
                      </span>
                      <span className="line-clamp-2 text-sm">{f.excerpt || 'Nachricht'}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}

        {debounced.length >= 2 && (
          <div className="mt-3">
            <div className="flex items-center gap-2 px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-muted">
              <span className="min-w-0 truncate">
                Nachrichten{scoped && scopeTitle && <span className="font-normal normal-case"> {scopeTitle}</span>}
              </span>
              {hits.isFetching && <Spinner className="h-3 w-3 shrink-0" />}
            </div>
            {hits.data?.length === 0 && <div className="px-2 py-2 text-sm text-muted">Keine Treffer</div>}
            {hits.data?.map((m) => {
              const c = convMap.get(m.conversationId);
              return (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => (m.threadRootId && !m.threadBroadcast ? onOpen(m.conversationId, undefined, m.threadRootId) : onOpen(m.conversationId, m.seq))}
                  className="block w-full rounded-lg px-2.5 py-2 text-left hover:bg-hover"
                >
                  <span className="flex items-baseline gap-2 text-xs text-muted">
                    <span className="min-w-0 flex-1 truncate font-medium text-fg">
                      {users.get(m.senderId ?? '')?.guest && <GuestBadge className="mr-1 align-middle" />}
                      {users.get(m.senderId ?? '')?.name ?? m.senderName ?? 'Unbekannt'}
                      {c && c.kind === 'group' && <span className="font-normal text-muted"> in {c.name}</span>}
                      {c?.source && <span className="font-normal text-subtle"> · {sourceShort(c.source.type)}</span>}
                      {m.threadRootId && <span className="font-normal text-subtle"> · im Thread</span>}
                    </span>
                    {formatListDate(m.createdAt)}
                  </span>
                  <span className="line-clamp-2 text-sm">
                    <Highlight text={previewOf(bodyOf(m), m.attachments)} term={debounced} />
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
      {ctx.menu}
      {confirmDialog}
      {taskDialog && <ChatTaskDialog source={taskDialog} onClose={() => setTaskDialog(null)} onShow={() => navigate('/tasks')} />}
    </div>
  );
}

interface Section {
  key: string;
  /** null = ohne Überschrift (eine einzige Liste) */
  title: string | null;
  context?: string | null;
  items: ChatConversation[];
  defaultCollapsed?: boolean;
}

const COLLAPSED_KEY = 'tellr.chat.collapsed';

/** Eingeklappte Abschnitte merken (nur in diesem Browser) */
function useCollapsedSections(): [Record<string, boolean>, (key: string, value: boolean) => void] {
  const [state, setState] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}') as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const set = (key: string, value: boolean) =>
    setState((prev) => {
      const next = { ...prev, [key]: value };
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
      } catch {
        /* egal */
      }
      return next;
    });
  return [state, set];
}

function Highlight({ text, term }: { text: string; term: string }) {
  const idx = text.toLocaleLowerCase('de').indexOf(term.toLocaleLowerCase('de'));
  if (idx < 0) return <>{text}</>;
  const start = Math.max(0, idx - 40);
  return (
    <>
      {start > 0 && '…'}
      {text.slice(start, idx)}
      <mark className="rounded bg-warning/25 px-0.5 text-fg">{text.slice(idx, idx + term.length)}</mark>
      {text.slice(idx + term.length)}
    </>
  );
}

/** Gruppe, aus der man entfernt wurde: nicht mehr zu öffnen, nur ausblenden */
function RevokedRow({ r }: { r: ChatRevokedConversation }) {
  const qc = useQueryClient();
  const dismiss = () => {
    qc.setQueryData<ChatRevokedConversation[]>(chatKeys.revoked, (l) => l?.filter((x) => x.id !== r.id));
    chatApi.dismissRevoked(r.id).catch(() => void qc.invalidateQueries({ queryKey: chatKeys.revoked }));
  };
  return (
    <div
      className="group flex w-full items-center gap-3 rounded-xl px-2.5 py-2 opacity-70"
      title="Du wurdest aus dieser Gruppe entfernt und kannst sie nicht mehr öffnen"
    >
      <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted ring-1 ring-border">
        <Lock className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-muted">{r.name || 'Gruppe'}</span>
          <span className="shrink-0 text-[11px] text-subtle">{formatListDate(r.revokedAt)}</span>
        </span>
        <span className="mt-0.5 block truncate text-[13px] text-subtle">Zugriff entzogen</span>
      </span>
      <IconButton label="Ausblenden" size="icon-sm" onClick={dismiss}>
        <X className="h-4 w-4" />
      </IconButton>
    </div>
  );
}

function ConversationRow({
  c,
  me,
  users,
  active,
  tasks,
  onClick,
  onContextMenu,
}: {
  c: ChatConversation;
  me?: string;
  users: Map<string, ChatUser>;
  active: boolean;
  /** Offene Aufgaben aus dieser Unterhaltung */
  tasks: Task[];
  onClick: () => void;
  onContextMenu: (e: ReactMouseEvent) => void;
}) {
  const typing = useTyping(c.id).filter((id) => id !== me);
  const last = c.lastMessage;
  let preview = '';
  if (last) {
    if (last.kind === 'system') preview = systemText(last.body, users, me);
    else if (last.deleted) preview = 'Nachricht gelöscht';
    else {
      const text = previewOf(bodyOf(last), last.attachments);
      const senderName = users.get(last.senderId ?? '')?.name ?? last.senderName;
      const prefix = last.senderId === me ? 'Du: ' : c.kind === 'group' ? `${senderName?.split(' ')[0] ?? 'Jemand'}: ` : '';
      preview = prefix + text;
    }
  }
  const unreadCount = unreadOf(c);
  const unread = unreadCount > 0;
  const threadUnread = c.threadUnread ?? 0;
  const peer = c.kind === 'direct' && !c.source ? users.get(otherMember(c, me) ?? '') : undefined;
  return (
    <button
      type="button"
      onClick={onClick}
      onContextMenu={onContextMenu}
      className={cn(
        'flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors',
        active ? 'bg-primary-soft' : 'hover:bg-hover',
      )}
    >
      <ConversationAvatar conversation={c} users={users} me={me} size={42} />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          {conversationGuest(c, me, users) && <GuestBadge className="self-center" />}
          <span className={cn('min-w-0 truncate text-sm', unread ? 'font-semibold' : 'font-medium', active && 'text-primary')}>{conversationTitle(c, me, users)}</span>
          <StatusEmoji user={peer} className="text-xs" />
          <span className="flex-1" />
          {c.source && (
            <span className="shrink-0 rounded px-1 text-[10px] font-medium leading-4 text-muted ring-1 ring-border" title={c.source.label}>
              {sourceShort(c.source.type)}
            </span>
          )}
          <span className={cn('shrink-0 text-[11px]', unread && !c.muted ? 'font-semibold text-primary' : 'text-subtle')}>{formatListDate(c.lastMessageAt)}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-1.5">
          <span className={cn('min-w-0 flex-1 truncate text-[13px]', typing.length ? 'text-primary' : unread ? 'text-fg' : 'text-muted')}>
            {typing.length ? (c.kind === 'group' ? `${users.get(typing[0]!)?.name.split(' ')[0] ?? 'Jemand'} schreibt …` : 'schreibt …') : preview || ' '}
          </span>
          {c.call && <Phone className="h-3.5 w-3.5 shrink-0 text-success" aria-label="Anruf läuft" />}
          {tasks.length > 0 && <TaskHint tasks={tasks} />}
          {isImportant(c) && (
            <Flag
              className={cn('h-3.5 w-3.5 shrink-0 text-danger', c.important && 'fill-current')}
              aria-label={c.important ? 'Wichtig' : `${c.flaggedCount} wichtige Nachricht${c.flaggedCount === 1 ? '' : 'en'}`}
            />
          )}
          {c.pinned && <Star className="h-3.5 w-3.5 shrink-0 fill-current text-warning" aria-label="Favorit" />}
          {c.muted && <BellOff className="h-3.5 w-3.5 shrink-0 text-subtle" />}
          {threadUnread > 0 && (
            <span
              className={cn('inline-flex h-5 shrink-0 items-center gap-0.5 rounded-full px-1.5 text-[11px] font-semibold tabular-nums ring-1', c.muted ? 'text-muted ring-border' : 'text-primary ring-primary/40')}
              title={`${threadUnread} neue Antwort${threadUnread === 1 ? '' : 'en'} in Threads`}
            >
              <MessageSquareText className="h-3 w-3" />
              {threadUnread > 99 ? '99+' : threadUnread}
            </span>
          )}
          {unread &&
            (c.unread === 0 ? (
              // Nur als ungelesen markiert: Punkt statt Zahl
              <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', c.muted ? 'bg-border-strong' : 'bg-primary')} aria-label="Als ungelesen markiert" />
            ) : (
              <span
                className={cn(
                  'inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-[11px] font-semibold tabular-nums',
                  c.muted ? 'bg-border-strong text-fg' : 'bg-primary text-primary-fg',
                )}
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            ))}
        </span>
      </span>
    </button>
  );
}

