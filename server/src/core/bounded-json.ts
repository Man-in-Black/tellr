/**
 * JSON fremder Dienste mit Obergrenze für die Zahl der Werte. Die Antwortgröße allein schützt nicht: Aus „{},{},…“
 * werden je Byte 20 und mehr Byte Speicher – wenige MB füllen so den Speicher des einzigen Prozesses.
 */
import { AppError } from './errors.js';

/** Reicht für mehrere zehntausend Einträge mit üblicher Feldzahl */
export const MAX_JSON_VALUES = 500_000;

/** Werte (Objekte, Listen, Trennzeichen) zählen, ohne sie anzulegen; Zeichen in Texten zählen nicht. Bricht bei max ab */
export function countJsonValues(text: string, max = Infinity): number {
  let n = 0;
  for (let i = 0; i < text.length && n <= max; i++) {
    const c = text.charCodeAt(i);
    if (c === 0x22) {
      // Text überspringen: bis zum nächsten nicht maskierten Anführungszeichen
      for (;;) {
        const end = text.indexOf('"', i + 1);
        if (end < 0) return n;
        let slashes = 0;
        while (end - 1 - slashes > i && text.charCodeAt(end - 1 - slashes) === 0x5c) slashes++;
        i = end;
        if (slashes % 2 === 0) break;
      }
    } else if (c === 0x7b || c === 0x5b || c === 0x2c) n++;
  }
  return n;
}

/** Antwort lesen und parsen; zu viele Werte → Fehler, bevor daraus Objekte entstehen */
export async function boundedJson<T>(res: Response, service: string, max = MAX_JSON_VALUES): Promise<T> {
  const text = await res.text();
  if (countJsonValues(text, max) > max) throw new AppError(502, 'response_too_large', `${service}: Antwort enthält zu viele Einträge`);
  return JSON.parse(text) as T;
}
