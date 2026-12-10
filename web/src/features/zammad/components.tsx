/** Bausteine des Zammad-Bereichs: Status-Badge, Ticketzeile, Artikel, Benutzersuche */
import { useEffect, useMemo, useRef, useState } from 'react';
import { format, formatDistanceToNow } from 'date-fns';
import { de } from 'date-fns/locale';
import { Lock, Mail, MessageSquare, Paperclip, Phone, StickyNote, User } from 'lucide-react';
import type { ZammadArticle, ZammadTicket, ZammadUserHit } from '@tellr/shared';
import { Badge, Input, Spinner, type BadgeTone } from '@/components/ui';
import { sanitizeWikiHtml, stripRemoteContent } from '@/features/mail/sanitize';
import { cn, formatSize } from '@/lib/utils';
import { attachmentUrl, searchUsers } from './api';
import '@/features/bookstack/bookstack.css';

export function formatDate(iso: string | null | undefined, withTime = true): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return format(d, withTime ? 'd. MMM yyyy, HH:mm' : 'd. MMM yyyy', { locale: de });
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : formatDistanceToNow(d, { locale: de, addSuffix: true });
}

/** Zammad-Standardnamen auf Deutsch, eigene Status bleiben wie angelegt */
const STATE_LABELS: Record<string, string> = {
  new: 'neu',
  open: 'offen',
  closed: 'geschlossen',
  merged: 'zusammengefasst',
  removed: 'entfernt',
  'pending reminder': 'warten auf Erinnerung',
  'pending close': 'warten auf Schließen',
};

export const stateLabel = (name: string | null | undefined) => (name ? (STATE_LABELS[name.toLowerCase()] ?? name) : '–');

/** Prioritäten heißen in Zammad „1 low“, „2 normal“, „3 high“ */
const PRIORITY_LABELS: Record<string, string> = { '1 low': 'niedrig', '2 normal': 'normal', '3 high': 'hoch' };
export const priorityLabel = (name: string | null | undefined) => (name ? (PRIORITY_LABELS[name.toLowerCase()] ?? name) : '–');

export function stateTone(type: string | null | undefined): BadgeTone {
  if (!type) return 'neutral';
  if (type === 'new') return 'info';
  if (type === 'open') return 'primary';
  if (type.startsWith('pending')) return 'warning';
  if (type === 'closed') return 'success';
  return 'neutral';
}

export function StateBadge({ ticket }: { ticket: Pick<ZammadTicket, 'state' | 'stateType'> }) {
  return <Badge tone={stateTone(ticket.stateType)}>{stateLabel(ticket.state)}</Badge>;
}

/** Hohe Priorität hervorheben (Zammad: Name beginnt mit 3 bzw. enthält „high“) */
export const isHighPriority = (p: string | null | undefined) => !!p && (/^[3-9]\b/.test(p) || /high|hoch|dringend|urgent/i.test(p));

export function TicketRow({ ticket, selected, onSelect, onContextMenu }: { ticket: ZammadTicket; selected: boolean; onSelect: () => void; onContextMenu?: (e: React.MouseEvent) => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      onContextMenu={onContextMenu}
      className={cn(
        'block w-full rounded-xl px-3 py-2.5 text-left transition-colors',
        selected ? 'bg-primary-soft' : 'hover:bg-hover',
      )}
    >
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-xs tabular-nums text-subtle">#{ticket.number}</span>
        <span className={cn('min-w-0 flex-1 truncate text-sm font-medium', !ticket.open && 'text-muted')}>{ticket.title}</span>
        <span className="shrink-0 text-xs text-subtle" title={formatDate(ticket.updatedAt)}>
          {ago(ticket.updatedAt)}
        </span>
      </div>
      <div className="mt-1 flex items-center gap-2 text-xs text-muted">
        <StateBadge ticket={ticket} />
        {isHighPriority(ticket.priority) && <Badge tone="danger">{priorityLabel(ticket.priority)}</Badge>}
        <span className="min-w-0 flex-1 truncate">
          {[ticket.customer?.name, ticket.organization && ticket.organization !== ticket.customer?.name ? ticket.organization : null].filter(Boolean).join(' · ')}
        </span>
        {ticket.owner ? (
          <span className="flex shrink-0 items-center gap-1 truncate text-subtle" title={`Zuständig: ${ticket.owner.name}`}>
            <User className="h-3 w-3" />
            {ticket.owner.name.split(' ')[0]}
          </span>
        ) : (
          <span className="shrink-0 text-subtle">nicht zugewiesen</span>
        )}
      </div>
    </button>
  );
}

const TYPE_ICON: Record<string, typeof Mail> = { email: Mail, phone: Phone, note: StickyNote, web: MessageSquare };
const TYPE_LABEL: Record<string, string> = { email: 'E-Mail', phone: 'Telefon', note: 'Notiz', web: 'Web', sms: 'SMS', chat: 'Chat' };

/** Ein Artikel des Ticketverlaufs; externe Bilder erst auf Wunsch */
export function ArticleView({ ticketId, article }: { ticketId: number; article: ZammadArticle }) {
  const [remote, setRemote] = useState(false);
  const { html, removed } = useMemo(() => {
    const clean = sanitizeWikiHtml(article.html);
    return remote ? { html: clean, removed: 0 } : stripRemoteContent(clean);
  }, [article.html, remote]);
  const Icon = TYPE_ICON[article.type ?? ''] ?? MessageSquare;
  const customer = article.sender === 'Customer';
  const system = article.sender === 'System';
  return (
    <article
      className={cn(
        'rounded-xl border px-4 py-3',
        article.internal ? 'border-dashed border-warning/60 bg-warning/5' : customer ? 'border-border bg-surface' : system ? 'border-border bg-surface-2/50' : 'border-primary/25 bg-primary-soft/40',
      )}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted">
        <Icon className="h-3.5 w-3.5 shrink-0" />
        <span className="font-medium text-fg">{article.from || article.createdBy || (customer ? 'Kunde' : 'Agent')}</span>
        {article.to && <span className="truncate">an {article.to}</span>}
        <span className="text-subtle">· {TYPE_LABEL[article.type ?? ''] ?? article.type}</span>
        {article.internal && (
          <span className="flex items-center gap-1 text-warning">
            <Lock className="h-3 w-3" /> intern
          </span>
        )}
        <span className="ml-auto shrink-0 text-subtle" title={formatDate(article.createdAt)}>
          {formatDate(article.createdAt)}
        </span>
      </header>
      {article.subject && article.type === 'email' && <div className="mt-1 text-sm font-medium">{article.subject}</div>}
      {html.trim() ? (
        <div className="wiki-content mt-2 max-w-none overflow-x-auto break-words text-sm" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <p className="mt-2 text-sm text-subtle">(kein Text)</p>
      )}
      {removed > 0 && (
        <button type="button" className="mt-2 text-xs text-primary hover:underline" onClick={() => setRemote(true)}>
          {removed === 1 ? '1 externes Bild blockiert' : `${removed} externe Bilder blockiert`} – laden
        </button>
      )}
      {article.attachments.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {article.attachments.map((a) => (
            <a
              key={a.id}
              href={attachmentUrl(ticketId, article.id, a.id)}
              download={a.filename}
              className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-surface px-2 py-1 text-xs hover:bg-hover"
              title={a.filename}
            >
              <Paperclip className="h-3.5 w-3.5 shrink-0 text-subtle" />
              <span className="truncate">{a.filename}</span>
              {a.size > 0 && <span className="shrink-0 text-subtle">{formatSize(a.size)}</span>}
            </a>
          ))}
        </div>
      )}
    </article>
  );
}

/**
 * Eingabe mit Vorschlägen aus Zammad (Kunden bzw. Agenten). Freitext bleibt erlaubt (z. B. neue Kundenadresse);
 * onPick liefert den gewählten Benutzer.
 */
export function UserSearchInput({
  value,
  onChange,
  onPick,
  agents = false,
  placeholder,
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (u: ZammadUserHit) => void;
  agents?: boolean;
  placeholder?: string;
  autoFocus?: boolean;
}) {
  const [hits, setHits] = useState<ZammadUserHit[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const picked = useRef(false);

  useEffect(() => {
    if (picked.current) {
      picked.current = false;
      return;
    }
    const q = value.trim();
    if (q.length < 2) {
      setHits([]);
      return;
    }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      setLoading(true);
      searchUsers(q, agents, ctl.signal)
        .then((r) => {
          setHits(r);
          setActive(0);
          setOpen(true);
        })
        .catch(() => setHits([]))
        .finally(() => setLoading(false));
    }, 250);
    return () => {
      clearTimeout(t);
      ctl.abort();
    };
  }, [value, agents]);

  const pick = (u: ZammadUserHit) => {
    picked.current = true;
    setOpen(false);
    onPick(u);
  };

  return (
    <div className="relative">
      <Input
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => hits.length && setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (!open || !hits.length) return;
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(hits.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(0, a - 1));
          } else if (e.key === 'Enter') {
            e.preventDefault();
            pick(hits[active]!);
          } else if (e.key === 'Escape') setOpen(false);
        }}
      />
      {loading && <Spinner className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2" />}
      {open && hits.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 max-h-64 overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-pop">
          {hits.map((u, i) => (
            <button
              key={u.id}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(u)}
              className={cn('block w-full rounded-lg px-2.5 py-1.5 text-left text-sm', i === active ? 'bg-hover' : 'hover:bg-hover')}
            >
              <div className="truncate font-medium">{u.name}</div>
              <div className="truncate text-xs text-muted">{[u.email, u.organization].filter(Boolean).join(' · ')}</div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
