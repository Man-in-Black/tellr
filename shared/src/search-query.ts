/**
 * Suchbefehle der Mail-Suche (from:, has:attachment, after: …): Zerlegung der Eingabe.
 * Gemeinsam für Server (Übersetzung in Index-Filter) und Client (Filterleiste) – der Suchtext
 * bleibt die einzige Quelle, die Oberfläche schreibt nur Suchbefehle hinein.
 */

export type SearchKey =
  | 'from'
  | 'to'
  | 'subject'
  | 'filename'
  | 'type'
  | 'has'
  | 'is'
  | 'in'
  | 'after'
  | 'before'
  | 'on'
  | 'newer'
  | 'older'
  | 'larger'
  | 'smaller'
  | 'importance';

export interface SearchToken {
  /** Vorangestelltes „-“: Treffer ausschließen */
  negated: boolean;
  /** Suchbefehl; fehlt bei Freitext und unbekannten Befehlen (z. B. „10:30“) */
  key?: SearchKey;
  /** Wert ohne Anführungszeichen */
  value: string;
  /** Schreibweise in der Eingabe */
  raw: string;
}

const KEYS: Record<SearchKey, string[]> = {
  from: ['from', 'von'],
  to: ['to', 'an', 'cc'],
  subject: ['subject', 'betreff'],
  filename: ['filename', 'dateiname', 'datei'],
  type: ['type', 'typ', 'dateityp'],
  has: ['has', 'hat'],
  is: ['is', 'ist'],
  in: ['in', 'ordner'],
  after: ['after', 'nach', 'seit'],
  before: ['before', 'vor', 'bis'],
  on: ['on', 'am'],
  newer: ['newer', 'neuer'],
  older: ['older', 'älter', 'aelter'],
  larger: ['larger', 'größer', 'groesser'],
  smaller: ['smaller', 'kleiner'],
  importance: ['importance', 'wichtigkeit'],
};
const KEY_BY_ALIAS = new Map(Object.entries(KEYS).flatMap(([key, names]) => names.map((n) => [n, key as SearchKey] as const)));

export function tokenizeSearch(input: string): SearchToken[] {
  const out: SearchToken[] = [];
  // key:"wert mit leerzeichen" | key:wert | "phrase" | wort – jeweils mit „-“ davor zum Ausschließen
  const re = /(-)?([\p{L}\p{N}_]+):(?:"([^"]*)"|(\S+))|(-)?"([^"]*)"|(\S+)/gu;
  for (const m of input.matchAll(re)) {
    const raw = m[0];
    if (m[2] !== undefined) {
      const key = KEY_BY_ALIAS.get(m[2].toLowerCase());
      const quoted = m[3] !== undefined;
      // Noch nicht geschlossenes Anführungszeichen beim Tippen
      if (key) out.push({ negated: !!m[1], key, value: quoted ? m[3]! : m[4]!.replace(/"/g, ''), raw });
      else out.push({ negated: false, value: raw, raw });
    } else if (m[6] !== undefined) {
      out.push({ negated: !!m[5], value: m[6], raw });
    } else {
      const word = m[7]!;
      const negated = word.length > 1 && word.startsWith('-');
      out.push({ negated, value: negated ? word.slice(1) : word, raw });
    }
  }
  return out;
}

/** Suchbefehl als Text; Werte mit Leerzeichen in Anführungszeichen */
export function searchCommand(key: SearchKey, value: string, negated = false): string {
  const v = value.replace(/"/g, '');
  return `${negated ? '-' : ''}${key}:${/\s/.test(v) ? `"${v}"` : v}`;
}

/** Ersetzt alle passenden Teile der Eingabe durch `next` (an der Stelle des ersten; leer = entfernen) */
export function replaceSearchTokens(input: string, match: (t: SearchToken) => boolean, next: string[]): string {
  const out: string[] = [];
  let placed = false;
  for (const t of tokenizeSearch(input)) {
    if (!match(t)) out.push(t.raw);
    else if (!placed) {
      out.push(...next);
      placed = true;
    }
  }
  if (!placed) out.push(...next);
  return out.join(' ');
}

/* ───────────── Werte ───────────── */

const ROLES = {
  inbox: ['inbox', 'posteingang'],
  sent: ['sent', 'gesendet'],
  drafts: ['drafts', 'draft', 'entwürfe', 'entwuerfe'],
  archive: ['archive', 'archiv'],
  trash: ['trash', 'papierkorb'],
  junk: ['junk', 'spam'],
} as const;
export type SearchFolderRole = keyof typeof ROLES;

export function searchFolderRole(value: string): SearchFolderRole | undefined {
  const v = value.trim().toLowerCase();
  return (Object.keys(ROLES) as SearchFolderRole[]).find((r) => (ROLES[r] as readonly string[]).includes(v));
}

/** Anhangarten nach Dateiendung */
const ATTACHMENT_TYPES = {
  pdf: { names: ['pdf'], ext: ['pdf'] },
  word: { names: ['word', 'doc', 'docx', 'dokument'], ext: ['doc', 'docx', 'docm', 'dot', 'dotx', 'dotm', 'odt', 'ott', 'rtf'] },
  excel: { names: ['excel', 'xls', 'xlsx', 'tabelle'], ext: ['xls', 'xlsx', 'xlsm', 'xlsb', 'xltx', 'ods', 'csv', 'tsv'] },
  powerpoint: { names: ['powerpoint', 'ppt', 'pptx', 'präsentation'], ext: ['ppt', 'pptx', 'pptm', 'ppsx', 'potx', 'odp'] },
  image: { names: ['image', 'bild', 'bilder', 'foto'], ext: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tif', 'tiff', 'svg'] },
  archive: { names: ['archive', 'archiv', 'zip'], ext: ['zip', '7z', 'rar', 'tar', 'gz', 'tgz', 'bz2', 'xz'] },
  calendar: { names: ['calendar', 'kalender', 'termin', 'ics'], ext: ['ics', 'vcs'] },
  media: { names: ['media', 'medien', 'audio', 'video'], ext: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'mp4', 'mov', 'avi', 'mkv', 'webm', 'wmv'] },
} as const;
export type AttachmentType = keyof typeof ATTACHMENT_TYPES;
const TYPE_KEYS = Object.keys(ATTACHMENT_TYPES) as AttachmentType[];

export function attachmentTypeByName(value: string): AttachmentType | undefined {
  const v = value.trim().toLowerCase();
  return TYPE_KEYS.find((t) => (ATTACHMENT_TYPES[t].names as readonly string[]).includes(v));
}

/** Vorkommende Anhangarten einer Nachricht (unbekannte Endungen bleiben außen vor) */
export function attachmentTypes(filenames: string[]): AttachmentType[] {
  const exts = new Set(filenames.map((f) => /\.([a-z0-9]+)$/i.exec(f.trim())?.[1]?.toLowerCase()));
  return TYPE_KEYS.filter((t) => ATTACHMENT_TYPES[t].ext.some((e) => exts.has(e)));
}
