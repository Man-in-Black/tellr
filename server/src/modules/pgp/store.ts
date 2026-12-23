/**
 * PGP-Schlüssel je Benutzer: eigene Schlüsselpaare (privater Teil entsperrt, mit dem Tellr-Schlüssel verschlüsselt
 * gespeichert – wie bei S/MIME) und öffentliche Schlüssel von Empfängern (je Adresse einer).
 */
import * as openpgp from 'openpgp';
import type { PgpContactKey, PgpKeyConflict, PgpKeyInfo } from '@tellr/shared';
import { decrypt, encrypt, uuid } from '../../core/crypto.js';
import { getDb } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
const MAX_OWN = 50;
const MAX_CONTACTS = 10_000;
/** Adressen je fremdem Schlüssel – je Adresse wird der ganze Schlüssel gespeichert */
const MAX_KEY_EMAILS = 50;
/** Empfänger-Schlüssel je Benutzer (Zeichen, armored) */
const MAX_CONTACT_CHARS = 100_000_000;

export const migrations = [
  {
    id: 'pgp-001',
    sql: `
      CREATE TABLE pgp_keys (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        fingerprint TEXT NOT NULL,
        key_id TEXT NOT NULL,
        emails_json TEXT NOT NULL,
        user_ids_json TEXT NOT NULL,
        algorithm TEXT NOT NULL DEFAULT '',
        public_armored TEXT NOT NULL,
        private_enc TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        added_at TEXT NOT NULL DEFAULT (${NOW}),
        UNIQUE (user_id, fingerprint)
      );
      CREATE TABLE pgp_contacts (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        email TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        key_id TEXT NOT NULL,
        user_ids_json TEXT NOT NULL,
        public_armored TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'import',
        expires_at TEXT,
        updated_at TEXT NOT NULL DEFAULT (${NOW}),
        PRIMARY KEY (user_id, email)
      );
    `,
  },
];

interface KeyRow {
  id: string;
  user_id: string;
  fingerprint: string;
  key_id: string;
  emails_json: string;
  user_ids_json: string;
  algorithm: string;
  public_armored: string;
  private_enc: string;
  created_at: string;
  expires_at: string | null;
}

interface ContactRow {
  user_id: string;
  email: string;
  fingerprint: string;
  key_id: string;
  user_ids_json: string;
  public_armored: string;
  source: PgpContactKey['source'];
  expires_at: string | null;
  updated_at: string;
}

const db = () => getDb();

/** Adresse aus einer User-ID („Name <a@b.de>“ bzw. „a@b.de“) */
export function emailsOf(key: openpgp.Key): string[] {
  const out = new Set<string>();
  for (const u of key.getUserIDs()) {
    const m = /<([^<>\s@]+@[^<>\s]+)>/.exec(u) ?? /^([^\s<>@]+@[^\s<>]+)$/.exec(u.trim());
    if (m?.[1]) out.add(m[1].toLowerCase());
  }
  return [...out];
}

async function expiry(key: openpgp.Key): Promise<string | null> {
  try {
    const t = await key.getExpirationTime();
    return t instanceof Date && Number.isFinite(t.getTime()) ? t.toISOString() : null;
  } catch {
    return null;
  }
}

function algorithmOf(key: openpgp.Key): string {
  const info = key.getAlgorithmInfo() as { algorithm: string; bits?: number; curve?: string };
  const a = `${info.algorithm} ${info.curve ?? ''}`.toLowerCase();
  if (a.includes('25519')) return 'Curve25519';
  if (a.includes('448')) return 'Curve448';
  if (a.startsWith('rsa')) return `RSA${info.bits ? ` ${info.bits} Bit` : ''}`;
  return [info.algorithm, info.curve ?? (info.bits ? `${info.bits} Bit` : '')].filter(Boolean).join(' ');
}

const toKeyInfo = (r: KeyRow): PgpKeyInfo => ({
  id: r.id,
  fingerprint: r.fingerprint.toUpperCase(),
  keyId: r.key_id.toUpperCase(),
  emails: JSON.parse(r.emails_json) as string[],
  userIds: JSON.parse(r.user_ids_json) as string[],
  algorithm: r.algorithm,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

const toContact = (r: ContactRow): PgpContactKey => ({
  email: r.email,
  fingerprint: r.fingerprint.toUpperCase(),
  keyId: r.key_id.toUpperCase(),
  userIds: JSON.parse(r.user_ids_json) as string[],
  expiresAt: r.expires_at,
  source: r.source,
  updatedAt: r.updated_at,
});

/** Schlüssel nutzbar? (nicht widerrufen, nicht abgelaufen) */
export async function usable(key: openpgp.Key): Promise<boolean> {
  try {
    if (await key.isRevoked()) return false;
    const exp = await key.getExpirationTime();
    return !(exp instanceof Date) || exp.getTime() > Date.now();
  } catch {
    return false;
  }
}

export const pgpStore = {
  /* ───────────── Eigene Schlüssel ───────────── */

  list(userId: string): PgpKeyInfo[] {
    return (db().prepare('SELECT * FROM pgp_keys WHERE user_id = ? ORDER BY added_at').all(userId) as KeyRow[]).map(toKeyInfo);
  },

  /** Entsperrten privaten Schlüssel speichern */
  async addPrivate(userId: string, key: openpgp.PrivateKey): Promise<PgpKeyInfo> {
    if (!key.isDecrypted()) throw new BadRequestError('Der private Schlüssel ist noch gesperrt (Passphrase fehlt)');
    const { n } = db().prepare('SELECT COUNT(*) AS n FROM pgp_keys WHERE user_id = ?').get(userId) as { n: number };
    if (n >= MAX_OWN) throw new BadRequestError(`Höchstens ${MAX_OWN} eigene Schlüssel`);
    const fp = key.getFingerprint();
    const emails = emailsOf(key);
    if (!emails.length) throw new BadRequestError('Der Schlüssel enthält keine E-Mail-Adresse');
    const id = uuid();
    db()
      .prepare(
        `INSERT INTO pgp_keys (id, user_id, fingerprint, key_id, emails_json, user_ids_json, algorithm, public_armored, private_enc, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id, fingerprint) DO UPDATE SET private_enc = excluded.private_enc, public_armored = excluded.public_armored,
           emails_json = excluded.emails_json, user_ids_json = excluded.user_ids_json, expires_at = excluded.expires_at`,
      )
      .run(
        id,
        userId,
        fp,
        key.getKeyID().toHex(),
        JSON.stringify(emails),
        JSON.stringify(key.getUserIDs()),
        algorithmOf(key),
        key.toPublic().armor(),
        encrypt(key.armor()),
        key.getCreationTime().toISOString(),
        await expiry(key),
      );
    const row = db().prepare('SELECT * FROM pgp_keys WHERE user_id = ? AND fingerprint = ?').get(userId, fp) as KeyRow;
    return toKeyInfo(row);
  },

  delete(userId: string, id: string) {
    const r = db().prepare('DELETE FROM pgp_keys WHERE id = ? AND user_id = ?').run(id, userId);
    if (!r.changes) throw new NotFoundError('Schlüssel');
  },

  publicArmored(userId: string, id: string): { armored: string; fingerprint: string } {
    const r = db().prepare('SELECT public_armored, fingerprint FROM pgp_keys WHERE id = ? AND user_id = ?').get(id, userId) as
      | { public_armored: string; fingerprint: string }
      | undefined;
    if (!r) throw new NotFoundError('Schlüssel');
    return { armored: r.public_armored, fingerprint: r.fingerprint };
  },

  /** Alle eigenen privaten Schlüssel (Entschlüsseln) */
  async privateKeys(userId: string): Promise<openpgp.PrivateKey[]> {
    const rows = db().prepare('SELECT private_enc FROM pgp_keys WHERE user_id = ?').all(userId) as { private_enc: string }[];
    const out: openpgp.PrivateKey[] = [];
    for (const r of rows) {
      try {
        out.push(await openpgp.readPrivateKey({ armoredKey: decrypt(r.private_enc) }));
      } catch {
        /* nicht lesbar → überspringen */
      }
    }
    return out;
  },

  /** Signierschlüssel für eine Absenderadresse (neuester nutzbarer) */
  async signerFor(userId: string, address: string): Promise<openpgp.PrivateKey | null> {
    const a = address.toLowerCase();
    const rows = (db().prepare('SELECT * FROM pgp_keys WHERE user_id = ? ORDER BY added_at DESC').all(userId) as KeyRow[]).filter((r) =>
      (JSON.parse(r.emails_json) as string[]).includes(a),
    );
    for (const r of rows) {
      try {
        const key = await openpgp.readPrivateKey({ armoredKey: decrypt(r.private_enc) });
        if (await usable(key)) return key;
      } catch {
        /* nächster */
      }
    }
    return null;
  },

  canSign(userId: string, address: string): boolean {
    const a = address.toLowerCase();
    return (db().prepare('SELECT emails_json FROM pgp_keys WHERE user_id = ?').all(userId) as { emails_json: string }[]).some((r) =>
      (JSON.parse(r.emails_json) as string[]).includes(a),
    );
  },

  /* ───────────── Schlüssel von Empfängern ───────────── */

  contacts(userId: string): PgpContactKey[] {
    return (db().prepare('SELECT * FROM pgp_contacts WHERE user_id = ? ORDER BY email').all(userId) as ContactRow[]).map(toContact);
  },

  /**
   * Öffentlichen Schlüssel für seine Adressen (bzw. nur `only`) speichern; liefert die gespeicherten Einträge.
   * Einen anderen schon gespeicherten Schlüssel ersetzt er nur, wenn der Fingerabdruck des neuen in `confirmed` steht
   * (nach Rückfrage), sonst pgp_key_replace – auch bei mehreren Schlüsseln, bevor der erste gespeichert ist.
   */
  async saveContacts(userId: string, keys: openpgp.Key[], source: PgpContactKey['source'], only?: string, confirmed: string[] = []): Promise<PgpContactKey[]> {
    const wanted = new Map<string, string>();
    const usableKeys = only ? keys.filter((k) => emailsOf(k).includes(only.toLowerCase())) : keys;
    for (const k of usableKeys) {
      for (const e of only ? [only.toLowerCase()] : emailsOf(k)) {
        const f = k.getFingerprint();
        if (wanted.has(e) && wanted.get(e) !== f) throw new BadRequestError(`Mehrere verschiedene Schlüssel für ${e} – bitte nur den richtigen einfügen`);
        wanted.set(e, f);
      }
    }
    const old = db()
      .prepare('SELECT email, fingerprint FROM pgp_contacts WHERE user_id = ? AND email IN (SELECT value FROM json_each(?))')
      .all(userId, JSON.stringify([...wanted.keys()])) as { email: string; fingerprint: string }[];
    const ok = new Set(confirmed.map((f) => f.toLowerCase()));
    const conflicts: PgpKeyConflict[] = old
      .map((o) => ({ email: o.email, oldFingerprint: o.fingerprint, newFingerprint: wanted.get(o.email)! }))
      .filter((c) => c.oldFingerprint !== c.newFingerprint && !ok.has(c.newFingerprint.toLowerCase()));
    if (conflicts.length) {
      throw new AppError(409, 'pgp_key_replace', `Für ${conflicts.map((c) => c.email).join(', ')} ist schon ein anderer Schlüssel gespeichert`, { conflicts });
    }
    const saved: PgpContactKey[] = [];
    for (const k of usableKeys) saved.push(...(await this.saveContact(userId, k, source, only)));
    return saved;
  },

  /** Ohne Rückfrage speichern – nur über saveContacts bzw. für Adressen ohne Schlüssel aufrufen */
  async saveContact(userId: string, key: openpgp.Key, source: PgpContactKey['source'], only?: string): Promise<PgpContactKey[]> {
    const pub = key.isPrivate() ? key.toPublic() : key;
    let emails = emailsOf(pub);
    if (only) emails = emails.filter((e) => e === only.toLowerCase());
    if (!emails.length) throw new BadRequestError(only ? `Der Schlüssel gehört nicht zu ${only}` : 'Der Schlüssel enthält keine E-Mail-Adresse');
    if (emails.length > MAX_KEY_EMAILS) throw new BadRequestError(`Der Schlüssel enthält zu viele Adressen (höchstens ${MAX_KEY_EMAILS})`);
    const armored = pub.armor();
    const userIds = JSON.stringify(pub.getUserIDs());
    const { n, chars } = db()
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(public_armored) + LENGTH(user_ids_json)), 0) AS chars FROM pgp_contacts WHERE user_id = ?')
      .get(userId) as { n: number; chars: number };
    if (n + emails.length > MAX_CONTACTS) throw new BadRequestError(`Höchstens ${MAX_CONTACTS} Empfänger-Schlüssel`);
    if (chars + emails.length * (armored.length + userIds.length) > MAX_CONTACT_CHARS) throw new BadRequestError('Der Speicherplatz für Empfänger-Schlüssel ist aufgebraucht – bitte nicht mehr benötigte löschen');
    const exp = await expiry(pub);
    const ins = db().prepare(
      `INSERT INTO pgp_contacts (user_id, email, fingerprint, key_id, user_ids_json, public_armored, source, expires_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${NOW})
       ON CONFLICT(user_id, email) DO UPDATE SET fingerprint = excluded.fingerprint, key_id = excluded.key_id, user_ids_json = excluded.user_ids_json,
         public_armored = excluded.public_armored, source = excluded.source, expires_at = excluded.expires_at, updated_at = excluded.updated_at`,
    );
    db().transaction(() => {
      for (const e of emails) ins.run(userId, e, pub.getFingerprint(), pub.getKeyID().toHex(), userIds, armored, source, exp);
    })();
    return emails.map((e) => toContact(db().prepare('SELECT * FROM pgp_contacts WHERE user_id = ? AND email = ?').get(userId, e) as ContactRow));
  },

  deleteContact(userId: string, email: string) {
    db().prepare('DELETE FROM pgp_contacts WHERE user_id = ? AND email = ?').run(userId, email.toLowerCase());
  },

  async contactKey(userId: string, email: string): Promise<openpgp.Key | null> {
    const r = db().prepare('SELECT public_armored FROM pgp_contacts WHERE user_id = ? AND email = ?').get(userId, email.toLowerCase()) as
      | { public_armored: string }
      | undefined;
    if (!r) return null;
    try {
      return await openpgp.readKey({ armoredKey: r.public_armored });
    } catch {
      return null;
    }
  },

  hasContact(userId: string, email: string): boolean {
    return !!db().prepare('SELECT 1 FROM pgp_contacts WHERE user_id = ? AND email = ?').get(userId, email.toLowerCase());
  },

  /** Schlüssel zum Prüfen von Signaturen: der gespeicherte des Absenders und die eigenen öffentlichen */
  async verificationKeys(userId: string, fromAddress?: string | null): Promise<openpgp.Key[]> {
    const rows = [
      ...(fromAddress
        ? (db().prepare('SELECT public_armored FROM pgp_contacts WHERE user_id = ? AND email = ?').all(userId, fromAddress.toLowerCase()) as { public_armored: string }[])
        : []),
      ...(db().prepare('SELECT public_armored FROM pgp_keys WHERE user_id = ?').all(userId) as { public_armored: string }[]),
    ];
    const out: openpgp.Key[] = [];
    for (const r of rows) {
      try {
        out.push(await openpgp.readKey({ armoredKey: r.public_armored }));
      } catch {
        /* überspringen */
      }
    }
    return out;
  },
};
