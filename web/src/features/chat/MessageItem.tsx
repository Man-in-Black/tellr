import { memo, useState, type ReactNode } from 'react';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { toast } from 'sonner';
import { Check, CheckCheck, Copy, CornerDownRight, Download, File as FileIcon, Flag, Image as ImageIcon, ListPlus, MessageSquareText, MoreHorizontal, NotebookPen, NotebookText, Pencil, Phone, PhoneOff, Reply, SmilePlus, Trash2 } from 'lucide-react';
import { CHAT_QUICK_REACTIONS, type ChatAttachment, type ChatCapabilities, type ChatCard, type ChatMessage, type ChatUser, type Task } from '@tellr/shared';
import { Modal, copyImage, useContextMenu, type MenuItem } from '@/components/ui';
import { ZoomableImage } from '@/components/ZoomableImage';
import { GuestBadge } from '@/components/GuestBadge';
import { useSettings } from '@/lib/queries';
import { cn, formatListDate, formatSize, openExternal, safeHttpUrl, safeImageSrc } from '@/lib/utils';
import { FULL_CAPS, fileUrl, userName } from './api';
import { CHAT_TASK_PRESETS, MessageTasks, type ChatTaskPreset } from './chat-tasks';
import { EmojiGrid, Popover, UserAvatar } from './components';
import { ChatAttachmentExtras, useSystemRenderer } from './extensions';
import { bodyOf, isEmojiOnly, parseSystem, previewOf, renderBody, systemText, timeOf } from './format';
import { PollCard } from './PollCard';
import { StatusEmoji } from './status';
import { VoiceMessage } from './VoiceMessage';

export interface MessageItemProps {
  message: ChatMessage;
  me: string | undefined;
  users: Map<string, ChatUser>;
  isGroup: boolean;
  /** Erste Nachricht eines Blocks desselben Absenders → Name/Avatar anzeigen */
  first: boolean;
  /** Darf fremde Nachrichten löschen (Gruppen-Admin) */
  canModerate: boolean;
  /** Lesestatus unter der letzten eigenen Nachricht */
  readState?: { read: boolean; label: string } | null;
  highlighted?: boolean;
  /** Möglichkeiten der Unterhaltung (verbundene Dienste können weniger) */
  caps?: ChatCapabilities;
  onReply(m: ChatMessage): void;
  onEdit(m: ChatMessage): void;
  onDelete(m: ChatMessage): void;
  onReact(m: ChatMessage, emoji: string): void;
  onJump(messageId: string): void;
  onMediaLoad(): void;
  /** Laufender Anruf der Unterhaltung: dorthin führt "Beitreten" auf der Anruf-Karte */
  callJoinUrl?: string | null;
  /** Laufender Tellr-Anruf: "Beitreten" öffnet den Anruf in Tellr */
  onJoinCall?: () => void;
  /** Für mich als wichtig markieren / Markierung entfernen */
  onFlag?(m: ChatMessage): void;
  /** Aufgabe aus der Nachricht: Vorlage (ein Klick) oder null = Dialog */
  onTask?(m: ChatMessage, preset: ChatTaskPreset | null): void;
  /** Als Notiz speichern: nur diese Nachricht oder alles ab hier */
  onNote?(m: ChatMessage, scope: 'message' | 'from'): void;
  /** Offene Aufgaben, die an dieser Nachricht hängen */
  tasks?: Task[];
  /** Thread der Nachricht öffnen („Im Thread antworten“, „N Antworten“) */
  onThread?(m: ChatMessage): void;
  /** Darstellung im Thread-Bereich (ohne Thread-Knöpfe) */
  inThread?: boolean;
  /** Mitglieder der Unterhaltung (Teilnehmende für „Termin anlegen“ aus Terminabstimmungen) */
  memberIds?: string[];
}

const isImage = (a: ChatAttachment) => a.contentType.startsWith('image/') && !a.contentType.includes('svg');

function MessageItemImpl(p: MessageItemProps) {
  const { message: m, me, users } = p;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [lightbox, setLightbox] = useState<ChatAttachment | null>(null);
  const ctx = useContextMenu();

  // Tellr-Anrufe stehen als Systemnachricht im Verlauf und erscheinen wie Anruf-Beiträge verbundener Dienste
  const sys = m.kind === 'system' ? parseSystem(m.body) : null;
  const sysCall = sys?.action === 'call' ? sys.call : undefined;
  // Karten anderer Module (z. B. Aufnahme eines Anrufs)
  const SysCard = useSystemRenderer(sys);
  if (sys && SysCard) return <div id={`msg-${m.id}`}><SysCard message={m} event={sys} me={me} users={users} /></div>;

  if (m.kind === 'system' && !sysCall) {
    return (
      <div className="my-2 flex justify-center px-4">
        <span className="rounded-full bg-surface-2 px-3 py-1 text-center text-xs text-muted ring-1 ring-border">{systemText(m.body, users, me)}</span>
      </div>
    );
  }

  const anyCall = m.call ?? sysCall;
  if (anyCall) {
    const call = anyCall;
    // Tellr-Anruf ohne Ende, aber nicht mehr aktiv (z. B. Server-Neustart): als beendet zeigen
    const ongoing = !call.endedAt && (!sysCall || !!p.onJoinCall);
    const starterId = m.senderId ?? sys?.actorId ?? null;
    const starter = starterId === me ? 'dir' : (starterId ? users.get(starterId)?.name : undefined) ?? m.senderName ?? 'jemandem';
    const count = call.participantIds.length;
    const guests = call.guestCount ?? 0;
    const missed = !!sysCall && !!call.endedAt && count + guests <= 1;
    const joinUrl = safeHttpUrl(p.callJoinUrl);
    const join = p.onJoinCall ?? (joinUrl ? () => openExternal(joinUrl) : null);
    return (
      <div id={`msg-${m.id}`} className="my-2 flex justify-center px-4">
        <div className={cn('flex max-w-full items-center gap-3 rounded-xl border px-3 py-2 text-sm shadow-soft', ongoing ? 'border-success/40 bg-success/5' : 'border-border bg-surface')}>
          <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-full', ongoing ? 'bg-success text-white' : 'bg-surface-2 text-muted')}>
            {ongoing ? <Phone className="h-4 w-4" /> : <PhoneOff className="h-4 w-4" />}
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium">{call.title ?? (ongoing ? 'Anruf läuft' : missed ? (starterId === me ? 'Nicht angenommen' : 'Verpasster Anruf') : 'Anruf beendet')}</span>
            <span className="block truncate text-xs text-muted">
              Gestartet von {starter} um {timeOf(call.startedAt)}
              {call.endedAt && !missed && ` · ${callDuration(call.startedAt, call.endedAt)}`}
              {count > 0 && ` · ${count} ${count === 1 ? 'Person' : 'Personen'}`}
              {guests > 0 && ` · ${guests} ${guests === 1 ? 'Gast' : 'Gäste'}`}
            </span>
          </span>
          {ongoing && join && (
            <button
              type="button"
              onClick={join}
              className="shrink-0 rounded-lg bg-success px-2.5 py-1 text-xs font-semibold text-white hover:opacity-90"
            >
              Beitreten
            </button>
          )}
        </div>
      </div>
    );
  }

  const caps = p.caps ?? FULL_CAPS;
  const mine = !!me && m.senderId === me;
  const sender = m.senderId ? users.get(m.senderId) : undefined;
  const senderLabel = sender?.name ?? m.senderName ?? 'Ehemaliger Benutzer';
  const showAvatar = p.isGroup && !mine;
  const cards = m.deleted ? [] : (m.cards ?? []);
  const poll = m.deleted ? null : (m.poll ?? null);
  const emojiOnly = !m.deleted && !poll && !m.attachments.length && !m.replyTo && !cards.length && isEmojiOnly(m.body);
  const voices = m.attachments.filter((a) => a.voice);
  const images = m.attachments.filter((a) => !a.voice && isImage(a));
  const files = m.attachments.filter((a) => !a.voice && !isImage(a));
  const canThread = !!p.onThread && !p.inThread && !!caps.threads && !m.deleted;
  const canDelete = !m.deleted && caps.delete && (mine || p.canModerate);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(bodyOf(m));
      toast.success('Text kopiert');
    } catch {
      toast.error('Kopieren nicht möglich');
    }
  };

  type ActionItem = { divider?: false; label: string; icon: ReactNode; danger?: boolean; onClick: () => void } | { divider: true };
  const menuItems: ActionItem[] = [
    ...(caps.reply ? [{ label: 'Antworten', icon: <Reply />, onClick: () => p.onReply(m) }] : []),
    ...(canThread ? [{ label: 'Im Thread antworten', icon: <MessageSquareText />, onClick: () => p.onThread!(m) }] : []),
    ...(bodyOf(m) && !poll ? [{ label: 'Text kopieren', icon: <Copy />, onClick: () => void copy() }] : []),
    ...(mine && caps.edit && !poll && !voices.length ? [{ label: 'Bearbeiten', icon: <Pencil />, onClick: () => p.onEdit(m) }] : []),
    ...(p.onFlag ? [{ label: m.flagged ? 'Markierung „wichtig“ entfernen' : 'Als wichtig markieren', icon: <Flag />, onClick: () => p.onFlag!(m) }] : []),
    ...(p.onTask
      ? [
          { divider: true as const },
          ...CHAT_TASK_PRESETS.slice(0, 3).map((t) => ({ label: `Aufgabe: ${t.label} (${t.hint})`, icon: t.icon, onClick: () => p.onTask!(m, t.id) })),
          { label: 'Aufgabe anlegen …', icon: <ListPlus />, onClick: () => p.onTask!(m, null) },
        ]
      : []),
    ...(p.onNote
      ? [
          { divider: true as const },
          { label: 'Als Notiz speichern', icon: <NotebookPen />, onClick: () => p.onNote!(m, 'message') },
          ...(p.inThread || m.threadRootId ? [] : [{ label: 'Ab hier als Notiz speichern', icon: <NotebookText />, onClick: () => p.onNote!(m, 'from') }]),
        ]
      : []),
    ...(canDelete ? [{ divider: true as const }, { label: 'Löschen', icon: <Trash2 />, danger: true, onClick: () => p.onDelete(m) }] : []),
  ];

  // Rechtsklick: dieselben Aktionen wie im „…“-Menü
  const contextItems = (): MenuItem[] => menuItems.map((it) => (it.divider ? { divider: true, label: '' } : it));
  const imageItems = (a: ChatAttachment): MenuItem[] => [
    { label: 'Bild kopieren', icon: <ImageIcon />, onClick: () => void copyImage(fileUrl(a.id, true)) },
    {
      label: 'Bild herunterladen',
      icon: <Download />,
      onClick: () => {
        const link = document.createElement('a');
        link.href = fileUrl(a.id);
        link.download = a.filename;
        link.click();
      },
    },
    { divider: true, label: '' },
  ];

  // Eigene Blase (Primärfarbe) – Umfragen sind immer neutrale Karten
  const primaryBubble = mine && !emojiOnly && !poll;
  const time = (
    <span className={cn('ml-2 inline-flex translate-y-1 select-none items-center gap-1 whitespace-nowrap text-[10.5px] leading-none', primaryBubble ? 'text-primary-fg/75' : 'text-subtle', 'float-right')}>
      {m.flagged && !m.deleted && <Flag className={cn('h-3 w-3 fill-current', primaryBubble ? 'text-primary-fg' : 'text-danger')} aria-label="Als wichtig markiert" />}
      {m.editedAt && !m.deleted && <span>bearbeitet</span>}
      {timeOf(m.createdAt)}
    </span>
  );

  return (
    <div
      id={`msg-${m.id}`}
      onContextMenu={m.deleted || !menuItems.length ? undefined : (e) => ctx.open(e, contextItems)}
      className={cn('group relative flex gap-2 px-3 sm:px-5', mine && 'flex-row-reverse', p.first ? 'mt-3' : 'mt-[3px]')}
    >
      {p.isGroup && !mine && (
        <div className="w-8 shrink-0 pt-0.5">
          {p.first && showAvatar && <UserAvatar user={sender ?? (m.senderName ? { id: m.senderId ?? '', name: m.senderName, email: '', online: false } : undefined)} size={32} presence={false} />}
        </div>
      )}

      <div className={cn('flex min-w-0 max-w-[min(78%,680px)] flex-col', mine ? 'items-end' : 'items-start')}>
        {p.first && showAvatar && (
          <div className="mb-0.5 flex min-w-0 max-w-full items-center gap-1.5 px-1 text-xs font-medium text-muted">
            {/* Gäste wählen ihren Namen selbst → Abzeichen VOR dem (ggf. abgeschnittenen) Namen */}
            {sender?.guest && <GuestBadge />}
            <span className="min-w-0 truncate">{senderLabel}</span>
            <StatusEmoji user={sender} className="text-[11px]" />
            {m.bot && <span className="rounded bg-surface-2 px-1 py-px text-[9.5px] font-semibold uppercase tracking-wide text-subtle ring-1 ring-border">Bot</span>}
          </div>
        )}

        {m.threadRootId && !p.inThread && p.onThread && (
          <button
            type="button"
            onClick={() => p.onThread!(m)}
            className="mb-0.5 inline-flex items-center gap-1 px-1 text-[11px] text-muted hover:text-primary hover:underline"
          >
            <CornerDownRight className="h-3 w-3" /> Antwort in einem Thread
          </button>
        )}
        <div className="relative min-w-0 max-w-full">
          <div
            tabIndex={0}
            className={cn(
              'relative min-w-0 max-w-full break-words text-[14px] leading-[1.45] outline-none transition-shadow [overflow-wrap:anywhere]',
              emojiOnly
                ? 'text-[40px] leading-tight'
                : cn(
                    'rounded-2xl px-3 py-1.5',
                    // Umfragen immer als neutrale Karte (auch eigene)
                    poll ? 'w-[min(380px,80vw)] border border-border bg-surface py-2.5 text-fg shadow-soft' : mine ? 'bg-primary text-primary-fg' : 'border border-border bg-surface text-fg shadow-soft',
                    p.first && (mine ? 'rounded-tr-md' : 'rounded-tl-md'),
                  ),
              m.deleted && 'italic opacity-70',
              m.flagged && !m.deleted && !emojiOnly && (primaryBubble ? 'ring-2 ring-danger/60' : 'border-danger/50 ring-1 ring-danger/30'),
              p.highlighted && 'ring-2 ring-warning ring-offset-2 ring-offset-bg',
            )}
          >
            {m.replyTo && (
              <button
                type="button"
                onClick={() => p.onJump(m.replyTo!.id)}
                className={cn(
                  'mb-1 mt-0.5 block w-full max-w-full rounded-md border-l-[3px] px-2 py-1 text-left text-xs',
                  mine ? 'border-primary-fg/60 bg-black/10' : 'border-primary bg-surface-2',
                )}
              >
                <span className="block font-semibold">{userName(m.replyTo.senderId, users, me)}</span>
                <span className="line-clamp-2 opacity-80">
                  {m.replyTo.deleted ? 'Gelöschte Nachricht' : previewOf(m.replyTo.body, m.replyTo.hasAttachments ? 1 : 0) || '…'}
                </span>
              </button>
            )}

            {images.length > 0 && (
              <div className={cn('my-1 grid gap-1', images.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
                {images.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => setLightbox(a)}
                    // Rechtsklick aufs Bild: Bildaktionen vor den Nachrichtenaktionen
                    onContextMenu={(e) => ctx.open(e, () => [...imageItems(a), ...(m.deleted ? [] : contextItems())])}
                    className="block overflow-hidden rounded-lg bg-black/5"
                    title={a.filename}
                  >
                    <img
                      src={fileUrl(a.id, true)}
                      alt={a.filename}
                      loading="lazy"
                      onLoad={p.onMediaLoad}
                      className={cn('block w-full object-cover', images.length > 1 ? 'aspect-square max-w-[180px]' : 'max-h-72 max-w-[320px]')}
                    />
                  </button>
                ))}
              </div>
            )}

            {voices.map((a) => (
              <VoiceMessage key={a.id} attachment={a} mine={mine} />
            ))}

            {files.length > 0 && (
              <div className="my-1 flex flex-col gap-1">
                {files.map((a) => (
                  <a
                    key={a.id}
                    href={fileUrl(a.id)}
                    download={a.filename}
                    className={cn(
                      'flex min-w-0 max-w-[320px] items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors',
                      mine ? 'bg-black/10 hover:bg-black/20' : 'bg-surface-2 hover:bg-hover',
                    )}
                  >
                    <FileIcon className="h-5 w-5 shrink-0 opacity-80" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium not-italic">{a.filename}</span>
                      <span className="block text-[11px] opacity-70">{formatSize(a.size)}</span>
                    </span>
                    <Download className="h-4 w-4 shrink-0 opacity-70" />
                  </a>
                ))}
              </div>
            )}
            <ChatAttachmentExtras message={m} mine={mine} />

            {m.deleted ? (
              <span>Diese Nachricht wurde gelöscht</span>
            ) : poll ? (
              <PollCard message={m} me={me} users={users} memberIds={p.memberIds ?? []} />
            ) : (
              m.body && <span className="whitespace-pre-wrap">{renderBody(m.body)}</span>
            )}
            {cards.length > 0 && (
              <div className={cn('flex flex-col gap-1.5', m.body.trim() ? 'mb-1 mt-1.5' : 'my-1')}>
                {cards.map((c, i) => (
                  <MessageCard key={i} card={c} mine={mine} onMediaLoad={p.onMediaLoad} />
                ))}
              </div>
            )}
            {!emojiOnly && time}
            {emojiOnly && <span className="ml-1 align-bottom text-[10.5px] text-subtle">{timeOf(m.createdAt)}</span>}
          </div>
          {/* Aktionen bei Hover/Fokus – an der Blase, leicht nach oben versetzt */}
          {!m.deleted && (
            <div
              className={cn(
                'absolute -top-6 z-10 hidden w-max items-center gap-0.5 rounded-lg border border-border bg-surface p-0.5 shadow-pop group-focus-within:flex group-hover:flex',
                mine ? 'right-2' : 'left-2',
                (pickerOpen || menuOpen || taskOpen) && 'flex',
              )}
            >
              {caps.react && CHAT_QUICK_REACTIONS.slice(0, 3).map((e) => (
                <button key={e} type="button" onClick={() => p.onReact(m, e)} className="flex h-7 w-7 items-center justify-center rounded-md text-base hover:bg-hover" title={`Mit ${e} reagieren`}>
                  {e}
                </button>
              ))}
              {caps.react && (
                <Popover
                  open={pickerOpen}
                  onOpenChange={setPickerOpen}
                  side="bottom"
                  align={mine ? 'right' : 'left'}
                  trigger={
                    <button type="button" onClick={() => setPickerOpen((o) => !o)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg" title="Reaktion hinzufügen">
                      <SmilePlus className="h-4 w-4" />
                    </button>
                  }
                >
                  <EmojiGrid
                    onPick={(e) => {
                      setPickerOpen(false);
                      p.onReact(m, e);
                    }}
                  />
                </Popover>
              )}
              {caps.reply && (
                <button type="button" onClick={() => p.onReply(m)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg" title="Antworten">
                  <Reply className="h-4 w-4" />
                </button>
              )}
              {canThread && (
                <button type="button" onClick={() => p.onThread!(m)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg" title="Im Thread antworten">
                  <MessageSquareText className="h-4 w-4" />
                </button>
              )}
              {p.onFlag && (
                <button
                  type="button"
                  onClick={() => p.onFlag!(m)}
                  className={cn('flex h-7 w-7 items-center justify-center rounded-md hover:bg-hover', m.flagged ? 'text-danger' : 'text-muted hover:text-fg')}
                  title={m.flagged ? 'Markierung „wichtig“ entfernen' : 'Als wichtig markieren'}
                >
                  <Flag className={cn('h-4 w-4', m.flagged && 'fill-current')} />
                </button>
              )}
              {p.onTask && (
                <Popover
                  open={taskOpen}
                  onOpenChange={setTaskOpen}
                  side="bottom"
                  align={mine ? 'right' : 'left'}
                  trigger={
                    <button type="button" onClick={() => setTaskOpen((o) => !o)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg" title="Aufgabe anlegen">
                      <ListPlus className="h-4 w-4" />
                    </button>
                  }
                >
                  <div className="-m-1 min-w-52">
                    <div className="px-2.5 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Aufgabe anlegen</div>
                    {CHAT_TASK_PRESETS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => {
                          setTaskOpen(false);
                          p.onTask!(m, t.id);
                        }}
                        className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg transition-colors hover:bg-hover"
                      >
                        <span className="text-muted [&_svg]:h-4 [&_svg]:w-4">{t.icon}</span>
                        <span className="min-w-0 flex-1 truncate">{t.label}</span>
                        <span className="text-xs text-subtle">{t.hint}</span>
                      </button>
                    ))}
                    <div className="mx-1 my-1 border-t border-border" />
                    <button
                      type="button"
                      onClick={() => {
                        setTaskOpen(false);
                        p.onTask!(m, null);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm text-fg transition-colors hover:bg-hover"
                    >
                      <span className="text-muted [&_svg]:h-4 [&_svg]:w-4">
                        <ListPlus />
                      </span>
                      <span className="min-w-0 flex-1 truncate">Weitere Optionen …</span>
                    </button>
                  </div>
                </Popover>
              )}
              {/* Menü per Portal, damit es nicht vom Nachrichtenbereich/Eingabefeld abgeschnitten wird */}
              <Popover
                open={menuOpen}
                onOpenChange={setMenuOpen}
                side="bottom"
                align={mine ? 'right' : 'left'}
                trigger={
                  <button type="button" onClick={() => setMenuOpen((o) => !o)} className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg" title="Weitere Aktionen">
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                }
              >
                <div className="-m-1 min-w-52">
                  {menuItems.map((it, i) =>
                    it.divider === true ? (
                      <div key={i} className="mx-1 my-1 border-t border-border" />
                    ) : (
                      <button
                        key={i}
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          it.onClick();
                        }}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors',
                          it.danger ? 'text-danger hover:bg-danger/10' : 'text-fg hover:bg-hover',
                        )}
                      >
                        <span className={cn('[&_svg]:h-4 [&_svg]:w-4', it.danger ? 'text-danger' : 'text-muted')}>{it.icon}</span>
                        <span className="min-w-0 flex-1 truncate">{it.label}</span>
                      </button>
                    ),
                  )}
                </div>
              </Popover>
            </div>
          )}
        </div>

        {!!p.tasks?.length && <MessageTasks tasks={p.tasks} align={mine ? 'right' : 'left'} />}

        {m.reactions.length > 0 && (
          <div className={cn('mt-1 flex flex-wrap gap-1', mine && 'justify-end')}>
            {m.reactions.map((r) => {
              const reacted = !!me && r.userIds.includes(me);
              const count = r.count ?? r.userIds.length;
              const names = r.userIds.map((id) => userName(id, users, me));
              return (
                <button
                  key={r.emoji}
                  type="button"
                  disabled={!caps.react}
                  onClick={() => p.onReact(m, r.emoji)}
                  title={names.length < count ? [...names, `${count - names.length} weitere`].join(', ') : names.join(', ')}
                  className={cn(
                    'inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs transition-colors',
                    reacted ? 'border-primary/40 bg-primary-soft text-primary' : 'border-border bg-surface text-muted hover:bg-hover',
                  )}
                >
                  <span className="text-sm leading-none">{r.emoji}</span>
                  <span className="font-medium tabular-nums">{count}</span>
                </button>
              );
            })}
          </div>
        )}

        {!p.inThread && p.onThread && !!m.thread?.count && (
          <button
            type="button"
            onClick={() => p.onThread!(m)}
            className={cn(
              'mt-1 flex max-w-full items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-xs transition-colors hover:bg-hover',
              m.thread.unread ? 'font-semibold text-primary' : 'text-primary/90',
            )}
          >
            <span className="flex -space-x-1.5">
              {m.thread.participantIds.slice(0, 3).map((id) => (
                <span key={id} className="rounded-full ring-2 ring-bg">
                  <UserAvatar user={users.get(id)} size={18} presence={false} />
                </span>
              ))}
            </span>
            <span className="truncate">
              {m.thread.count === 1 ? '1 Antwort' : `${m.thread.count} Antworten`}
              {m.thread.lastAt && <span className="font-normal text-muted"> · zuletzt {formatListDate(m.thread.lastAt)}</span>}
            </span>
            {!!m.thread.unread && (
              <span className="rounded-full bg-primary px-1.5 text-[10px] font-semibold leading-4 text-primary-fg tabular-nums">{m.thread.unread}</span>
            )}
          </button>
        )}

        {p.readState && (
          <div className="mt-0.5 flex items-center gap-1 px-1 text-[11px] text-subtle">
            {p.readState.read ? <CheckCheck className="h-3.5 w-3.5 text-primary" /> : <Check className="h-3.5 w-3.5" />}
            {p.readState.label}
          </div>
        )}
      </div>

      {ctx.menu}
      {lightbox && (
        <Modal open onClose={() => setLightbox(null)} title={lightbox.filename} size="xl">
          <div className="flex flex-col items-center gap-3">
            <ZoomableImage src={fileUrl(lightbox.id, true)} alt={lightbox.filename} className="h-[70vh] w-full rounded-lg" imgClassName="rounded-lg" />
            <div className="flex items-center gap-4">
              <button type="button" onClick={() => void copyImage(fileUrl(lightbox.id, true))} className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                <Copy className="h-4 w-4" /> Kopieren
              </button>
              <a href={fileUrl(lightbox.id)} download={lightbox.filename} className="inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                <Download className="h-4 w-4" /> Herunterladen{lightbox.size > 0 && ` (${formatSize(lightbox.size)})`}
              </a>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export const MessageItem = memo(MessageItemImpl);

/** Nur absolute http(s)- und mailto-Links aus fremden Karten (kein javascript:, keine relativen Pfade in Tellr) */
function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    // Ohne Basis-URL: relative Angaben ("/api/…", "//host") werfen und werden verworfen
    const u = new URL(href.trim());
    return ['http:', 'https:', 'mailto:'].includes(u.protocol) ? u.href : null;
  } catch {
    return null;
  }
}

/** Formatierte Meldung eines Bots/Webhooks (Mattermost-Nachrichtenanhang) */
function MessageCard({ card: c, mine, onMediaLoad }: { card: ChatCard; mine: boolean; onMediaLoad(): void }) {
  // Externe Bilder (Tracking!) wie in Mails nur laden, wenn Remote-Inhalte erlaubt sind oder auf Klick
  const { settings } = useSettings();
  const [loadImage, setLoadImage] = useState(false);
  // Bilder fremder Bots nie von diesem Server laden: sonst schickte schon das Anzeigen ein GET mit den eigenen Cookies
  const cardImage = (() => {
    try {
      return c.imageUrl && new URL(c.imageUrl, window.location.origin).origin !== window.location.origin ? c.imageUrl : null;
    } catch {
      return null;
    }
  })();
  const imageHref = safeImageSrc(cardImage, true);
  const imageSrc = safeImageSrc(cardImage, !settings.blockRemoteContent || loadImage);
  const link = (raw: string | null | undefined, children: ReactNode) => {
    const href = safeHref(raw);
    return href ? (
      <a href={href} target="_blank" rel="noopener noreferrer" className="underline decoration-current/40 underline-offset-2 hover:decoration-current">
        {children}
      </a>
    ) : (
      children
    );
  };
  return (
    <div className="min-w-0">
      {c.pretext && <div className="mb-1 whitespace-pre-wrap">{renderBody(c.pretext)}</div>}
      <div
        className={cn('min-w-0 rounded-md border-l-4 px-2.5 py-1.5 text-[13px]', mine ? 'bg-black/10' : 'bg-surface-2')}
        style={{ borderLeftColor: c.color ?? 'var(--color-border-strong)' }}
      >
        {c.author && <div className="mb-0.5 text-xs font-medium opacity-80">{link(c.authorUrl, c.author)}</div>}
        {c.title && <div className="mb-0.5 font-semibold">{link(c.titleUrl, renderBody(c.title))}</div>}
        {c.text && <div className="whitespace-pre-wrap">{renderBody(c.text)}</div>}
        {!!c.fields?.length && (
          <div className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1">
            {c.fields.map((f, i) => (
              <div key={i} className={cn('min-w-0', !f.short && 'col-span-2')}>
                {f.title && <div className="text-xs font-semibold opacity-80">{renderBody(f.title)}</div>}
                {f.value && <div className="whitespace-pre-wrap">{renderBody(f.value)}</div>}
              </div>
            ))}
          </div>
        )}
        {imageHref &&
          (imageSrc ? (
            <a href={imageHref} target="_blank" rel="noopener noreferrer" className="mt-1.5 block">
              <img src={imageSrc} alt="" loading="lazy" referrerPolicy="no-referrer" onLoad={onMediaLoad} className="block max-h-72 max-w-full rounded" />
            </a>
          ) : (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 text-xs opacity-80">
              <button type="button" onClick={() => setLoadImage(true)} className="underline decoration-current/40 underline-offset-2 hover:decoration-current">
                Externes Bild laden
              </button>
              <a href={imageHref} target="_blank" rel="noopener noreferrer" className="max-w-full truncate underline decoration-current/40 underline-offset-2 hover:decoration-current">
                {new URL(imageHref).host}
              </a>
            </div>
          ))}
        {(c.footer || c.ts) && (
          <div className="mt-1 text-[11px] opacity-70">
            {c.footer && renderBody(c.footer)}
            {c.footer && c.ts && ' · '}
            {c.ts && format(new Date(c.ts), 'dd.MM.yyyy HH:mm', { locale: de })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Dauer eines beendeten Anrufs, z. B. "Dauer 12 Min." */
function callDuration(start: string, end: string): string {
  const min = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60_000);
  if (min < 1) return 'unter 1 Min.';
  if (min < 60) return `Dauer ${min} Min.`;
  return `Dauer ${Math.floor(min / 60)} Std. ${min % 60} Min.`;
}
