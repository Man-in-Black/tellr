/**
 * Hilfen für fremden Text (Mails, Kontakte, Antworten verbundener Dienste). Alles läuft in LINEARER Zeit: Tellr ist
 * ein einziger Prozess – ein Regex, dessen Aufwand mit der Eingabe quadratisch wächst, hält alle Benutzer an.
 */

/**
 * Fremden Text kürzen, wenn er im Speicher bleibt (Zwischenspeicher). slice() allein hält den ganzen ursprünglichen
 * Text fest (V8 verweist nur auf den Ausschnitt) – deshalb beim Kürzen kopieren. Kein Text → leer.
 */
export function cutText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.length <= max ? v : Buffer.from(v.slice(0, max), 'utf16le').toString('utf16le');
}

/** Höchstlänge einer E-Mail-Adresse (64 + 1 + 255) */
export const MAX_EMAIL_LENGTH = 320;

/**
 * Plausible E-Mail-Adresse mit Punkt in der Domain. Gleiche Bedeutung wie /^[^\s@]+@[^\s@]+\.[^\s@]+$/ (dort suchen
 * beide Domain-Teile auch nach Punkten – quadratisch), aber mit Längengrenze vorab.
 */
export function isEmailAddress(v: string): boolean {
  if (v.length > MAX_EMAIL_LENGTH || !/^[^\s@]+@[^\s@]+$/.test(v)) return false;
  return v.slice(v.indexOf('@') + 2, -1).includes('.');
}

/** Funktion, die Antwort-/Weiterleitungs-Präfixe („Re:“, „AW [2]:“ …) samt führendem Leerraum vom Betreff entfernt */
export function replyPrefixStripper(prefixes: string[]): (subject: string) => string {
  // Ein Präfix je Durchlauf (sticky) statt einer Wiederholung mit aneinandergrenzenden \s*
  const one = new RegExp(`\\s*(?:${prefixes.join('|')})\\s*(?:\\[\\d+\\]\\s*)?:\\s*`, 'iy');
  return (subject) => {
    let pos = 0;
    for (;;) {
      one.lastIndex = pos;
      if (!one.test(subject)) return subject.slice(pos);
      pos = one.lastIndex;
    }
  };
}

/**
 * replace für Tag-Muster mit [^>]*>: Hinter dem letzten „>“ kann keines mehr passen, dort sucht der Regex aber bei jedem
 * „<“ bis zum Ende. Dieser Rest bleibt deshalb unverändert.
 */
export function replaceTags(html: string, re: RegExp, by: string): string {
  const end = html.lastIndexOf('>') + 1;
  return html.slice(0, end).replace(re, by) + html.slice(end);
}

/** Schrägstriche an Anfang und Ende entfernen */
export function trimSlashes(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s[a] === '/') a++;
  while (b > a && s[b - 1] === '/') b--;
  return s.slice(a, b);
}

/** Erster Abschnitt von begin bis einschließlich end; undefined, wenn einer von beiden fehlt */
export function firstBlock(text: string, begin: string, end: string): string | undefined {
  const a = text.indexOf(begin);
  const b = a < 0 ? -1 : text.indexOf(end, a + begin.length);
  return b < 0 ? undefined : text.slice(a, b + end.length);
}

/** Hostname eines Links fürs Protokoll – der vollständige Link kann Zugangsdaten enthalten */
export function linkHost(url: string): string | undefined {
  try {
    return new URL(url).host || undefined;
  } catch {
    return undefined;
  }
}
