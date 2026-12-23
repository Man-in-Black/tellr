/**
 * Newsletter-Aufräumer: Absender der letzten Wochen im Posteingang gruppieren, Abmeldeweg aus dem
 * List-Unsubscribe-Header ermitteln (RFC 2369/8058) und abbestellte Absender merken.
 *
 * Die Listendaten der Anbieter enthalten den Header nicht – er wird je Absender einmal an der neuesten
 * Nachricht geprüft (getMessage) und in der Datenbank zwischengespeichert.
 */
import type { NewsletterUnsubscribe } from '@tellr/shared';
import { getDb } from '../../core/db.js';

/** Zwischengespeicherte Header-Prüfung gilt so lange */
export const PROBE_MAX_AGE_MS = 14 * 86_400_000;

export interface SenderRow {
  user_id: string;
  account_id: string;
  address: string;
  name: string | null;
  list_unsubscribe: string | null;
  one_click: number;
  checked_at: string | null;
  unsubscribed_at: string | null;
  unsubscribe_method: string | null;
}

/** Zweite Ebenen, unter denen Organisationen registrieren (grob, ohne Public-Suffix-Liste): co.uk, com.au, gv.at … */
const SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'gov', 'gv', 'ac', 'edu', 'or', 'ne', 'go', 'ltd', 'plc', 'nom']);

/** Organisationsdomain (grob): die letzten zwei Labels, bei „co.uk“ & Co. drei */
export function orgDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const n = labels.at(-1)!.length === 2 && SECOND_LEVEL.has(labels.at(-2)!) ? 3 : 2;
  return labels.slice(-n).join('.');
}

/**
 * Wohin abbestellt wird: One-Click-URL (POST vom Server) und/oder mailto-Adresse (Mail aus dem Konto), sonst die
 * Abmeldeseite. Liefert Domain(s) bzw. Adresse und ob ALLE diese Ziele zur Organisationsdomain des Absenders passen.
 */
export function unsubscribeTarget(info: NewsletterUnsubscribe, senderAddress: string): { target: string; sameOrg: boolean } {
  const hostOf = (url: string) => {
    try {
      return new URL(url).hostname.toLowerCase();
    } catch {
      return '';
    }
  };
  const targets: { label: string; host: string }[] = [];
  if (info.oneClick && info.http) targets.push({ label: hostOf(info.http), host: hostOf(info.http) });
  const mailto = info.mailto ? parseMailto(info.mailto) : null;
  if (mailto) targets.push({ label: mailto.address.toLowerCase(), host: mailto.address.toLowerCase().split('@')[1] ?? '' });
  if (!targets.length && info.http) targets.push({ label: hostOf(info.http), host: hostOf(info.http) });
  const senderOrg = orgDomain(senderAddress.toLowerCase().split('@')[1] ?? '');
  return {
    target: targets.map((t) => t.label || '?').join(' bzw. ') || '?',
    sameOrg: !!targets.length && !!senderOrg && targets.every((t) => !!t.host && orgDomain(t.host) === senderOrg),
  };
}

/** Nur diese Zeichen im mailto-Ziel (Adresse) – kein Header-Einschleusen */
const MAILTO_ADDR = /^[^\s<>()[\]\\,;:"@]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** List-Unsubscribe auswerten: `<https://…>, <mailto:…>`; oneClick nur mit https und List-Unsubscribe-Post */
export function parseListUnsubscribe(header: string | null | undefined, post?: string | null): NewsletterUnsubscribe | null {
  if (!header) return null;
  const items = [...header.matchAll(/<([^>]{1,2000})>/g)].map((m) => m[1]!.trim());
  // Manche Absender lassen die spitzen Klammern weg
  if (!items.length) items.push(...header.split(',').map((s) => s.trim()).filter(Boolean));
  let http: string | undefined;
  let mailto: string | undefined;
  for (const raw of items) {
    if (!http && /^https?:\/\//i.test(raw)) {
      try {
        const u = new URL(raw);
        if (u.protocol === 'https:' || u.protocol === 'http:') http = u.toString();
      } catch {
        /* ungültig */
      }
    } else if (!mailto && /^mailto:/i.test(raw)) {
      const parsed = parseMailto(raw);
      if (parsed) mailto = raw.slice(0, 2000);
    }
  }
  if (!http && !mailto) return null;
  const oneClick = !!http && http.startsWith('https:') && /list-unsubscribe\s*=\s*one-click/i.test(post ?? '');
  return { oneClick, ...(http ? { http } : {}), ...(mailto ? { mailto } : {}) };
}

export function parseMailto(raw: string): { address: string; subject?: string; body?: string } | null {
  const m = /^mailto:([^?]*)(\?.*)?$/i.exec(raw.trim());
  if (!m) return null;
  let address: string;
  try {
    address = decodeURIComponent(m[1]!).trim();
  } catch {
    return null;
  }
  if (!MAILTO_ADDR.test(address) || address.length > 320) return null;
  const params = new URLSearchParams((m[2] ?? '').slice(1));
  // Ohne unsichtbare Zeichen (Steuer-, Richtungs-, Nullbreiten-): Der Benutzer bestätigt den Text und muss ihn sehen können
  const clean = (v: string | null, max: number) => (v ? v.replace(/[\r\n]+/g, ' ').replace(/[\p{Cc}\p{Cf}]+/gu, '').slice(0, max).trim() || undefined : undefined);
  return { address, subject: clean(params.get('subject'), 300), body: clean(params.get('body'), 2000) };
}

/**
 * Betreff und Text der Abmelde-Mail. `custom`: vom Absender des Newsletters vorgegeben (nicht nur „unsubscribe“) – dann
 * muss der Benutzer den Inhalt sehen und bestätigen, bevor er unter seinem Namen verschickt wird.
 */
export function unsubscribeMail(m: { subject?: string; body?: string }): { subject: string; text: string; custom: boolean; confirmText: string } {
  const subject = m.subject || 'unsubscribe';
  const text = m.body || 'unsubscribe';
  const plain = (v: string) => /^unsubscribe$/i.test(v);
  return { subject, text, custom: !plain(subject) || !plain(text), confirmText: `${subject}\n${text}` };
}

export const newsletterStore = {
  all(userId: string): Map<string, SenderRow> {
    const rows = getDb().prepare('SELECT * FROM mail_newsletter_senders WHERE user_id = ?').all(userId) as SenderRow[];
    return new Map(rows.map((r) => [`${r.account_id}\u0000${r.address}`, r]));
  },

  get(userId: string, accountId: string, address: string): SenderRow | undefined {
    return getDb()
      .prepare('SELECT * FROM mail_newsletter_senders WHERE user_id = ? AND account_id = ? AND address = ?')
      .get(userId, accountId, address.toLowerCase()) as SenderRow | undefined;
  },

  saveProbe(userId: string, accountId: string, address: string, name: string | undefined, header: string | null, oneClick: boolean) {
    getDb()
      .prepare(
        `INSERT INTO mail_newsletter_senders (user_id, account_id, address, name, list_unsubscribe, one_click, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, account_id, address) DO UPDATE SET name = COALESCE(excluded.name, name),
           list_unsubscribe = excluded.list_unsubscribe, one_click = excluded.one_click, checked_at = excluded.checked_at`,
      )
      .run(userId, accountId, address.toLowerCase(), name?.slice(0, 200) ?? null, header?.slice(0, 4000) ?? null, oneClick ? 1 : 0, new Date().toISOString());
  },

  markUnsubscribed(userId: string, accountId: string, address: string, method: string | null) {
    getDb()
      .prepare(
        `INSERT INTO mail_newsletter_senders (user_id, account_id, address, unsubscribed_at, unsubscribe_method) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, account_id, address) DO UPDATE SET unsubscribed_at = excluded.unsubscribed_at, unsubscribe_method = excluded.unsubscribe_method`,
      )
      .run(userId, accountId, address.toLowerCase(), method ? new Date().toISOString() : null, method);
  },

  /** Begrenzung: höchstens so viele gemerkte Absender je Benutzer (älteste Prüfungen ohne Abmeldung fliegen raus) */
  trim(userId: string, max = 5000) {
    getDb()
      .prepare(
        `DELETE FROM mail_newsletter_senders WHERE user_id = ? AND unsubscribed_at IS NULL AND rowid IN (
           SELECT rowid FROM mail_newsletter_senders WHERE user_id = ? AND unsubscribed_at IS NULL ORDER BY checked_at DESC LIMIT -1 OFFSET ?)`,
      )
      .run(userId, userId, max);
  },

  removeAccount(accountId: string) {
    getDb().prepare('DELETE FROM mail_newsletter_senders WHERE account_id = ?').run(accountId);
  },
};
