/**
 * Bereich „Firmen“: links die Firmen aus den eigenen Kontakten (Favoriten, zuletzt geöffnet, alle) mit Suche, rechts
 * die Firmenseite – offene Vorgänge, Abschnitte anderer Module (Monitoring, Fernwartung …), gemeinsame Notizen und
 * Angaben, Ansprechpartner und der Verlauf der Firma. Adresse: /companies/<domain>
 */
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { formatDistanceToNow } from 'date-fns';
import { de } from 'date-fns/locale';
import {
  ArrowLeft,
  Briefcase,
  Building2,
  ExternalLink,
  History,
  Mail,
  Pencil,
  Phone,
  Plus,
  Search,
  Star,
  StickyNote,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { COMPANY_MAX_FACTS, type CompanyDetail, type CompanyFact, type CompanySummary } from '@tellr/shared';
import { Avatar, Button, EmptyState, IconButton, Input, Skeleton, Spinner, Textarea } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useFeature } from '@/lib/queries';
import { cn, openExternal } from '@/lib/utils';
import { useExtensions } from '@/modules/context';
import { openCompose } from '@/features/mail/compose-api';
import { contactKey } from '@/features/contacts/api';
import { PhoneLink } from '@/features/threecx/PhoneLink';
import { useTimeline } from '@/features/timeline/api';
import { TimelineRow, useOpenItem } from '@/features/timeline/items';
import { TimelineView } from '@/features/timeline/TimelineView';
import { companyPath, useCompanies, useCompany, useCompanyMutations } from './api';
import { CompanyCard } from './CompanyCard';

export function CompaniesPage() {
  const params = useParams();
  const raw = (params['*'] ?? '').split('/')[0] ?? '';
  const domain = raw ? decodeURIComponent(raw).toLowerCase() : null;

  return (
    <div className="flex h-full min-h-0">
      <aside className={cn('w-full shrink-0 flex-col border-r border-border bg-sidebar md:w-80', domain ? 'hidden md:flex' : 'flex')}>
        <CompanyList selected={domain} />
      </aside>
      {domain ? (
        <section className="min-w-0 flex-1 overflow-y-auto bg-surface-2/30">
          <CompanyView key={domain} domain={domain} />
        </section>
      ) : (
        <section className="hidden min-w-0 flex-1 items-center justify-center bg-surface-2/30 md:flex">
          <EmptyState icon={<Building2 />} title="Firma auswählen">
            Ansprechpartner, gemeinsame Notizen, offene Vorgänge, Monitoring und den ganzen Verlauf einer Firma auf einer Seite.
          </EmptyState>
        </section>
      )}
    </div>
  );
}

/* ───────────────────────────── Liste ───────────────────────────── */

const DOMAIN_RE = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

function CompanyList({ selected }: { selected: string | null }) {
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setQ(input.trim()), 250);
    return () => clearTimeout(t);
  }, [input]);
  const { data, isLoading, error, isPlaceholderData } = useCompanies(q);
  const navigate = useNavigate();

  const groups = useMemo(() => {
    const list = data ?? [];
    if (q) return [{ key: 'hits', label: `${list.length} ${list.length === 1 ? 'Treffer' : 'Treffer'}`, items: list }];
    const favorites = list.filter((c) => c.favorite);
    const recent = list
      .filter((c) => !c.favorite && c.lastViewedAt)
      .sort((a, b) => (b.lastViewedAt ?? '').localeCompare(a.lastViewedAt ?? ''))
      .slice(0, 5);
    const shown = new Set([...favorites, ...recent].map((c) => c.domain));
    return [
      { key: 'fav', label: 'Favoriten', items: favorites },
      { key: 'recent', label: 'Zuletzt geöffnet', items: recent },
      { key: 'all', label: 'Alle Firmen', items: list.filter((c) => !shown.has(c.domain)) },
    ].filter((g) => g.items.length);
  }, [data, q]);

  const typedDomain = input.trim().toLowerCase().replace(/^@/, '');
  const canOpenTyped = DOMAIN_RE.test(typedDomain) && !(data ?? []).some((c) => c.domain === typedDomain);

  return (
    <>
      <div className="flex items-center gap-3 px-5 pb-3 pt-5">
        <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary-soft text-primary">
          <Building2 className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold tracking-tight">Firmen</div>
          <div className="truncate text-xs text-muted">aus deinen Kontakten</div>
        </div>
      </div>
      <div className="px-4 pb-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input
            className="h-9 pl-9 pr-8"
            placeholder="Name oder Domain"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && canOpenTyped) navigate(companyPath(typedDomain));
            }}
          />
          {input && (
            <button type="button" className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-subtle hover:text-fg" onClick={() => setInput('')} aria-label="Leeren">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        {canOpenTyped && (
          <button type="button" onClick={() => navigate(companyPath(typedDomain))} className="mt-1.5 flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs text-primary hover:bg-hover">
            <ExternalLink className="h-3.5 w-3.5" /> Firmenseite für „{typedDomain}“ öffnen
          </button>
        )}
      </div>
      <nav className={cn('min-h-0 flex-1 overflow-y-auto px-3 pb-6 transition-opacity', isPlaceholderData && 'opacity-60')}>
        {isLoading ? (
          <div className="space-y-1.5 px-1">
            {Array.from({ length: 8 }, (_, i) => (
              <Skeleton key={i} className="h-11 w-full rounded-lg" />
            ))}
          </div>
        ) : error ? (
          <p className="px-2.5 text-sm text-danger">{errorMessage(error)}</p>
        ) : !groups.length ? (
          <EmptyState icon={<Building2 />} title={q ? 'Keine Firma gefunden' : 'Noch keine Firmen'}>
            {q ? 'Gib eine Domain ein, um ihre Firmenseite zu öffnen.' : 'Firmen entstehen aus den Domains deiner Kontakte (ohne Freemail-Adressen).'}
          </EmptyState>
        ) : (
          groups.map((g) => (
            <div key={g.key} className="mb-3">
              <div className="mb-1 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{g.label}</div>
              {g.items.map((c) => (
                <CompanyRow key={c.domain} company={c} selected={selected === c.domain} />
              ))}
            </div>
          ))
        )}
      </nav>
    </>
  );
}

function CompanyRow({ company: c, selected }: { company: CompanySummary; selected: boolean }) {
  return (
    <Link
      to={companyPath(c.domain)}
      className={cn('flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm', selected ? 'bg-primary-soft text-primary' : 'text-fg hover:bg-hover')}
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-xs font-semibold uppercase text-muted">{c.name.slice(0, 1)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{c.name}</span>
        <span className="block truncate text-xs text-muted">
          {c.name !== c.domain ? c.domain : ''}
          {c.name !== c.domain && c.contactCount ? ' · ' : ''}
          {c.contactCount ? `${c.contactCount} ${c.contactCount === 1 ? 'Kontakt' : 'Kontakte'}` : ''}
        </span>
      </span>
      {c.hasProfile && <StickyNote className="h-3.5 w-3.5 shrink-0 text-muted" aria-label="Mit Notizen" />}
      {c.favorite && <Star className="h-3.5 w-3.5 shrink-0 fill-amber-400 text-amber-400" aria-label="Favorit" />}
    </Link>
  );
}

/* ───────────────────────────── Firmenseite ───────────────────────────── */

function CompanyView({ domain }: { domain: string }) {
  const { data, isLoading, error } = useCompany(domain, true);
  const navigate = useNavigate();
  const panels = useExtensions('companyPanels');
  const actions = useExtensions('companyActions');
  const timeline = useFeature('timeline');
  const m = useCompanyMutations(domain);

  if (isLoading) {
    return (
      <div className="space-y-4 p-6">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-40 w-full rounded-2xl" />
        <Skeleton className="h-40 w-full rounded-2xl" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="p-6">
        <IconButton label="Zurück" className="md:hidden" onClick={() => navigate('/companies')}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <EmptyState icon={<Building2 />} title="Firmenseite nicht verfügbar">
          {errorMessage(error)}
        </EmptyState>
      </div>
    );
  }
  const sorted = [...panels].sort((a, b) => a.order - b.order);

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 sm:p-6">
      <header className="flex flex-wrap items-start gap-3">
        <IconButton label="Zurück" className="md:hidden" onClick={() => navigate('/companies')}>
          <ArrowLeft className="h-4 w-4" />
        </IconButton>
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary-soft text-lg font-semibold uppercase text-primary">{data.name.slice(0, 1)}</span>
        <div className="min-w-0 flex-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <span className="truncate">{data.name}</span>
            <button
              type="button"
              onClick={() => void m.setFavorite(!data.favorite).catch((e) => toast.error(errorMessage(e)))}
              title={data.favorite ? 'Aus den Favoriten entfernen' : 'Zu den Favoriten'}
              className="rounded-md p-1 text-muted hover:bg-hover hover:text-fg"
            >
              <Star className={cn('h-4 w-4', data.favorite && 'fill-amber-400 text-amber-400')} />
            </button>
          </h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
            <button type="button" onClick={() => openExternal(`https://${data.domain}`)} className="inline-flex items-center gap-1 hover:text-fg hover:underline">
              {data.domain} <ExternalLink className="h-3 w-3" />
            </button>
            <span>
              {data.contacts.length} {data.contacts.length === 1 ? 'Ansprechpartner' : 'Ansprechpartner'}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {actions.map((A, i) => (
            <A key={i} domain={data.domain} name={data.name} />
          ))}
        </div>
      </header>

      <div className="grid gap-4 xl:grid-cols-2">
        <div className="min-w-0 space-y-4">
          {timeline && <OpenCases company={data} />}
          {sorted.map((p) => (
            <p.component key={p.id} domain={data.domain} name={data.name} />
          ))}
          <ProfileCard company={data} />
        </div>
        <div className="min-w-0 space-y-4">
          <ContactsCard company={data} />
          {timeline && (
            <CompanyCard title="Verlauf" icon={<History />}>
              <TimelineView seed={{ domain: data.domain, company: data.name }} initialMode="company" hideModeSwitch className="h-[640px]" />
            </CompanyCard>
          )}
        </div>
      </div>
    </div>
  );
}

/** Offene Vorgänge (Tickets, Aufgaben, Monitoring …) aus dem Zeitstrahl der Firma */
function OpenCases({ company }: { company: CompanyDetail }) {
  // Gleiche Anfrage wie der Verlauf daneben – kommt aus demselben Zwischenspeicher
  const { data, isLoading } = useTimeline({ domain: company.domain, company: company.name }, 'company');
  const open = useOpenItem();
  const labels = useMemo(() => new Map((data?.sources ?? []).map((s) => [s.id, s.label])), [data]);
  // Monitoring-Meldungen stehen im eigenen Abschnitt „Monitoring“
  const items = useMemo(() => (data?.items ?? []).filter((i) => i.open && i.type !== 'alert'), [data]);
  return (
    <CompanyCard
      title="Offene Vorgänge"
      icon={<Briefcase />}
      count={items.length}
      tone={items.length ? 'warning' : 'primary'}
      loading={isLoading}
      empty={!items.length ? 'Keine offenen Tickets oder Aufgaben.' : undefined}
    >
      <ul className="-mx-2">
        {items.slice(0, 15).map((i) => (
          <TimelineRow key={`${i.source}|${i.id}`} item={i} onOpen={open} sourceLabel={labels.get(i.source)} />
        ))}
      </ul>
      {items.length > 15 && <p className="mt-1 text-xs text-muted">und {items.length - 15} weitere im Verlauf</p>}
    </CompanyCard>
  );
}

/* ───────────── Ansprechpartner ───────────── */

const SHOWN_CONTACTS = 8;

function ContactsCard({ company }: { company: CompanyDetail }) {
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const contacts = company.contacts;
  const shown = all ? contacts : contacts.slice(0, SHOWN_CONTACTS);
  return (
    <CompanyCard
      title="Ansprechpartner"
      icon={<Users />}
      count={contacts.length}
      empty={!contacts.length ? `In deinen Kontakten gibt es niemanden mit einer Adresse bei @${company.domain}.` : undefined}
    >
      <ul className="-mx-2 divide-y divide-border">
        {shown.map((c) => (
          <li key={contactKey(c)} className="flex items-start gap-2.5 px-2 py-2">
            <Avatar name={c.name} email={c.emails[0]} size={32} />
            <div className="min-w-0 flex-1">
              <button
                type="button"
                className="block max-w-full truncate text-left text-sm font-medium hover:underline"
                onClick={() => navigate(`/contacts?q=${encodeURIComponent(c.name)}&id=${encodeURIComponent(contactKey(c))}`)}
              >
                {c.name}
              </button>
              {(c.jobTitle || c.department) && <div className="truncate text-xs text-muted">{[c.jobTitle, c.department].filter(Boolean).join(' · ')}</div>}
              <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                {c.emails.slice(0, 2).map((e) => (
                  <button key={e} type="button" onClick={() => openCompose({ to: [{ name: c.name, address: e }] })} className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline">
                    <Mail className="h-3 w-3 shrink-0" />
                    <span className="truncate">{e}</span>
                  </button>
                ))}
                {c.phones.slice(0, 2).map((p) => (
                  <PhoneLink key={p.number} number={p.number} className="inline-flex items-center gap-1 text-primary hover:underline">
                    <Phone className="h-3 w-3 shrink-0" />
                    {p.number}
                  </PhoneLink>
                ))}
              </div>
            </div>
          </li>
        ))}
      </ul>
      {contacts.length > SHOWN_CONTACTS && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-1 text-xs text-muted hover:text-fg hover:underline">
          {all ? 'Weniger zeigen' : `Alle ${contacts.length} zeigen`}
        </button>
      )}
    </CompanyCard>
  );
}

/* ───────────── Notizen und Angaben (gemeinsam) ───────────── */

function ProfileCard({ company }: { company: CompanyDetail }) {
  const p = company.profile;
  const m = useCompanyMutations(company.domain);
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [notes, setNotes] = useState('');
  const [facts, setFacts] = useState<CompanyFact[]>([]);
  const [saving, setSaving] = useState(false);

  const start = () => {
    setName(p.name ?? '');
    setNotes(p.notes);
    setFacts(p.facts.length ? p.facts : [{ label: 'Kundennummer', value: '' }]);
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    try {
      await m.saveProfile({ name: name.trim() || null, notes, facts: facts.filter((f) => f.label.trim()).map((f) => ({ label: f.label.trim(), value: f.value.trim() })) });
      setEditing(false);
      toast.success('Firmenseite gespeichert');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  const setFact = (i: number, patch: Partial<CompanyFact>) => setFacts((list) => list.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const empty = !p.notes.trim() && !p.facts.length;

  return (
    <CompanyCard
      title="Notizen & Angaben"
      icon={<StickyNote />}
      actions={
        !editing && (
          <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={start}>
            Bearbeiten
          </Button>
        )
      }
    >
      {editing ? (
        <div className="space-y-3">
          <label className="block text-xs font-medium text-muted">
            Anzeigename
            <Input className="mt-1" value={name} onChange={(e) => setName(e.target.value)} placeholder={company.contactName ?? company.domain} maxLength={200} />
          </label>
          <div>
            <div className="text-xs font-medium text-muted">Angaben</div>
            <div className="mt-1 space-y-1.5">
              {facts.map((f, i) => (
                <div key={i} className="flex gap-1.5">
                  <Input className="w-2/5" value={f.label} onChange={(e) => setFact(i, { label: e.target.value })} placeholder="Bezeichnung" maxLength={80} />
                  <Input className="min-w-0 flex-1" value={f.value} onChange={(e) => setFact(i, { value: e.target.value })} placeholder="Wert" maxLength={500} />
                  <IconButton label="Entfernen" size="icon-sm" onClick={() => setFacts((list) => list.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
              ))}
            </div>
            {facts.length < COMPANY_MAX_FACTS && (
              <Button size="sm" variant="ghost" className="mt-1" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setFacts((list) => [...list, { label: '', value: '' }])}>
                Angabe hinzufügen
              </Button>
            )}
          </div>
          <label className="block text-xs font-medium text-muted">
            Notizen (für alle sichtbar)
            <Textarea className="mt-1 min-h-40" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Ansprechpartner für Notfälle, Besonderheiten der Umgebung, Absprachen …" />
          </label>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
              Abbrechen
            </Button>
            <Button size="sm" variant="primary" onClick={() => void save()} disabled={saving} icon={saving ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
              Speichern
            </Button>
          </div>
        </div>
      ) : empty ? (
        <p className="py-1 text-sm text-muted">
          Noch keine Notizen. Halte hier fest, was alle über diese Firma wissen sollten – z. B. Kundennummer, Vertrag, Besonderheiten.
        </p>
      ) : (
        <div className="space-y-3">
          {p.facts.length > 0 && (
            <dl className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] gap-x-4 gap-y-1 text-sm">
              {p.facts.map((f, i) => (
                <div key={i} className="contents">
                  <dt className="truncate text-muted">{f.label}</dt>
                  <dd className="min-w-0 break-words">{f.value || '–'}</dd>
                </div>
              ))}
            </dl>
          )}
          {p.notes.trim() && <p className="whitespace-pre-wrap break-words text-sm">{p.notes}</p>}
          {p.updatedAt && (
            <p className="text-xs text-muted">
              Zuletzt geändert {formatDistanceToNow(new Date(p.updatedAt), { addSuffix: true, locale: de })}
              {p.updatedBy ? ` von ${p.updatedBy}` : ''}
            </p>
          )}
        </div>
      )}
    </CompanyCard>
  );
}
