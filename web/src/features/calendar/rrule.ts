/**
 * Wiederholungs-Vorlagen ↔ RRULE (RFC 5545, ohne "RRULE:"-Präfix).
 * Unbekannte Regeln bleiben als "custom" unverändert erhalten.
 */
export type RecurrencePreset = 'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'custom';
export type RecurrenceEnd = 'never' | 'count' | 'until';

export interface RecurrenceState {
  preset: RecurrencePreset;
  end: RecurrenceEnd;
  count: number;
  /** YYYY-MM-DD */
  until: string;
  /** Wochentage bei "weekly" (RRULE-Kürzel wie MO); der Wochentag des Starttermins gehört immer dazu */
  days: string[];
  /** Originalregel (für "custom") */
  raw?: string;
}

export const PRESET_LABELS: Record<RecurrencePreset, string> = {
  none: 'Keine Wiederholung',
  daily: 'Täglich',
  weekdays: 'Jeden Werktag (Mo–Fr)',
  weekly: 'Wöchentlich',
  monthly: 'Monatlich',
  yearly: 'Jährlich',
  custom: 'Benutzerdefiniert',
};

const DAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

/** Wochentage in Anzeigereihenfolge (Mo–So) */
export const WEEK_DAYS: { code: string; label: string; name: string }[] = [
  { code: 'MO', label: 'Mo', name: 'Montag' },
  { code: 'TU', label: 'Di', name: 'Dienstag' },
  { code: 'WE', label: 'Mi', name: 'Mittwoch' },
  { code: 'TH', label: 'Do', name: 'Donnerstag' },
  { code: 'FR', label: 'Fr', name: 'Freitag' },
  { code: 'SA', label: 'Sa', name: 'Samstag' },
  { code: 'SU', label: 'So', name: 'Sonntag' },
];

export const EMPTY_RECURRENCE: RecurrenceState = { preset: 'none', end: 'never', count: 10, until: '', days: [] };

/** RRULE-Kürzel des Wochentags eines Datums */
export const dayCode = (d: Date): string => DAY_CODES[d.getDay()]!;

/** Wochentage sortiert (Mo–So), ohne Doppelte und unbekannte Kürzel */
export function sortDays(days: Iterable<string>): string[] {
  const set = new Set(days);
  return WEEK_DAYS.map((d) => d.code).filter((c) => set.has(c));
}

/** Tatsächliche Wochentage einer wöchentlichen Serie: gewählte Tage plus Wochentag des Starts */
export function weeklyDays(state: Pick<RecurrenceState, 'days'>, start: Date): string[] {
  return sortDays([...state.days, dayCode(start)]);
}

/** Wochentage um n Tage verschieben (z. B. wenn die ganze Serie verschoben wird) */
export function shiftDays(days: string[], delta: number): string[] {
  const shift = ((delta % 7) + 7) % 7;
  return sortDays(days.map((c) => DAY_CODES[(DAY_CODES.indexOf(c) + shift) % 7]!));
}

/**
 * Startdatum im Editor geändert: der bisherige Start-Wochentag wandert mit
 * (so wie früher bei „Wöchentlich“ mit nur einem Tag), weitere Tage bleiben.
 */
export function followStart(state: RecurrenceState, oldStart: Date, newStart: Date): RecurrenceState {
  if (state.preset !== 'weekly' || Number.isNaN(oldStart.getTime()) || Number.isNaN(newStart.getTime())) return state;
  const from = dayCode(oldStart);
  const to = dayCode(newStart);
  if (from === to) return state;
  return { ...state, days: sortDays(state.days.map((c) => (c === from ? to : c))) };
}

function parts(rule: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const p of rule.replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = p.split('=');
    if (k && v !== undefined) m.set(k.toUpperCase(), v.toUpperCase());
  }
  return m;
}

function untilToDate(v: string): string {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
}

export function parseRRule(rule: string | null | undefined): RecurrenceState {
  if (!rule) return { ...EMPTY_RECURRENCE };
  const p = parts(rule);
  const freq = p.get('FREQ');
  const byday = p.get('BYDAY');
  const interval = p.get('INTERVAL');
  const known = new Set(['FREQ', 'BYDAY', 'COUNT', 'UNTIL', 'INTERVAL', 'BYMONTHDAY', 'WKST', 'BYMONTH']);
  const hasUnknown = [...p.keys()].some((k) => !known.has(k)) || (interval !== undefined && interval !== '1');

  const dayList = byday ? byday.split(',').map((d) => d.trim()) : [];
  const plainDays = dayList.every((d) => DAY_CODES.includes(d)) && new Set(dayList).size === dayList.length;

  let preset: RecurrencePreset = 'custom';
  if (!hasUnknown) {
    if (freq === 'DAILY' && !byday) preset = 'daily';
    else if (freq === 'WEEKLY' && dayList.length === 5 && ['MO', 'TU', 'WE', 'TH', 'FR'].every((d) => dayList.includes(d)))
      preset = 'weekdays';
    else if (freq === 'WEEKLY' && plainDays) preset = 'weekly';
    else if (freq === 'MONTHLY' && !byday) preset = 'monthly';
    else if (freq === 'YEARLY' && !byday) preset = 'yearly';
  }
  const count = p.get('COUNT');
  const until = p.get('UNTIL');
  return {
    preset,
    end: count ? 'count' : until ? 'until' : 'never',
    count: count ? Number(count) : 10,
    until: until ? untilToDate(until) : '',
    days: preset === 'weekly' ? sortDays(dayList) : [],
    raw: preset === 'custom' ? rule.replace(/^RRULE:/i, '') : undefined,
  };
}

/** Baut die RRULE für eine Vorlage, bezogen auf den Starttermin. */
export function buildRRule(state: RecurrenceState, start: Date): string | null {
  if (state.preset === 'none') return null;
  if (state.preset === 'custom') return state.raw ?? null;
  const rule: string[] = [];
  switch (state.preset) {
    case 'daily':
      rule.push('FREQ=DAILY');
      break;
    case 'weekdays':
      rule.push('FREQ=WEEKLY', 'BYDAY=MO,TU,WE,TH,FR');
      break;
    case 'weekly':
      rule.push('FREQ=WEEKLY', `BYDAY=${weeklyDays(state, start).join(',')}`);
      break;
    case 'monthly':
      rule.push('FREQ=MONTHLY', `BYMONTHDAY=${start.getDate()}`);
      break;
    case 'yearly':
      rule.push('FREQ=YEARLY');
      break;
  }
  if (state.end === 'count' && state.count > 0) rule.push(`COUNT=${Math.floor(state.count)}`);
  if (state.end === 'until' && state.until) rule.push(`UNTIL=${state.until.replace(/-/g, '')}T235959Z`);
  return rule.join(';');
}

/** Kurze, lesbare Beschreibung einer Regel */
export function describeRRule(rule: string | null | undefined): string {
  if (!rule) return '';
  const s = parseRRule(rule);
  if (s.preset === 'custom') return `Wiederholung: ${s.raw}`;
  let text = PRESET_LABELS[s.preset];
  if (s.preset === 'weekly' && s.days.length > 1) text += ` (${s.days.map((c) => WEEK_DAYS.find((d) => d.code === c)?.label ?? c).join(', ')})`;
  if (s.end === 'count') text += `, ${s.count}×`;
  if (s.end === 'until' && s.until) text += `, bis ${s.until.split('-').reverse().join('.')}`;
  return text;
}

/** Endbedingung einer Regel (COUNT bzw. UNTIL im Rohformat) */
export function ruleEnd(rule: string): { count?: number; until?: string } {
  const p = parts(rule);
  const count = p.get('COUNT');
  return { count: count ? Number(count) : undefined, until: p.get('UNTIL') };
}

/** Ersetzt die Endbedingung einer Regel; übrige Bestandteile bleiben unverändert */
export function withRuleEnd(rule: string, end: { count?: number; until?: string }): string {
  const rest = rule
    .replace(/^RRULE:/i, '')
    .split(';')
    .filter((p) => p && !/^(COUNT|UNTIL)=/i.test(p));
  if (end.count) rest.push(`COUNT=${Math.max(1, Math.floor(end.count))}`);
  else if (end.until) rest.push(`UNTIL=${end.until}`);
  return rest.join(';');
}
