/**
 * Filter der Mail-Suche zum Zusammenklicken. Einzige Quelle ist der Suchtext: Die Felder lesen und
 * schreiben Suchbefehle (from:, type: …), dadurch bleiben Eingabefeld, Marken und Link stets gleich.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import {
  attachmentTypeByName,
  replaceSearchTokens,
  searchCommand,
  searchFolderRole,
  tokenizeSearch,
  type AttachmentType,
  type SearchFolderRole,
  type SearchKey,
  type SearchToken,
} from '@tellr/shared';
import { Field, Input, Select } from '@/components/ui';
import { cn } from '@/lib/utils';

const FOLDERS: Record<SearchFolderRole, string> = {
  inbox: 'Posteingang',
  sent: 'Gesendet',
  drafts: 'Entwürfe',
  archive: 'Archiv',
  trash: 'Papierkorb',
  junk: 'Spam',
};

const TYPES: Record<AttachmentType, string> = {
  pdf: 'PDF',
  word: 'Word / Text',
  excel: 'Excel / Tabelle',
  powerpoint: 'Präsentation',
  image: 'Bild',
  archive: 'ZIP / Archiv',
  calendar: 'Termin (ICS)',
  media: 'Audio / Video',
};

const PERIODS: [command: string, label: string][] = [
  ['on:heute', 'Heute'],
  ['on:gestern', 'Gestern'],
  ['newer:7d', 'Letzte 7 Tage'],
  ['newer:30d', 'Letzte 30 Tage'],
  ['newer:3m', 'Letzte 3 Monate'],
  ['newer:1y', 'Letzte 12 Monate'],
  ['older:1y', 'Älter als 1 Jahr'],
];
const PERIOD_KEYS: SearchKey[] = ['on', 'newer', 'older', 'after', 'before'];

const SIZES: [command: string, label: string][] = [
  ['larger:1mb', 'Größer als 1 MB'],
  ['larger:5mb', 'Größer als 5 MB'],
  ['larger:10mb', 'Größer als 10 MB'],
  ['larger:25mb', 'Größer als 25 MB'],
  ['smaller:100kb', 'Kleiner als 100 KB'],
];

const UNREAD = /^(unread|ungelesen|neu)$/i;
const READ = /^(read|gelesen)$/i;
const FLAGGED = /^(flagged|starred|markiert|wichtig)$/i;
const HIGH = /^(high|hoch)$/i;
const ATTACHMENT = /^(attachments?|anhang|anhänge|anhaenge)$/i;

const command = (t: SearchToken) => `${t.key}:${t.value.trim().toLowerCase()}`;
const isExcludedWord = (t: SearchToken) => !t.key && t.negated;
/** Suchbefehle und ausgeschlossene Wörter – alles, was kein normaler Suchbegriff ist */
const isFilter = (t: SearchToken) => (!!t.key && !!t.value.trim()) || isExcludedWord(t);

export const countSearchFilters = (query: string) => tokenizeSearch(query).filter(isFilter).length;

/** Datum eines after:/before: als Wert für <input type="date"> */
function toIsoDate(v = ''): string {
  const m = v.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '';
}

function label(t: SearchToken): string {
  const v = t.value.trim();
  const iso = toIsoDate(v);
  const date = iso ? iso.split('-').reverse().join('.') : v;
  const preset = [...PERIODS, ...SIZES].find(([c]) => c === command(t))?.[1];
  const text = ((): string => {
    if (preset) return preset;
    switch (t.key) {
      case undefined:
        return `„${v}“`;
      case 'from':
        return `Von: ${v}`;
      case 'to':
        return `An: ${v}`;
      case 'subject':
        return `Betreff: ${v}`;
      case 'filename':
        return `Anhangname: ${v}`;
      case 'type':
        return `Anhang: ${v
          .split(',')
          .map((x) => TYPES[attachmentTypeByName(x) as AttachmentType] ?? x)
          .join(', ')}`;
      case 'has':
        return ATTACHMENT.test(v) ? 'Mit Anhang' : t.raw;
      case 'is':
        return UNREAD.test(v) ? 'Ungelesen' : READ.test(v) ? 'Gelesen' : FLAGGED.test(v) ? 'Markiert' : t.raw;
      case 'importance':
        return HIGH.test(v) ? 'Wichtigkeit hoch' : `Wichtigkeit: ${v}`;
      case 'in':
        return `Ordner: ${FOLDERS[searchFolderRole(v) as SearchFolderRole] ?? v}`;
      case 'after':
        return `Ab ${date}`;
      case 'before':
        return `Bis ${date}`;
      default:
        return t.raw;
    }
  })();
  if (!t.negated) return text;
  return t.key === 'has' ? 'Ohne Anhang' : `Ohne ${text}`;
}

/** Aktive Filter als einzeln entfernbare Marken */
export function SearchFilterChips({ query, onChange }: { query: string; onChange: (q: string) => void }) {
  const tokens = tokenizeSearch(query);
  if (!tokens.some(isFilter)) return null;
  const without = (drop: (t: SearchToken, i: number) => boolean) =>
    tokens
      .filter((t, i) => !drop(t, i))
      .map((t) => t.raw)
      .join(' ');
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {tokens.map((t, i) =>
        isFilter(t) ? (
          <button
            key={i}
            type="button"
            className="inline-flex max-w-full items-center gap-1 rounded-full bg-primary-soft py-0.5 pl-2 pr-1.5 text-xs font-medium text-primary hover:opacity-80 pointer-coarse:py-1.5 pointer-coarse:pl-3 pointer-coarse:pr-2"
            aria-label={`Filter entfernen: ${label(t)}`}
            title="Filter entfernen"
            onClick={() => onChange(without((_, x) => x === i))}
          >
            <span className="truncate">{label(t)}</span>
            <X className="h-3 w-3 shrink-0" />
          </button>
        ) : null,
      )}
      <button type="button" className="px-1 text-xs text-muted hover:text-fg pointer-coarse:py-1.5" onClick={() => onChange(without(isFilter))}>
        Zurücksetzen
      </button>
    </div>
  );
}

const normalize = (v: string) => v.replace(/"/g, '').replace(/\s+/g, ' ').trim();

/** Textfeld mit eigenem Stand beim Tippen (Leerzeichen am Ende gingen sonst über den Suchtext verloren) */
function TextFilter({ label, value, placeholder, onChange }: { label: string; value: string; placeholder?: string; onChange: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft((d) => (normalize(d) === normalize(value) ? d : value)), [value]);
  return (
    <Field label={label}>
      <Input
        value={draft}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          onChange(normalize(e.target.value));
        }}
      />
    </Field>
  );
}

function Toggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'rounded-full border px-2.5 py-1 text-xs font-medium transition-colors pointer-coarse:px-3.5 pointer-coarse:py-2',
        active ? 'border-primary bg-primary-soft text-primary' : 'border-border text-muted hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

export function SearchFilterPanel({
  query,
  onChange,
  showFolder,
  noSizeHint,
}: {
  query: string;
  onChange: (q: string) => void;
  /** Ordnerauswahl anbieten (nicht bei der Suche in einem Ordner) */
  showFolder: boolean;
  /** Es gibt Konten, die keine Nachrichtengröße liefern (Microsoft 365) */
  noSizeHint: boolean;
}) {
  const tokens = tokenizeSearch(query);
  const find = (...keys: SearchKey[]) => tokens.find((t) => !!t.key && !t.negated && keys.includes(t.key) && !!t.value.trim());
  const value = (key: SearchKey) => find(key)?.value ?? '';
  const set = (match: (t: SearchToken) => boolean, next: string[]) => onChange(replaceSearchTokens(query, match, next));
  const setKey = (key: SearchKey, v: string) => set((t) => t.key === key && !t.negated, v ? [searchCommand(key, v)] : []);
  const has = (key: SearchKey, re: RegExp) => tokens.some((t) => t.key === key && !t.negated && re.test(t.value.trim()));
  const toggle = (key: SearchKey, re: RegExp, v: string, replaces?: RegExp) =>
    set((t) => t.key === key && !t.negated && (re.test(t.value.trim()) || !!replaces?.test(t.value.trim())), has(key, re) ? [] : [searchCommand(key, v)]);

  /* Zeitraum */
  const [customOpen, setCustomOpen] = useState(false);
  const periodToken = find('on', 'newer', 'older');
  const custom = !periodToken && (customOpen || !!find('after', 'before'));
  const isPeriod = (t: SearchToken) => !!t.key && PERIOD_KEYS.includes(t.key);

  /* Anhang */
  const type = find('type');
  const attachment = type
    ? (attachmentTypeByName(type.value) ?? type.value)
    : tokens.some((t) => t.key === 'has' && t.negated && ATTACHMENT.test(t.value.trim()))
      ? 'none'
      : has('has', ATTACHMENT)
        ? 'any'
        : '';
  const setAttachment = (v: string) =>
    set((t) => t.key === 'type' || (t.key === 'has' && ATTACHMENT.test(t.value.trim())), !v ? [] : [v === 'any' ? 'has:attachment' : v === 'none' ? '-has:attachment' : searchCommand('type', v)]);

  const folder = value('in').trim();
  const folderValue = searchFolderRole(folder) ?? folder;
  const size = find('larger', 'smaller');

  /** Von Hand eingetippte Werte, die nicht in der Auswahl stehen */
  const extra = (v: string, known: string[], text: string) => (v && !known.includes(v) ? <option value={v}>{text}</option> : null);

  return (
    <div className="mt-2 max-h-[55dvh] overflow-y-auto rounded-lg border border-border bg-surface-2 p-3" role="group" aria-label="Suchfilter">
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        <TextFilter label="Von" placeholder="Name, Domain" value={value('from')} onChange={(v) => setKey('from', v)} />
        <TextFilter label="An / Cc" placeholder="Name, Domain" value={value('to')} onChange={(v) => setKey('to', v)} />
        <TextFilter label="Betreff" value={value('subject')} onChange={(v) => setKey('subject', v)} />
        <TextFilter
          label="Ohne die Wörter"
          value={tokens
            .filter(isExcludedWord)
            .map((t) => t.value)
            .join(' ')}
          onChange={(v) => set(isExcludedWord, v ? v.split(' ').map((w) => `-${w.replace(/^-+/, '')}`).filter((w) => w.length > 1) : [])}
        />
        <Field label="Zeitraum">
          <Select
            value={custom ? 'custom' : periodToken ? command(periodToken) : ''}
            onChange={(e) => {
              const v = e.target.value;
              setCustomOpen(v === 'custom');
              set(isPeriod, v && v !== 'custom' ? [v] : []);
            }}
          >
            <option value="">Beliebig</option>
            {PERIODS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
            {periodToken && extra(command(periodToken), PERIODS.map(([v]) => v), periodToken.raw)}
            <option value="custom">Eigener Zeitraum …</option>
          </Select>
        </Field>
        {showFolder && (
          <Field label="Ordner">
            <Select value={folderValue} onChange={(e) => setKey('in', e.target.value)}>
              <option value="">Alle</option>
              {(Object.keys(FOLDERS) as SearchFolderRole[]).map((r) => (
                <option key={r} value={r}>
                  {FOLDERS[r]}
                </option>
              ))}
              {extra(folderValue, Object.keys(FOLDERS), folder)}
            </Select>
          </Field>
        )}
        {custom && (
          <div className="col-span-2 grid grid-cols-2 gap-x-3">
            <Field label="Ab">
              <Input type="date" value={toIsoDate(value('after'))} onChange={(e) => setKey('after', e.target.value)} />
            </Field>
            <Field label="Bis einschließlich">
              <Input type="date" value={toIsoDate(value('before'))} onChange={(e) => setKey('before', e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="Anhang">
          <Select value={attachment} onChange={(e) => setAttachment(e.target.value)}>
            <option value="">Egal</option>
            <option value="any">Mit Anhang</option>
            <option value="none">Ohne Anhang</option>
            {(Object.keys(TYPES) as AttachmentType[]).map((t) => (
              <option key={t} value={t}>
                {TYPES[t]}
              </option>
            ))}
            {extra(attachment, ['any', 'none', ...Object.keys(TYPES)], attachment)}
          </Select>
        </Field>
        <TextFilter label="Name des Anhangs" value={value('filename')} onChange={(v) => setKey('filename', v)} />
        <Field label="Größe" hint={noSizeHint ? 'Nicht bei Microsoft 365' : undefined}>
          <Select value={size ? command(size) : ''} onChange={(e) => set((t) => t.key === 'larger' || t.key === 'smaller', e.target.value ? [e.target.value] : [])}>
            <option value="">Beliebig</option>
            {SIZES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
            {size && extra(command(size), SIZES.map(([v]) => v), size.raw)}
          </Select>
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        <Toggle active={has('is', UNREAD)} onClick={() => toggle('is', UNREAD, 'unread', READ)}>
          Ungelesen
        </Toggle>
        <Toggle active={has('is', READ)} onClick={() => toggle('is', READ, 'read', UNREAD)}>
          Gelesen
        </Toggle>
        <Toggle active={has('is', FLAGGED)} onClick={() => toggle('is', FLAGGED, 'flagged')}>
          Markiert
        </Toggle>
        <Toggle active={has('importance', HIGH)} onClick={() => toggle('importance', HIGH, 'high')}>
          Wichtigkeit hoch
        </Toggle>
      </div>
    </div>
  );
}
