/**
 * Angaben zu einer Mail, aus der eine Aufgabe oder ein Termin entsteht
 * (Verweis, Link zurück in Tellr, Textauszug).
 */
import type { MessageSummary, TaskMailRef } from '@tellr/shared';
import { messageUrl } from './links';
import { htmlToPlain } from './sanitize';

export interface MailSource {
  ref: TaskMailRef;
  /** Absoluter Link, der die Mail in Tellr öffnet */
  url: string;
  /** „Name <adresse>“ bzw. nur die Adresse */
  fromLabel: string;
  subject: string;
  /** Klartext der Mail (gekürzt) */
  excerpt: (max: number) => string;
}

/** Aus der geöffneten Mail (mit Text) oder aus einer Zeile der Mailliste (nur Vorschau) */
export function mailSource(accountId: string, folderId: string, message: MessageSummary & { html?: string; text?: string }): MailSource {
  const from = message.from;
  const fromLabel = from ? (from.name && from.name !== from.address ? `${from.name} <${from.address}>` : from.address) : '';
  const subject = message.subject?.trim() || '(Kein Betreff)';
  return {
    ref: { accountId, folderId, messageId: message.id, subject, from: fromLabel || undefined },
    url: `${window.location.origin}${messageUrl({ accountId, folderId, id: message.id })}`,
    fromLabel,
    subject,
    excerpt: (max) => {
      const body = (message.text || (message.html ? htmlToPlain(message.html) : '') || message.preview || '').replace(/\n{3,}/g, '\n\n').trim();
      return body.length > max ? `${body.slice(0, max).trimEnd()} …` : body;
    },
  };
}

/** Betreff ohne „AW:“, „Re:“, „WG:“, „Fwd:“ … */
export function cleanSubject(subject: string): string {
  return subject.replace(/^\s*((re|aw|wg|fw|fwd|antw|sv|vs)\s*(\[\d+\])?\s*:\s*)+/i, '').trim() || subject;
}
