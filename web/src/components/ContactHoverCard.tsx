/**
 * Kontaktkarte beim Überfahren eines Namens (Teilnehmer, Organisator, Adress-Chips):
 * sucht die Adresse in allen Adressbüchern und Kontaktquellen und zeigt Telefon (Click-to-Call),
 * E-Mail (Verfassen in Tellr), Firma, Anschrift usw. – jeweils mit Kopieren.
 * Gesucht wird erst beim Öffnen; das Ergebnis bleibt einige Minuten im Cache.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Building2, Copy, ExternalLink, Globe, History, Mail, MapPin, Phone, UserPlus, UserRound } from 'lucide-react';
import type { Contact } from '@tellr/shared';
import { api } from '@/lib/api';
import { usePortalRoot } from '@/lib/portal-root';
import { useFeature, useSettings } from '@/lib/queries';
import { cn, isValidEmail, safeHttpUrl, safeImageSrc } from '@/lib/utils';
import { PhoneLink } from '@/features/threecx/PhoneLink';
import { canOpenTimeline, openTimeline } from '@/features/timeline/api';
import { EMAIL_TYPES, PHONE_TYPES, contactKey, typeLabel } from '@/features/contacts/api';
import { Avatar, Badge, Spinner, copyText } from './ui';

const OPEN_DELAY = 350;
const CLOSE_DELAY = 200;
const CARD_WIDTH = 320;

/** Wie viel ein Treffer zeigen kann – bei mehreren Kontakten mit derselben Adresse den ergiebigsten nehmen */
const richness = (c: Contact) =>
  c.phones.length * 3 + (c.company ? 2 : 0) + (c.jobTitle ? 1 : 0) + (c.addresses?.length ?? 0) + (c.photoUrl ? 1 : 0);

async function findContact(address: string, name?: string): Promise<Contact | null> {
  const lc = address.toLowerCase();
  const matches = (items: Contact[]) => items.filter((c) => c.emails.some((e) => e.address.toLowerCase() === lc));
  const search = (q: string) => api<{ items: Contact[] }>('/contacts', { query: { search: q, limit: 50 } }).then((r) => matches(r.items));
  let found = await search(address);
  // Manche Anbieter durchsuchen nur Namen: dann über den Namen suchen und per Adresse abgleichen
  if (!found.length && name && name.trim() && name.toLowerCase() !== lc) found = await search(name.trim());
  return found.sort((a, b) => richness(b) - richness(a))[0] ?? null;
}

function formatAddress(a: NonNullable<Contact['addresses']>[number]): string {
  return [a.street, [a.postalCode, a.city].filter(Boolean).join(' '), a.region, a.country].filter((x) => x && x.trim()).join(', ');
}

function CopyIcon({ value, what }: { value: string; what: string }) {
  return (
    <button
      type="button"
      onClick={() => void copyText(value, what)}
      className="shrink-0 rounded p-1 text-muted opacity-60 hover:bg-hover hover:text-fg hover:opacity-100 group-hover/row:opacity-100"
      title="Kopieren"
      aria-label="Kopieren"
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

function Line({ icon, label, children, copy }: { icon: ReactNode; label?: string; children: ReactNode; copy?: { value: string; what: string } }) {
  return (
    <div className="group/row flex items-start gap-2 text-sm">
      <span className="mt-0.5 shrink-0 text-muted [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      <div className="min-w-0 flex-1">
        <div className="break-words">{children}</div>
        {label && <div className="text-[11px] leading-tight text-muted">{label}</div>}
      </div>
      {copy && <CopyIcon {...copy} />}
    </div>
  );
}

function CardBody({ address, name, onNavigate }: { address: string; name?: string; onNavigate: () => void }) {
  const navigate = useNavigate();
  const { settings } = useSettings();
  const timeline = useFeature('timeline') && canOpenTimeline();
  const { data: contact, isLoading, isError } = useQuery({
    queryKey: ['contacts', 'lookup', address.toLowerCase(), name ?? ''],
    queryFn: () => findContact(address, name),
    staleTime: 5 * 60_000,
    retry: false,
  });
  const displayName = contact?.displayName || name || address;
  const photo = safeImageSrc(contact?.photoUrl, !settings.blockRemoteContent);
  const role = [contact?.jobTitle, contact?.department].filter(Boolean).join(' · ');
  // Gesuchte Adresse zuerst, weitere Adressen des Kontakts darunter
  const emails = contact
    ? [...contact.emails].sort((a, b) => Number(b.address.toLowerCase() === address.toLowerCase()) - Number(a.address.toLowerCase() === address.toLowerCase()))
    : [{ address, type: undefined }];
  const website = safeHttpUrl(contact?.website);

  const go = (to: string) => {
    onNavigate();
    navigate(to);
  };

  return (
    <>
      <div className="flex items-start gap-3 border-b border-border px-4 py-3">
        <Avatar name={displayName} email={address} src={photo} size={44} />
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold leading-snug" title={displayName}>
            {displayName}
          </div>
          {role && <div className="truncate text-xs text-muted">{role}</div>}
          {contact?.company && (
            <div className="mt-0.5 flex items-center gap-1 truncate text-xs text-muted">
              <Building2 className="h-3 w-3 shrink-0" />
              <span className="truncate">{contact.company}</span>
            </div>
          )}
          {!!contact?.tags?.length && (
            <div className="mt-1 flex flex-wrap gap-1">
              {contact.tags.slice(0, 4).map((t) => (
                <Badge key={t}>{t}</Badge>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="space-y-2 px-4 py-3">
        {emails.map((e) => (
          <Line key={e.address} icon={<Mail />} label={contact ? typeLabel(EMAIL_TYPES, e.type) || undefined : undefined} copy={{ value: e.address, what: 'Adresse kopiert' }}>
            <a href={`mailto:${e.address}`} onClick={onNavigate} className="text-primary hover:underline">
              {e.address}
            </a>
          </Line>
        ))}
        {contact?.phones.map((p, i) => (
          <Line key={`p${i}`} icon={<Phone />} label={typeLabel(PHONE_TYPES, p.type) || undefined} copy={{ value: p.number, what: 'Nummer kopiert' }}>
            <PhoneLink number={p.number} className="text-primary hover:underline" />
          </Line>
        ))}
        {contact?.addresses?.map((a, i) => {
          const text = formatAddress(a);
          if (!text) return null;
          return (
            <Line key={`a${i}`} icon={<MapPin />} copy={{ value: text, what: 'Anschrift kopiert' }}>
              <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer" className="hover:underline">
                {text}
              </a>
            </Line>
          );
        })}
        {website && (
          <Line icon={<Globe />}>
            <a href={website} target="_blank" rel="noopener noreferrer" className="break-all text-primary hover:underline">
              {website.replace(/^https?:\/\//, '').replace(/\/$/, '')}
            </a>
          </Line>
        )}
        {isLoading && (
          <div className="flex items-center gap-2 text-xs text-muted">
            <Spinner className="h-3.5 w-3.5" /> Kontakt wird gesucht …
          </div>
        )}
        {!isLoading && !contact && <div className="text-xs text-muted">{isError ? 'Kontaktsuche fehlgeschlagen.' : 'Nicht im Adressbuch.'}</div>}
      </div>

      <div className="flex flex-wrap gap-1 border-t border-border px-2 py-1.5">
        {contact ? (
          <FooterButton icon={<UserRound />} onClick={() => go(`/contacts?${new URLSearchParams({ q: contact.displayName, id: contactKey(contact) })}`)}>
            Kontakt öffnen
          </FooterButton>
        ) : (
          !isLoading && (
            <FooterButton icon={<UserPlus />} onClick={() => go(`/contacts?${new URLSearchParams({ new: '1', email: address, ...(name ? { name } : {}) })}`)}>
              Als Kontakt anlegen
            </FooterButton>
          )
        )}
        {timeline && (
          <FooterButton
            icon={<History />}
            onClick={() => {
              onNavigate();
              openTimeline({ emails: contact ? contact.emails.map((e) => e.address) : [address], phones: contact?.phones.map((p) => p.number), name: displayName, company: contact?.company });
            }}
          >
            Verlauf
          </FooterButton>
        )}
        {contact?.links?.slice(0, 2).map((l) =>
          l.url.startsWith('/') ? (
            <FooterButton key={l.url} icon={<ExternalLink />} onClick={() => go(l.url)}>
              {l.label}
            </FooterButton>
          ) : (
            safeHttpUrl(l.url) && (
              <a
                key={l.url}
                href={safeHttpUrl(l.url)!}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-fg hover:bg-hover [&_svg]:h-3.5 [&_svg]:w-3.5"
              >
                <ExternalLink /> {l.label}
              </a>
            )
          ),
        )}
      </div>
    </>
  );
}

function FooterButton({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-fg hover:bg-hover [&_svg]:h-3.5 [&_svg]:w-3.5 [&_svg]:text-muted"
    >
      {icon}
      {children}
    </button>
  );
}

/**
 * Umschließt einen Namen/Chip: beim Überfahren (oder Fokus per Tastatur) erscheint nach kurzer
 * Verzögerung die Kontaktkarte. Sie bleibt offen, solange die Maus auf Auslöser oder Karte steht.
 */
export function ContactHoverCard({
  address,
  name,
  children,
  className,
  disabled,
}: {
  address: string;
  name?: string;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<CSSProperties>({ visibility: 'hidden' });
  const triggerRef = useRef<HTMLSpanElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const enabled = !disabled && isValidEmail(address);
  const { root, win } = usePortalRoot();

  const schedule = (fn: () => void, ms: number) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(fn, ms);
  };
  const show = () => enabled && schedule(() => setOpen(true), OPEN_DELAY);
  const hide = () => schedule(() => setOpen(false), CLOSE_DELAY);
  const keep = () => clearTimeout(timer.current);
  const close = () => {
    clearTimeout(timer.current);
    setOpen(false);
  };
  useEffect(() => () => clearTimeout(timer.current), []);

  // Unter dem Auslöser, sonst darüber; links bündig, im Fenster gehalten. Größe der Karte erst nach
  // dem ersten Rendern bekannt – daher bis dahin unsichtbar und bei Größenänderung nachführen.
  useLayoutEffect(() => {
    if (!open) {
      setPos({ visibility: 'hidden' });
      return;
    }
    const place = () => {
      const r = triggerRef.current?.getBoundingClientRect();
      const card = cardRef.current;
      if (!r || !card) return;
      const vw = win.innerWidth;
      const vh = win.innerHeight;
      const width = Math.min(CARD_WIDTH, vw - 16);
      const h = card.offsetHeight;
      const left = Math.min(Math.max(8, r.left), vw - width - 8);
      const below = vh - r.bottom;
      const up = below < h + 12 && r.top > below;
      setPos(
        up
          ? { left, width, top: Math.max(8, r.top - h - 6), maxHeight: r.top - 14 }
          : { left, width, top: r.bottom + 6, maxHeight: below - 14 },
      );
    };
    place();
    const ro = new ResizeObserver(place);
    if (cardRef.current) ro.observe(cardRef.current);
    // Scrollen außerhalb der Karte schließt sie (der Auslöser wandert sonst unter ihr weg)
    const onScroll = (e: Event) => {
      if (!cardRef.current?.contains(e.target as Node)) close();
    };
    // Escape schließt nur die Karte, nicht den Dialog darunter (Capture vor dessen Listener)
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close();
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!cardRef.current?.contains(t) && !triggerRef.current?.contains(t)) close();
    };
    win.addEventListener('resize', place);
    win.addEventListener('scroll', onScroll, true);
    win.addEventListener('keydown', onKey, true);
    win.addEventListener('pointerdown', onDown, true);
    return () => {
      ro.disconnect();
      win.removeEventListener('resize', place);
      win.removeEventListener('scroll', onScroll, true);
      win.removeEventListener('keydown', onKey, true);
      win.removeEventListener('pointerdown', onDown, true);
    };
  }, [open, win]);

  return (
    <>
      <span
        ref={triggerRef}
        className={cn(enabled && 'cursor-default', className)}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={(e) => {
          if (!cardRef.current?.contains(e.relatedTarget as Node)) hide();
        }}
      >
        {children}
      </span>
      {open &&
        createPortal(
          <div
            ref={cardRef}
            role="dialog"
            aria-label={`Kontakt ${name || address}`}
            onMouseEnter={keep}
            onMouseLeave={hide}
            onBlur={(e) => {
              const next = e.relatedTarget as Node | null;
              if (!cardRef.current?.contains(next) && !triggerRef.current?.contains(next)) hide();
            }}
            onFocus={keep}
            className="fixed z-[80] flex animate-fade-in flex-col overflow-auto rounded-xl border border-border bg-surface text-fg shadow-pop"
            style={pos}
          >
            <CardBody address={address} name={name} onNavigate={close} />
          </div>,
          root,
        )}
    </>
  );
}
