/**
 * Ansichten nur zum Lesen: Mail-Anhänge (Word, Excel, PowerPoint, OpenDocument) in Collabora anzeigen, ohne sie
 * herunterzuladen oder vorher in einen Cloud-Speicher zu kopieren.
 *
 * Eine Ansicht merkt sich nur, welcher Anhang gemeint ist und wer ihn ansehen darf – den Inhalt holt Tellr bei jedem
 * Abruf von Collabora frisch aus dem Postfach dieser Person. Die Einträge leben nur im Speicher: Nach einem Neustart
 * muss die Vorschau neu geöffnet werden (Collabora meldet dann einen Ladefehler).
 */
import crypto from 'node:crypto';
import { TOKEN_TTL_MS } from './wopi.js';

export interface MailAttachmentRef {
  accountId: string;
  folderId: string;
  messageId: string;
  attachmentId: string;
}

export interface OfficeView {
  id: string;
  userId: string;
  name: string;
  size: number;
  source: { kind: 'mail' } & MailAttachmentRef;
  /** Ablauf in ms seit 1970 (wie das Zugriffstoken) */
  expires: number;
}

/** Obergrenze gleichzeitig gemerkter Ansichten – darüber fallen die ältesten weg */
const MAX_VIEWS = 5000;

const views = new Map<string, OfficeView>();
/** Person + Anhang → Ansicht (erneutes Öffnen legt keinen neuen Eintrag an) */
const byKey = new Map<string, string>();

const keyOf = (userId: string, source: OfficeView['source']) =>
  JSON.stringify([userId, source.kind, source.accountId, source.folderId, source.messageId, source.attachmentId]);

function drop(id: string) {
  const v = views.get(id);
  if (!v) return;
  views.delete(id);
  byKey.delete(keyOf(v.userId, v.source));
}

function prune() {
  const now = Date.now();
  for (const [id, v] of views) if (v.expires < now) drop(id);
  // Map hält die Einfügereihenfolge – vorne stehen die ältesten
  while (views.size >= MAX_VIEWS) drop(views.keys().next().value!);
}

/** Token-Kennung einer Ansicht – getrennt von den Dokument-Kennungen des Editors (office_files.id) */
export const viewTokenId = (viewId: string) => `view:${viewId}`;

export const officeViews = {
  open(userId: string, source: OfficeView['source'], name: string, size: number): OfficeView {
    prune();
    const key = keyOf(userId, source);
    const known = byKey.get(key);
    const expires = Date.now() + TOKEN_TTL_MS;
    if (known) {
      const v = views.get(known)!;
      // Neu einsortieren (zuletzt benutzt = hinten) und Ablauf verlängern
      views.delete(known);
      const next = { ...v, name, size, expires };
      views.set(known, next);
      return next;
    }
    const view: OfficeView = { id: crypto.randomBytes(18).toString('base64url'), userId, name, size, source, expires };
    views.set(view.id, view);
    byKey.set(key, view.id);
    return view;
  },

  get(id: string): OfficeView | undefined {
    const v = views.get(id);
    if (v && v.expires < Date.now()) {
      drop(id);
      return undefined;
    }
    return v;
  },

  /** Nur für Tests */
  clear() {
    views.clear();
    byKey.clear();
  },
};
