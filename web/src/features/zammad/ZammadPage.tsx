/**
 * Bereich „Zammad“: Ansichten wie in Zammad (meine Tickets, offen …) und Suche links, Ticketliste, Ticket mit
 * Verlauf, Antwort (E-Mail über Zammad), Notiz/Telefonnotiz und Eigenschaften (Status, Priorität, Gruppe, Besitzer).
 * Zustand steckt in der URL: /zammad?view=my_assigned&q=Drucker&page=2&id=42
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  LifeBuoy,
  ListFilter,
  Lock,
  Mail,
  Paperclip,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  StickyNote,
  Tag,
  UserCheck,
  UserMinus,
  X,
} from 'lucide-react';
import type { UploadInfo, ZammadArticleInput, ZammadMeta, ZammadTicket, ZammadTicketDetail, ZammadTicketUpdate } from '@tellr/shared';
import { errorMessage, uploadFile } from '@/lib/api';
import { cn, textToHtml } from '@/lib/utils';
import { Badge, Button, Card, Checkbox, EmptyState, Field, IconButton, Input, Select, Skeleton, Textarea, copyText, useContextMenu, type MenuItem } from '@/components/ui';
import { InstanceSwitcher, useInstanceFromUrl } from '@/features/service-instances/components';
import { refreshZammad, useZammadConfig, useZammadList, useZammadMeta, useZammadStatus, useZammadTicket, zammadApi } from './api';
import { ArticleView, formatDate, priorityLabel, StateBadge, stateLabel, TicketRow, UserSearchInput } from './components';
import { NewTicketDialog } from './NewTicketDialog';
import { ZammadSetup } from './ZammadSettings';
import { zammadTexts } from './texts';

const PAGE_SIZE = 25;

export function ZammadPage() {
  useInstanceFromUrl('zammad');
  const { data: config, isLoading } = useZammadConfig();
  if (isLoading) {
    return (
      <div className="p-8">
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }
  if (!config?.enabled) {
    return <EmptyState icon={<LifeBuoy />} title="Zammad nicht aktiviert">Die Anbindung an Zammad wurde vom Administrator deaktiviert.</EmptyState>;
  }
  if (!config.configured) {
    return (
      <div className="flex h-full items-center justify-center overflow-auto p-6">
        <Card className="w-full max-w-lg animate-scale-in" bodyClassName="p-7">
          <ZammadSetup />
        </Card>
      </div>
    );
  }
  return <ZammadBrowser baseUrl={config.baseUrl} instanceId={config.active?.id ?? ''} />;
}

/* ───────────────────────────── Browser ───────────────────────────── */

function ZammadBrowser({ baseUrl, instanceId }: { baseUrl: string | null; instanceId: string }) {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const num = (k: string) => (params.get(k) && /^\d+$/.test(params.get(k)!) ? Number(params.get(k)) : undefined);
  const page = Math.max(1, num('page') ?? 1);
  const selected = num('id') ?? null;
  const [showNav, setShowNav] = useState(false);
  const [creating, setCreating] = useState(false);
  const ctx = useContextMenu();
  const qc = useQueryClient();

  const status = useZammadStatus(instanceId, !!instanceId);
  const overviews = status.data?.overviews ?? [];
  const view = q ? undefined : (params.get('view') ?? overviews[0]?.link);
  const list = useZammadList({ view, q: q || undefined, page, pageSize: PAGE_SIZE }, !!q || !!view || status.isError);
  const meta = useZammadMeta();

  const set = (patch: Record<string, string | number | undefined | null>, resetPage = true) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined || v === null || v === '') next.delete(k);
      else next.set(k, String(v));
    }
    if (resetPage && !('page' in patch)) next.delete('page');
    setParams(next, { replace: true });
  };

  const [input, setInput] = useState(q);
  useEffect(() => setInput(q), [q]);
  useEffect(() => {
    if (input === q) return;
    const t = setTimeout(() => set({ q: input.trim() || undefined }), 400);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  const total = list.data?.count ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const currentView = overviews.find((o) => o.link === view);

  const ticketMenu = (t: ZammadTicket): MenuItem[] => [
    { label: 'Öffnen', icon: <LifeBuoy />, onClick: () => set({ id: t.id }, false) },
    { label: 'In Zammad öffnen', icon: <ExternalLink />, onClick: () => window.open(t.url, '_blank', 'noopener,noreferrer') },
    { divider: true, label: '' },
    { label: 'Ticketnummer kopieren', icon: <Copy />, onClick: () => void copyText(`#${t.number}`, 'Ticketnummer kopiert') },
    { label: 'Link kopieren', icon: <Copy />, onClick: () => void copyText(t.url, 'Link kopiert') },
  ];

  return (
    <div className="flex h-full min-h-0">
      {/* ── Ansichten ── */}
      <aside
        className={cn(
          'w-64 shrink-0 flex-col overflow-y-auto border-r border-border bg-sidebar',
          showNav ? 'fixed inset-y-0 left-0 z-40 flex shadow-pop lg:static lg:shadow-none' : selected ? 'hidden 2xl:flex' : 'hidden lg:flex',
        )}
      >
        <div className="flex items-center gap-3 px-5 pb-3 pt-5">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-soft text-primary">
            <LifeBuoy className="h-[18px] w-[18px]" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold tracking-tight">Zammad</div>
            <div className="truncate text-xs text-muted">{status.data?.me.name ?? 'Helpdesk'}</div>
          </div>
          {showNav && (
            <IconButton label="Schließen" size="icon-sm" onClick={() => setShowNav(false)}>
              <X className="h-4 w-4" />
            </IconButton>
          )}
        </div>
        <div className="space-y-2 px-4 pb-3">
          <InstanceSwitcher texts={zammadTexts} className="w-full" onChange={() => setParams(new URLSearchParams())} />
          {meta.data?.me.agent !== false && (
            <Button variant="primary" size="sm" className="w-full justify-center" icon={<Plus className="h-4 w-4" />} onClick={() => setCreating(true)}>
              Neues Ticket
            </Button>
          )}
        </div>
        <nav className="space-y-0.5 px-3 pb-6">
          <div className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">Ansichten</div>
          {status.isLoading && <Skeleton className="mx-2 h-24 rounded-lg" />}
          {status.error && <p className="px-2.5 text-xs text-danger">{errorMessage(status.error)}</p>}
          {overviews.map((o) => (
            <button
              key={o.link}
              type="button"
              onClick={() => {
                set({ view: o.link, q: undefined, id: undefined });
                setShowNav(false);
              }}
              className={cn(
                'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm',
                !q && view === o.link ? 'bg-primary-soft font-medium text-primary' : 'text-fg hover:bg-hover',
              )}
            >
              <span className="min-w-0 flex-1 truncate">{o.name}</span>
              {o.count > 0 && <span className="shrink-0 text-xs tabular-nums text-muted">{o.count.toLocaleString('de-DE')}</span>}
            </button>
          ))}
          {baseUrl && (
            <a href={baseUrl} target="_blank" rel="noopener noreferrer" className="mt-4 flex items-center gap-1.5 px-2.5 text-xs text-muted hover:text-fg">
              <ExternalLink className="h-3.5 w-3.5" /> Zammad öffnen
            </a>
          )}
        </nav>
      </aside>
      {showNav && <div className="fixed inset-0 z-30 bg-black/30 lg:hidden" onClick={() => setShowNav(false)} />}

      {/* ── Liste ── */}
      <section className={cn('flex min-w-0 flex-col', selected ? 'hidden w-[420px] shrink-0 lg:flex' : 'flex-1')}>
        <div className="flex shrink-0 items-center gap-2 border-b border-border bg-surface px-4 py-3">
          <IconButton label="Ansichten" variant="outline" className={selected ? '2xl:hidden' : 'lg:hidden'} onClick={() => setShowNav(true)}>
            <ListFilter className="h-4 w-4" />
          </IconButton>
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
            <Input
              className="h-10 pl-9 pr-9"
              placeholder="Tickets durchsuchen (Nummer, Titel, Kunde, Text)"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && set({ q: input.trim() || undefined })}
            />
            {input && (
              <button type="button" className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-subtle hover:text-fg" onClick={() => setInput('')} aria-label="Leeren">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <IconButton label="Aktualisieren" onClick={() => refreshZammad(qc)}>
            <RefreshCw className={cn('h-4 w-4', list.isFetching && 'animate-spin')} />
          </IconButton>
        </div>

        <div className="flex shrink-0 items-center gap-2 px-4 pt-3 text-xs text-muted">
          <span className="truncate font-medium text-fg">{q ? `Suche „${q}“` : (currentView?.name ?? '')}</span>
          <span className="ml-auto shrink-0 tabular-nums">{total ? `${total.toLocaleString('de-DE')} ${total === 1 ? 'Ticket' : 'Tickets'}` : ''}</span>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          {list.isLoading || (status.isLoading && !q) ? (
            <div className="space-y-1.5 px-2">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-16 w-full rounded-xl" />
              ))}
            </div>
          ) : list.error ? (
            <EmptyState icon={<LifeBuoy />} title="Tickets nicht verfügbar">
              {errorMessage(list.error)}
            </EmptyState>
          ) : !list.data?.tickets.length ? (
            <EmptyState icon={q ? <Search /> : <LifeBuoy />} title={q ? 'Keine Tickets gefunden' : 'Keine Tickets in dieser Ansicht'}>
              {q ? 'Passe den Suchbegriff an.' : 'Hier ist gerade nichts zu tun.'}
            </EmptyState>
          ) : (
            <div className={cn('space-y-0.5 transition-opacity', list.isPlaceholderData && 'opacity-60')}>
              {list.data.tickets.map((t) => (
                <TicketRow key={t.id} ticket={t} selected={selected === t.id} onSelect={() => set({ id: t.id }, false)} onContextMenu={(e) => ctx.open(e, () => ticketMenu(t))} />
              ))}
            </div>
          )}
        </div>

        {pages > 1 && (
          <div className="flex shrink-0 items-center justify-between border-t border-border px-4 py-2.5">
            <Button size="sm" variant="ghost" icon={<ChevronLeft className="h-4 w-4" />} disabled={page <= 1} onClick={() => set({ page: page - 1 }, false)}>
              Zurück
            </Button>
            <span className="text-xs tabular-nums text-muted">
              Seite {page} von {pages}
            </span>
            <Button size="sm" variant="ghost" disabled={page >= pages} onClick={() => set({ page: page + 1 }, false)}>
              Weiter <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        )}
      </section>

      {ctx.menu}
      {/* ── Ticket ── */}
      {selected ? (
        <section className="min-w-0 flex-1 border-l border-border bg-surface animate-slide-in-right">
          <TicketView key={selected} id={selected} meta={meta.data ?? null} onClose={() => set({ id: undefined }, false)} />
        </section>
      ) : (
        <section className="hidden min-w-0 flex-1 items-center justify-center border-l border-border bg-surface-2/30 2xl:flex">
          <EmptyState icon={<LifeBuoy />} title="Ticket auswählen">
            Verlauf lesen, per E-Mail antworten, Notizen schreiben und Status, Priorität oder Zuständigkeit ändern.
            <div className="mt-3 text-xs">
              Token verwalten unter{' '}
              <Link className="text-primary hover:underline" to="/settings/zammad">
                Einstellungen → Zammad
              </Link>
            </div>
          </EmptyState>
        </section>
      )}
      <NewTicketDialog open={creating} onClose={() => setCreating(false)} onCreated={(t) => set({ id: t.id }, false)} />
    </div>
  );
}

/* ───────────────────────────── Ticket ───────────────────────────── */

const isPending = (type: string | null | undefined) => !!type && type.startsWith('pending');

/** Morgen 9 Uhr als Wert für <input type="datetime-local"> */
function tomorrowNine(): string {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return toLocalInput(d.toISOString());
}

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

function TicketView({ id, meta, onClose }: { id: number; meta: ZammadMeta | null; onClose: () => void }) {
  const detail = useZammadTicket(id);
  const qc = useQueryClient();

  if (detail.isLoading) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-40 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
      </div>
    );
  }
  if (detail.error || !detail.data) {
    return (
      <div className="p-6">
        <IconButton label="Schließen" onClick={onClose}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <EmptyState icon={<LifeBuoy />} title="Ticket nicht verfügbar">
          {errorMessage(detail.error)}
        </EmptyState>
      </div>
    );
  }
  const d = detail.data;
  const t = d.ticket;
  const agent = meta?.me.agent !== false;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-start gap-3 border-b border-border px-5 py-4">
        <IconButton label="Schließen" size="icon-sm" className="mt-0.5" onClick={onClose}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className="tabular-nums">#{t.number}</span>
            <StateBadge ticket={t} />
            {t.group && <span className="truncate">· {t.group}</span>}
          </div>
          <h2 className="mt-0.5 truncate text-lg font-semibold tracking-tight" title={t.title}>
            {t.title}
          </h2>
        </div>
        <a
          href={t.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted hover:bg-hover hover:text-fg"
        >
          <ExternalLink className="h-4 w-4" /> <span className="hidden sm:inline">In Zammad öffnen</span>
        </a>
      </div>

      <div className="flex min-h-0 flex-1 flex-col xl:flex-row">
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <div className="space-y-3 p-5">
            {d.articles.length ? d.articles.map((a) => <ArticleView key={a.id} ticketId={t.id} article={a} />) : <p className="text-sm text-muted">Noch keine Artikel.</p>}
          </div>
          {agent ? (
            <ReplyBox detail={d} meta={meta} onDone={() => refreshZammad(qc, t.id)} />
          ) : (
            <p className="px-5 pb-6 text-xs text-muted">Antworten und Änderungen sind mit einem Agenten-Token möglich – dein Token hat nur Kundenrechte.</p>
          )}
        </div>
        <aside className="shrink-0 border-t border-border bg-surface-2/30 xl:w-72 xl:overflow-y-auto xl:border-l xl:border-t-0">
          <TicketProperties ticket={t} tags={d.tags} meta={meta} editable={agent} />
        </aside>
      </div>
    </div>
  );
}

function TicketProperties({ ticket: t, tags, meta, editable }: { ticket: ZammadTicket; tags: string[]; meta: ZammadMeta | null; editable: boolean }) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [pendingState, setPendingState] = useState<number | null>(null);
  const [pendingTime, setPendingTime] = useState(toLocalInput(t.pendingTime) || tomorrowNine());
  const [ownerQuery, setOwnerQuery] = useState('');

  const save = async (patch: ZammadTicketUpdate, msg = 'Ticket aktualisiert') => {
    setBusy(true);
    try {
      await zammadApi(`/zammad/tickets/${t.id}`, { method: 'PUT', body: patch });
      toast.success(msg);
      setPendingState(null);
      refreshZammad(qc, t.id);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  // Zusammenfassen/Entfernen geht nur in Zammad selbst
  const states = (meta?.states ?? []).filter((s) => (s.type !== 'merged' && s.type !== 'removed') || s.id === t.stateId);
  const chosenPending = pendingState != null ? states.find((s) => s.id === pendingState) : null;
  const currentPending = isPending(t.stateType);

  const row = (label: string, children: React.ReactNode) => (
    <div>
      <div className="mb-1 text-xs text-subtle">{label}</div>
      {children}
    </div>
  );

  return (
    <div className="space-y-4 p-5 text-sm">
      {row(
        'Status',
        editable && states.length ? (
          <Select
            value={pendingState ?? t.stateId ?? ''}
            disabled={busy}
            onChange={(e) => {
              const s = states.find((x) => x.id === Number(e.target.value));
              if (!s) return;
              if (isPending(s.type)) setPendingState(s.id);
              else void save({ stateId: s.id }, `Status: ${stateLabel(s.name)}`);
            }}
          >
            {t.stateId != null && !states.some((s) => s.id === t.stateId) && <option value={t.stateId}>{stateLabel(t.state)}</option>}
            {states.map((s) => (
              <option key={s.id} value={s.id}>
                {stateLabel(s.name)}
              </option>
            ))}
          </Select>
        ) : (
          <StateBadge ticket={t} />
        ),
      )}
      {(chosenPending || (currentPending && editable)) &&
        row(
          'Wiedervorlage',
          <div className="space-y-2">
            <Input type="datetime-local" value={pendingTime} onChange={(e) => setPendingTime(e.target.value)} />
            <Button
              size="sm"
              variant={chosenPending ? 'primary' : 'secondary'}
              loading={busy}
              disabled={!pendingTime}
              onClick={() => void save({ ...(chosenPending ? { stateId: chosenPending.id } : {}), pendingTime: fromLocalInput(pendingTime) })}
            >
              {chosenPending ? `„${stateLabel(chosenPending.name)}“ setzen` : 'Zeit speichern'}
            </Button>
            {chosenPending && (
              <Button size="sm" variant="ghost" onClick={() => setPendingState(null)}>
                Abbrechen
              </Button>
            )}
          </div>,
        )}
      {!editable && t.pendingTime && row('Wiedervorlage', formatDate(t.pendingTime))}
      {row(
        'Priorität',
        editable && meta?.priorities.length ? (
          <Select value={t.priorityId ?? ''} disabled={busy} onChange={(e) => void save({ priorityId: Number(e.target.value) }, 'Priorität geändert')}>
            {meta.priorities.map((p) => (
              <option key={p.id} value={p.id}>
                {priorityLabel(p.name)}
              </option>
            ))}
          </Select>
        ) : (
          <span>{priorityLabel(t.priority)}</span>
        ),
      )}
      {row(
        'Gruppe',
        editable && meta?.groups.length ? (
          <Select value={t.groupId ?? ''} disabled={busy} onChange={(e) => void save({ groupId: Number(e.target.value) }, 'Gruppe geändert')}>
            {t.groupId != null && !meta.groups.some((g) => g.id === t.groupId) && <option value={t.groupId}>{t.group ?? `#${t.groupId}`}</option>}
            {meta.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        ) : (
          <span>{t.group ?? '–'}</span>
        ),
      )}
      {row(
        'Zuständig',
        <div className="space-y-2">
          <div className="truncate">{t.owner ? t.owner.name : <span className="text-muted">nicht zugewiesen</span>}</div>
          {editable && (
            <>
              <div className="flex flex-wrap gap-1.5">
                {meta && t.owner?.id !== meta.me.id && (
                  <Button size="sm" icon={<UserCheck className="h-3.5 w-3.5" />} disabled={busy} onClick={() => void save({ ownerId: meta.me.id }, 'Dir zugewiesen')}>
                    Mir zuweisen
                  </Button>
                )}
                {t.owner && (
                  <Button size="sm" variant="ghost" icon={<UserMinus className="h-3.5 w-3.5" />} disabled={busy} onClick={() => void save({ ownerId: null }, 'Zuweisung aufgehoben')}>
                    Freigeben
                  </Button>
                )}
              </div>
              <UserSearchInput
                agents
                value={ownerQuery}
                onChange={setOwnerQuery}
                placeholder="Andere Person zuweisen …"
                onPick={(u) => {
                  setOwnerQuery('');
                  void save({ ownerId: u.id }, `${u.name} zugewiesen`);
                }}
              />
            </>
          )}
        </div>,
      )}
      {row(
        'Kunde',
        t.customer ? (
          <div className="min-w-0">
            <div className="truncate">{t.customer.name}</div>
            {t.customer.email && (
              <a href={`mailto:${t.customer.email}`} className="block truncate text-xs text-primary hover:underline">
                {t.customer.email}
              </a>
            )}
            {t.organization && <div className="truncate text-xs text-muted">{t.organization}</div>}
          </div>
        ) : (
          '–'
        ),
      )}
      {tags.length > 0 &&
        row(
          'Tags',
          <div className="flex flex-wrap gap-1">
            {tags.map((tag) => (
              <Badge key={tag} tone="neutral">
                <Tag className="mr-1 h-3 w-3" />
                {tag}
              </Badge>
            ))}
          </div>,
        )}
      <div className="space-y-0.5 border-t border-border pt-3 text-xs text-muted">
        <div>Angelegt: {formatDate(t.createdAt) || '–'}</div>
        <div>Aktualisiert: {formatDate(t.updatedAt) || '–'}</div>
      </div>
    </div>
  );
}

/* ───────────────────────────── Antworten ───────────────────────────── */

type Kind = ZammadArticleInput['kind'];

/** Adresse des Kunden für die Antwort: letzte Kunden-Mail, sonst Kundenadresse */
function replyTarget(d: ZammadTicketDetail): string {
  const last = [...d.articles].reverse().find((a) => a.sender === 'Customer' && a.type === 'email' && a.from);
  return last?.from ?? d.ticket.customer?.email ?? '';
}

function ReplyBox({ detail, meta, onDone }: { detail: ZammadTicketDetail; meta: ZammadMeta | null; onDone: () => void }) {
  const t = detail.ticket;
  const [kind, setKind] = useState<Kind>('email');
  const [text, setText] = useState('');
  const [to, setTo] = useState(() => replyTarget(detail));
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState(t.title);
  const [internal, setInternal] = useState(true);
  const [afterState, setAfterState] = useState<string>('');
  const [files, setFiles] = useState<{ name: string; upload?: UploadInfo; error?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const uploading = files.some((f) => !f.upload && !f.error);

  const nonPendingStates = (meta?.states ?? []).filter((s) => !isPending(s.type) && s.type !== 'merged' && s.type !== 'removed');

  const addFiles = (list: FileList | null) => {
    for (const file of Array.from(list ?? [])) {
      const entry = { name: file.name };
      setFiles((f) => [...f, entry]);
      uploadFile(file, file.name)
        .then((up) => setFiles((f) => f.map((x) => (x === entry ? { ...x, upload: up } : x))))
        .catch((err) => setFiles((f) => f.map((x) => (x === entry ? { ...x, error: errorMessage(err) } : x))));
    }
  };

  const submit = async () => {
    if (!text.trim()) return;
    setBusy(true);
    try {
      const body: ZammadArticleInput = {
        kind,
        html: textToHtml(text),
        internal: kind === 'email' ? false : internal,
        ...(kind === 'email' ? { to, cc: cc || undefined, subject } : {}),
        uploadIds: files.map((f) => f.upload?.id).filter((x): x is string => !!x),
        ...(afterState ? { update: { stateId: Number(afterState) } } : {}),
      };
      await zammadApi(`/zammad/tickets/${t.id}/articles`, { method: 'POST', body });
      toast.success(kind === 'email' ? 'Antwort an Zammad übergeben – Zammad versendet sie' : 'Notiz gespeichert');
      setText('');
      setFiles([]);
      setAfterState('');
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const tab = (k: Kind, label: string, icon: React.ReactNode) => (
    <button
      type="button"
      onClick={() => setKind(k)}
      className={cn('inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-sm', kind === k ? 'bg-primary-soft font-medium text-primary' : 'text-muted hover:bg-hover hover:text-fg')}
    >
      {icon}
      {label}
    </button>
  );

  return (
    <div className="border-t border-border px-5 py-4">
      <div className="mb-3 flex flex-wrap items-center gap-1">
        {tab('email', 'Antworten', <Mail className="h-4 w-4" />)}
        {tab('note', 'Notiz', <StickyNote className="h-4 w-4" />)}
        {tab('phone', 'Telefonnotiz', <Phone className="h-4 w-4" />)}
      </div>
      {kind === 'email' && (
        <div className="mb-2 grid gap-2 sm:grid-cols-2">
          <Field label="An">
            <Input value={to} onChange={(e) => setTo(e.target.value)} placeholder="kunde@example.com" />
          </Field>
          <Field label="Cc">
            <Input value={cc} onChange={(e) => setCc(e.target.value)} />
          </Field>
          <Field label="Betreff" className="sm:col-span-2">
            <Input value={subject} onChange={(e) => setSubject(e.target.value)} />
          </Field>
        </div>
      )}
      <Textarea
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={kind === 'email' ? 'Antwort an den Kunden …' : kind === 'phone' ? 'Was wurde besprochen?' : 'Notiz …'}
        onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === 'Enter' && void submit()}
      />
      {files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {files.map((f, i) => (
            <span key={i} className={cn('inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs', f.error ? 'border-danger text-danger' : 'border-border')} title={f.error}>
              <Paperclip className="h-3.5 w-3.5" />
              <span className="max-w-[200px] truncate">{f.name}</span>
              {!f.upload && !f.error && <span className="text-subtle">…</span>}
              <button type="button" aria-label="Entfernen" onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}>
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted hover:bg-hover hover:text-fg">
          <Paperclip className="h-4 w-4" /> Anhang
          <input type="file" multiple className="hidden" onChange={(e) => (addFiles(e.target.files), (e.target.value = ''))} />
        </label>
        {kind !== 'email' && <Checkbox checked={internal} onChange={setInternal} label={<span className="inline-flex items-center gap-1"><Lock className="h-3.5 w-3.5" /> intern</span>} />}
        <div className="ml-auto flex items-center gap-2">
          {meta && nonPendingStates.length > 0 && (
            <Select value={afterState} onChange={(e) => setAfterState(e.target.value)} className="h-8 w-auto py-0 text-sm" aria-label="Status danach">
              <option value="">Status unverändert</option>
              {nonPendingStates.map((s) => (
                <option key={s.id} value={s.id}>
                  danach: {stateLabel(s.name)}
                </option>
              ))}
            </Select>
          )}
          <Button
            variant="primary"
            size="sm"
            loading={busy}
            disabled={!text.trim() || uploading || (kind === 'email' && !to.trim())}
            icon={kind === 'email' ? <Send className="h-4 w-4" /> : <StickyNote className="h-4 w-4" />}
            onClick={() => void submit()}
          >
            {kind === 'email' ? 'Senden' : 'Speichern'}
          </Button>
        </div>
      </div>
    </div>
  );
}
