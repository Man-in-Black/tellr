/**
 * Editor-Seite eines Office-Dokuments: Kopfzeile und der Platz, über den <OfficeHost> den (im Hintergrund weiter
 * laufenden) Editor legt. „Zurück“ lässt die Bearbeitung offen (Tab-Leiste unten, Hinweis bei „Dateien“),
 * „Beenden“ schließt sie.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ArrowLeft, FileText, Link2, MessagesSquare, RotateCw, Search, Share2, Users, X } from 'lucide-react';
import type { OfficeChatGrant, OfficeSession } from '@tellr/shared';
import { Avatar, Button, EmptyState, IconButton, Input, Modal, Skeleton, Spinner, Switch, Textarea, copyText } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useAppInfo, useFeature } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { chatApi, chatPath, conversationTitle, isExternal, sourceShort, useChatUsers, useConversations, useMe, useUserMap } from '@/features/chat/api';
import { ConversationAvatar, UserPicker } from '@/features/chat/components';
import { officeKeys, saveOfficeGrants } from './api';
import { officePath, useOfficeSession } from './OfficeHost';
import { officeDocs, registerSlot, useOpenDocs } from './store';

export default function OfficePage() {
  const { fileId = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [shareOpen, setShareOpen] = useState(false);
  const session = useOfficeSession(fileId);
  const data = session.data;
  const docs = useOpenDocs();
  const isOpen = docs.some((d) => d.fileId === fileId);
  const slotRef = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  const back = () => {
    if (location.key !== 'default') navigate(-1);
    else navigate('/files');
  };

  // Seite aufgerufen = Dokument öffnen (läuft danach im Hintergrund weiter)
  // (nicht erneut, nachdem sie auf dieser Seite beendet wurde – die verworfene Sitzung lädt sonst nach und öffnet neu)
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
  }, [fileId]);
  useEffect(() => {
    if (fileId && data && !closed.current) officeDocs.open(fileId, { name: data.name });
  }, [fileId, data]);

  // Bearbeitung anderswo beendet (Schließen-Knopf im Editor, Tab-Leiste): Seite verlassen
  useEffect(() => {
    if (isOpen) wasOpen.current = true;
    else if (wasOpen.current) {
      wasOpen.current = false;
      closed.current = true;
      back();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  useLayoutEffect(() => {
    if (!isOpen || !slotRef.current) return;
    return registerSlot(fileId, { el: slotRef.current, z: 5 });
  }, [fileId, isOpen]);

  if (session.isLoading) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (session.error || !data) {
    return (
      <EmptyState icon={<FileText />} title="Dokument lässt sich nicht öffnen">
        <p>{session.error ? errorMessage(session.error) : 'Unbekannter Fehler'}</p>
        <div className="mt-4 flex justify-center gap-2">
          <Button variant="secondary" icon={<ArrowLeft className="h-4 w-4" />} onClick={back}>
            Zurück
          </Button>
          <Button icon={<RotateCw className="h-4 w-4" />} onClick={() => void session.refetch()}>
            Erneut versuchen
          </Button>
        </div>
      </EmptyState>
    );
  }

  const people = [data.owner, ...data.grants];
  return (
    <div className="flex h-full flex-col bg-surface">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b border-border px-2 sm:px-3">
        <IconButton label="Zurück – Bearbeitung läuft im Hintergrund weiter" size="icon-sm" onClick={back}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <FileText className="h-4 w-4 shrink-0 text-muted" />
        <span className="min-w-0 truncate text-sm font-medium" title={data.name}>
          {data.name}
        </span>
        <span className="hidden shrink-0 rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-medium text-danger sm:inline">Wird bearbeitet</span>
        <div className="ml-auto flex items-center gap-2">
          <div className="hidden items-center -space-x-1.5 md:flex" title={people.map((p) => p.name).join(', ')}>
            {people.slice(0, 5).map((p) => (
              <Avatar key={p.id} name={p.name} src={p.avatarUrl} size={26} className="ring-2 ring-surface" />
            ))}
            {people.length > 5 && <span className="pl-2 text-xs text-muted">+{people.length - 5}</span>}
          </div>
          <IconButton
            label="Link zum Dokument kopieren"
            size="icon-sm"
            onClick={() => void copyText(`${window.location.origin}${officePath(data.fileId)}`, 'Link kopiert')}
          >
            <Link2 className="h-4 w-4" />
          </IconButton>
          {data.isOwner && (
            <Button size="sm" variant="secondary" icon={<Share2 className="h-4 w-4" />} onClick={() => setShareOpen(true)}>
              <span className="hidden sm:inline">Gemeinsam bearbeiten</span>
            </Button>
          )}
          <Button size="sm" variant="ghost" className="text-danger" icon={<X className="h-4 w-4" />} onClick={() => officeDocs.close(fileId)}>
            <span className="hidden sm:inline">Beenden</span>
          </Button>
        </div>
      </div>
      {/* Platz für den Editor – der iframe selbst liegt in der Hintergrund-Ebene (OfficeHost) */}
      <div ref={slotRef} className="min-h-0 w-full flex-1 bg-surface-2" />
      {shareOpen && <ShareDialog session={data} onClose={() => setShareOpen(false)} />}
    </div>
  );
}

type Tab = 'people' | 'chat' | 'link';

/** Weitergeben: Personen, Chat (Tellr, Mattermost, Teams, Talk) und Link-Freigabe */
function ShareDialog({ session, onClose }: { session: OfficeSession; onClose: () => void }) {
  const chat = useFeature('chat');
  const [tab, setTab] = useState<Tab>(chat ? 'chat' : 'link');
  const tabs: { id: Tab; label: string; icon: typeof Users; show: boolean }[] = [
    { id: 'chat', label: 'In Chat teilen', icon: MessagesSquare, show: chat },
    { id: 'people', label: 'Personen', icon: Users, show: chat },
    { id: 'link', label: 'Link', icon: Link2, show: true },
  ];
  return (
    <Modal open onClose={onClose} title="Gemeinsam bearbeiten" description={`„${session.name}“ – gespeichert wird in deinem Speicher.`} size="md" className="h-[80vh]">
      <div className="-mx-5 -mb-5 -mt-1 flex h-[calc(100%+1.5rem)] flex-col">
        <div className="flex shrink-0 gap-1 border-b border-border px-4">
          {tabs
            .filter((t) => t.show)
            .map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={cn(
                  '-mb-px flex items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm',
                  tab === t.id ? 'border-primary font-medium text-fg' : 'border-transparent text-muted hover:text-fg',
                )}
              >
                <t.icon className="h-4 w-4" />
                {t.label}
              </button>
            ))}
        </div>
        <div className="min-h-0 flex-1">
          {tab === 'chat' && <ChatTab session={session} onDone={onClose} />}
          {tab === 'people' && <PeopleTab session={session} onDone={onClose} />}
          {tab === 'link' && <LinkTab session={session} />}
        </div>
      </div>
    </Modal>
  );
}

const docUrl = (fileId: string) => `${window.location.origin}${officePath(fileId)}`;

function useSetLinkAccess(session: OfficeSession) {
  const qc = useQueryClient();
  return async (enabled: boolean) => {
    await api(`/office/files/${encodeURIComponent(session.fileId)}/link-access`, { method: 'PUT', body: { enabled } });
    qc.setQueryData<OfficeSession>(officeKeys.session(session.fileId), (s) => (s ? { ...s, linkAccess: enabled } : s));
  };
}

/**
 * In eine Unterhaltung teilen. Tellr-Chat: Karte „Gemeinsam bearbeiten“, alle Mitglieder dürfen mitbearbeiten.
 * Mattermost/Teams/Talk: Link als Nachricht – öffnen können ihn nur Tellr-Benutzer der eigenen Organisation
 * (dafür wird die Link-Freigabe eingeschaltet).
 */
function ChatTab({ session, onDone }: { session: OfficeSession; onDone: () => void }) {
  const navigate = useNavigate();
  const me = useMe();
  const users = useUserMap();
  const conversations = useConversations();
  const setLinkAccess = useSetLinkAccess(session);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [comment, setComment] = useState('');
  const [sending, setSending] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const qc = useQueryClient();

  const unshare = async (g: OfficeChatGrant) => {
    setRemoving(g.id);
    try {
      const res = await api<{ chatGrants: OfficeChatGrant[] }>(`/office/files/${encodeURIComponent(session.fileId)}/chat/${encodeURIComponent(g.id)}`, { method: 'DELETE' });
      qc.setQueryData<OfficeSession>(officeKeys.session(session.fileId), (s) => (s ? { ...s, chatGrants: res.chatGrants } : s));
      toast.success(`Freigabe für „${g.name}“ entfernt`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRemoving(null);
    }
  };

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (conversations.data ?? [])
      .map((c) => ({ c, name: conversationTitle(c, me, users) }))
      .filter(({ name }) => !needle || name.toLowerCase().includes(needle))
      .sort((a, b) => Number(b.c.pinned) - Number(a.c.pinned) || b.c.lastMessageAt.localeCompare(a.c.lastMessageAt));
  }, [conversations.data, q, me, users]);
  const external = !!selected && isExternal(selected);

  const send = async () => {
    if (!selected) return;
    setSending(true);
    try {
      if (external) {
        if (!session.linkAccess) await setLinkAccess(true);
        const text = `📄 **${session.name}** – gemeinsam bearbeiten in Tellr: ${docUrl(session.fileId)}`;
        await chatApi.send(selected, comment.trim() ? `${comment.trim()}\n\n${text}` : text);
      } else {
        await api(`/office/files/${encodeURIComponent(session.fileId)}/chat`, { body: { conversationId: selected, comment: comment.trim() || undefined } });
        void qc.invalidateQueries({ queryKey: officeKeys.session(session.fileId) });
      }
      const name = list.find((x) => x.c.id === selected)?.name;
      toast.success(name ? `In „${name}“ geteilt` : 'Geteilt', { action: { label: 'Zum Chat', onClick: () => navigate(chatPath(selected)) } });
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      {session.chatGrants.length > 0 && (
        <div className="shrink-0 border-b border-border px-4 py-2.5">
          <div className="mb-1.5 text-xs text-muted">Freigegeben in – alle Mitglieder können mitbearbeiten:</div>
          <div className="flex max-h-24 flex-wrap gap-1.5 overflow-auto">
            {session.chatGrants.map((g) => (
              <span key={g.id} className="inline-flex max-w-full items-center gap-1 rounded-full bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
                <span className="truncate">{g.name}</span>
                <IconButton label={`Freigabe für „${g.name}“ entfernen`} size="icon-sm" className="h-5 w-5" disabled={removing === g.id} onClick={() => void unshare(g)}>
                  <X className="h-3 w-3" />
                </IconButton>
              </span>
            ))}
          </div>
        </div>
      )}
      <div className="shrink-0 border-b border-border px-4 py-2.5">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
          <Input autoFocus className="pl-8" placeholder="Unterhaltung suchen" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {conversations.isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }, (_, i) => (
              <Skeleton key={i} className="h-12 w-full" />
            ))}
          </div>
        ) : conversations.error ? (
          <EmptyState icon={<MessagesSquare />} title="Chats nicht verfügbar">
            {errorMessage(conversations.error)}
          </EmptyState>
        ) : !list.length ? (
          <EmptyState icon={<MessagesSquare />} title={q.trim() ? 'Keine Unterhaltung gefunden' : 'Noch keine Unterhaltungen'} />
        ) : (
          list.map(({ c, name }) => (
            <div
              key={c.id}
              role="button"
              tabIndex={0}
              onClick={() => setSelected(c.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setSelected(c.id))}
              className={cn('flex cursor-pointer items-center gap-3 border-b border-border px-4 py-2', selected === c.id ? 'bg-primary-soft' : 'hover:bg-hover')}
            >
              <ConversationAvatar conversation={c} users={users} me={me} size={32} />
              <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
              {c.source && <span className="shrink-0 text-xs text-subtle">{sourceShort(c.source.type)}</span>}
            </div>
          ))
        )}
      </div>
      <div className="shrink-0 space-y-2 border-t border-border px-4 py-2.5">
        {external ? (
          <p className="text-xs text-warning">
            Verbundener Dienst: Es geht ein Link raus. Öffnen können ihn nur Personen mit Tellr-Konto in deiner Organisation – dafür wird die
            Link-Freigabe eingeschaltet.
          </p>
        ) : (
          selected && <p className="text-xs text-muted">Alle Mitglieder der Unterhaltung können das Dokument mitbearbeiten.</p>
        )}
        <Textarea rows={2} className="min-h-0" placeholder="Kommentar (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <div className="flex justify-end">
          <Button loading={sending} disabled={!selected} icon={<Share2 className="h-4 w-4" />} onClick={() => void send()}>
            Teilen
          </Button>
        </div>
      </div>
    </div>
  );
}

/** Einzelne Personen der eigenen Organisation (Auswahl aus dem Team-Verzeichnis des Chats) */
function PeopleTab({ session, onDone }: { session: OfficeSession; onDone: () => void }) {
  const qc = useQueryClient();
  const me = useAppInfo().data?.user?.id;
  const users = useChatUsers();
  const [selected, setSelected] = useState<string[]>(() => session.grants.map((g) => g.id));
  const [saving, setSaving] = useState(false);
  const candidates = (users.data ?? []).filter((u) => u.id !== me && !u.guest && !u.disabled && !u.foreign);

  const save = async () => {
    setSaving(true);
    try {
      const res = await saveOfficeGrants(session.fileId, selected);
      qc.setQueryData<OfficeSession>(officeKeys.session(session.fileId), (s) => (s ? { ...s, grants: res.grants } : s));
      toast.success(res.grants.length ? `Freigegeben für ${res.grants.length} Person(en)` : 'Freigabe entfernt');
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
        {users.isLoading ? (
          <div className="flex justify-center py-6">
            <Spinner />
          </div>
        ) : (
          <UserPicker users={candidates} selected={selected} multi onToggle={(id) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))} />
        )}
      </div>
      <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border px-4 py-2.5">
        <p className="text-xs text-muted">Ausgewählte bekommen eine Benachrichtigung mit Link.</p>
        <Button loading={saving} onClick={() => void save()}>
          Speichern
        </Button>
      </div>
    </div>
  );
}

function LinkTab({ session }: { session: OfficeSession }) {
  const setLinkAccess = useSetLinkAccess(session);
  const [busy, setBusy] = useState(false);
  const toggle = async (v: boolean) => {
    setBusy(true);
    try {
      await setLinkAccess(v);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-4 px-4 py-4 text-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <div className="font-medium">Alle aus der Organisation mit dem Link</div>
          <p className="mt-0.5 text-xs text-muted">
            Jede angemeldete Person deiner Organisation kann das Dokument über den Link mitbearbeiten – z. B. wenn du ihn in Mattermost, Teams oder per Mail
            weitergibst. Gäste und Personen ohne Tellr-Konto nicht.
          </p>
        </div>
        <Switch checked={session.linkAccess} disabled={busy} onChange={(v) => void toggle(v)} />
      </div>
      <div className="flex gap-2">
        <Input readOnly value={docUrl(session.fileId)} onFocus={(e) => e.currentTarget.select()} />
        <Button variant="secondary" icon={<Link2 className="h-4 w-4" />} onClick={() => void copyText(docUrl(session.fileId), 'Link kopiert')}>
          Kopieren
        </Button>
      </div>
      {!session.linkAccess && <p className="text-xs text-muted">Ohne Link-Freigabe öffnen den Link nur Personen, denen du das Dokument freigegeben hast.</p>}
    </div>
  );
}
