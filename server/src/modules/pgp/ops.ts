/**
 * OpenPGP auf MIME-Ebene (PGP/MIME, RFC 3156):
 *  - Versand: signieren (multipart/signed + application/pgp-signature) bzw. verschlüsseln, auf Wunsch zugleich
 *    signiert (multipart/encrypted + application/pgp-encrypted). Verschlüsselt wird immer auch an den eigenen
 *    Schlüssel, damit die Kopie in „Gesendet“ lesbar bleibt.
 *  - Empfang: PGP/MIME und Inline-PGP (-----BEGIN PGP MESSAGE----- / SIGNED MESSAGE) entschlüsseln bzw. prüfen.
 */
import { randomBytes } from 'node:crypto';
import * as openpgp from 'openpgp';
import type { SecurityInfo } from '@tellr/shared';
import { BadRequestError } from '../../core/errors.js';
import { headerLines, splitHeaderBody } from '../../core/mime.js';
import { firstBlock } from '../../core/text.js';
import { canonicalizeLineEndings, splitEntity } from '../smime/mime-ops.js';
import { lookupWkd } from './lookup.js';
import { emailsOf, pgpStore, usable } from './store.js';

const MAX_DEPTH = 4;

function join(outer: string[], entity: Buffer): Buffer {
  return Buffer.concat([Buffer.from(outer.join('\r\n') + '\r\n'), entity]);
}

const boundary = () => `----tellr-pgp-${randomBytes(12).toString('hex')}`;

/** Hash-Verfahren einer Signatur als micalg („pgp-sha256“) */
async function micalg(armoredSignature: string): Promise<string> {
  try {
    const sig = await openpgp.readSignature({ armoredSignature });
    const id = (sig.packets[0] as { hashAlgorithm?: number } | undefined)?.hashAlgorithm;
    const name = id !== undefined ? (openpgp.enums.read(openpgp.enums.hash, id) as string) : 'sha256';
    return `pgp-${name.toLowerCase()}`;
  } catch {
    return 'pgp-sha256';
  }
}

/* ───────────────────────────── Versand ───────────────────────────── */

/** Schlüssel aller Empfänger (gespeichert oder per WKD gefunden und dann gespeichert) */
async function recipientKeys(userId: string, recipients: string[]): Promise<{ keys: openpgp.Key[]; missing: string[] }> {
  const keys: openpgp.Key[] = [];
  const missing: string[] = [];
  for (const r of [...new Set(recipients.map((x) => x.toLowerCase()))]) {
    let key = await pgpStore.contactKey(userId, r);
    if (key && !(await usable(key))) key = null;
    if (!key) {
      key = await lookupWkd(r);
      if (key) await pgpStore.saveContact(userId, key, 'wkd', r).catch(() => undefined);
    }
    if (key) keys.push(key);
    else missing.push(r);
  }
  return { keys, missing };
}

export async function pgpTransform(userId: string, raw: Buffer, opts: { sign: boolean; encrypt: boolean; from: string; recipients: string[] }): Promise<Buffer> {
  const signer = opts.sign ? await pgpStore.signerFor(userId, opts.from) : null;
  if (opts.sign && !signer) throw new BadRequestError(`Kein nutzbarer PGP-Schlüssel für ${opts.from} hinterlegt`);
  const { outer, inner: entity } = splitEntity(raw);
  const inner = canonicalizeLineEndings(entity);

  if (!opts.encrypt) {
    const signature = (await openpgp.sign({
      message: await openpgp.createMessage({ binary: new Uint8Array(inner) }),
      signingKeys: signer!,
      detached: true,
      format: 'armored',
    })) as string;
    const b = boundary();
    const body = [
      'MIME-Version: 1.0',
      `Content-Type: multipart/signed; micalg=${await micalg(signature)}; protocol="application/pgp-signature"; boundary="${b}"`,
      '',
      'This is an OpenPGP/MIME signed message (RFC 4880 and 3156)',
      `--${b}`,
      inner.toString('latin1'),
      `--${b}`,
      'Content-Type: application/pgp-signature; name="signature.asc"',
      'Content-Description: OpenPGP digital signature',
      'Content-Disposition: attachment; filename="signature.asc"',
      '',
      signature.replace(/\r?\n/g, '\r\n').trimEnd(),
      `--${b}--`,
      '',
    ].join('\r\n');
    return join(outer, Buffer.from(body, 'latin1'));
  }

  const { keys, missing } = await recipientKeys(
    userId,
    opts.recipients.filter((r) => r.toLowerCase() !== opts.from.toLowerCase()),
  );
  if (missing.length) throw new BadRequestError(`Für folgende Empfänger liegt kein PGP-Schlüssel vor: ${missing.join(', ')}`, { missing });
  // Eigene Kopie: Schlüssel des Absenders (eigener Schlüssel bzw. gespeicherter öffentlicher)
  const self = (await pgpStore.signerFor(userId, opts.from))?.toPublic() ?? (await pgpStore.contactKey(userId, opts.from));
  if (self) keys.push(self);
  const encrypted = (await openpgp.encrypt({
    message: await openpgp.createMessage({ binary: new Uint8Array(inner) }),
    encryptionKeys: keys,
    signingKeys: signer ?? undefined,
    format: 'armored',
  })) as string;
  const b = boundary();
  const body = [
    'MIME-Version: 1.0',
    `Content-Type: multipart/encrypted; protocol="application/pgp-encrypted"; boundary="${b}"`,
    '',
    'This is an OpenPGP/MIME encrypted message (RFC 4880 and 3156)',
    `--${b}`,
    'Content-Type: application/pgp-encrypted',
    'Content-Description: PGP/MIME version identification',
    '',
    'Version: 1',
    '',
    `--${b}`,
    'Content-Type: application/octet-stream; name="encrypted.asc"',
    'Content-Description: OpenPGP encrypted message',
    'Content-Disposition: inline; filename="encrypted.asc"',
    '',
    encrypted.replace(/\r?\n/g, '\r\n').trimEnd(),
    `--${b}--`,
    '',
  ].join('\r\n');
  return join(outer, Buffer.from(body, 'latin1'));
}

/* ───────────────────────────── Empfang ───────────────────────────── */

function contentTypeLine(entity: Buffer): string {
  const { headers } = splitHeaderBody(entity);
  return (headerLines(headers).find((l) => /^content-type\s*:/i.test(l)) ?? '').replace(/\r?\n[ \t]+/g, ' ');
}

function boundaryOf(ct: string): string | null {
  return /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(ct)?.slice(1).find(Boolean) ?? null;
}

/**
 * Teile einer multipart-Entität als exakte Bytes (ohne den Zeilenumbruch vor der Grenze, der laut RFC 2046 zur
 * Grenze gehört) – wichtig für die Prüfung von multipart/signed.
 */
export function multipartParts(entity: Buffer): Buffer[] {
  const b = boundaryOf(contentTypeLine(entity));
  if (!b) return [];
  const text = entity.toString('latin1');
  const delim = `--${b}`;
  const parts: Buffer[] = [];
  let pos = text.indexOf(delim);
  while (pos >= 0) {
    let start = pos + delim.length;
    if (text.startsWith('--', start)) break;
    // Rest der Grenzzeile (Leerzeichen erlaubt) + Zeilenumbruch überspringen
    const eol = text.indexOf('\n', start);
    if (eol < 0) break;
    start = eol + 1;
    const next = text.indexOf(`\n${delim}`, start);
    if (next < 0) break;
    const end = next > 0 && text[next - 1] === '\r' ? next - 1 : next;
    parts.push(Buffer.from(text.slice(start, end), 'latin1'));
    pos = next + 1;
  }
  return parts;
}

function bodyText(entity: Buffer): string {
  return splitHeaderBody(entity).body.toString('utf8');
}

interface VerifyOutcome {
  valid: boolean | null;
  signer?: string;
  keyId?: string;
  /** Gültig, aber mit einem Schlüssel, der nicht zum Absender gehört */
  foreign?: boolean;
}

/** Signaturergebnisse von openpgp auswerten: gültig mit bekanntem Schlüssel, ungültig oder Schlüssel unbekannt */
async function outcome(sigs: Awaited<ReturnType<typeof openpgp.verify>>['signatures'], keys: openpgp.Key[], from?: string): Promise<VerifyOutcome> {
  for (const s of sigs) {
    const keyId = s.keyID.toHex().toUpperCase();
    try {
      await s.verified;
      const key = keys.find((k) => k.getKeys(s.keyID).length > 0);
      // Der Schlüssel muss zur Absenderadresse gehören (geprüft wird auch gegen die eigenen Schlüssel)
      const foreign = !key || !from || !emailsOf(key).includes(from.toLowerCase());
      return { valid: true, keyId, signer: key ? key.getUserIDs()[0] : undefined, foreign };
    } catch (err) {
      const unknown = /could not find signing key|no.*key/i.test((err as Error).message ?? '');
      return { valid: unknown ? null : false, keyId };
    }
  }
  return { valid: null };
}

function applyVerify(security: SecurityInfo, v: VerifyOutcome) {
  security.signed = true;
  // Ergebnis einer äußeren Signatur nicht stehen lassen
  delete security.signatureValid;
  delete security.trusted;
  delete security.signer;
  delete security.error;
  if (v.valid === true && v.foreign) {
    security.trusted = false;
    security.error = `PGP-Signatur stammt nicht vom Absender, sondern von ${v.signer ?? `Schlüssel ${v.keyId ?? ''}`}`;
  } else if (v.valid === true) {
    security.signatureValid = true;
    security.trusted = true;
    if (v.signer) security.signer = v.signer;
  } else if (v.valid === false) {
    security.signatureValid = false;
    security.error = 'PGP-Signatur ungültig – die Nachricht wurde nach dem Signieren verändert';
  } else {
    security.trusted = false;
    security.error = `PGP-Signatur kann nicht geprüft werden: Schlüssel ${v.keyId ?? ''} unbekannt – Schlüssel des Absenders importieren (Einstellungen → PGP)`.replace('  ', ' ');
  }
}

export function looksLikePgp(contentType: string, text: string | undefined, attachments: { contentType: string; filename: string }[]): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('multipart/encrypted') && ct.includes('pgp-encrypted')) return true;
  if (ct.includes('multipart/signed') && ct.includes('pgp-signature')) return true;
  if (attachments.some((a) => /pgp-encrypted|pgp-signature/i.test(a.contentType))) return true;
  return !!text && /-----BEGIN PGP (MESSAGE|SIGNED MESSAGE)-----/.test(text);
}

/**
 * PGP/MIME einer Nachricht verarbeiten (auch verschachtelt). Liefert die innere Nachricht samt äußerer Header.
 * Inline-PGP (im Text) übernimmt processInline.
 */
export async function processIncoming(userId: string, raw: Buffer, fromAddress?: string): Promise<{ message: Buffer; security: SecurityInfo; changed: boolean }> {
  const security: SecurityInfo = { scheme: 'pgp' };
  const { outer } = splitEntity(raw);
  let current = splitEntity(raw).inner;
  let changed = false;
  const verifyKeys = await pgpStore.verificationKeys(userId, fromAddress);

  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    const ct = contentTypeLine(current).toLowerCase();
    if (ct.includes('multipart/encrypted') && ct.includes('pgp-encrypted')) {
      security.encrypted = true;
      const parts = multipartParts(current);
      const armored = parts.map(bodyText).find((t) => t.includes('-----BEGIN PGP MESSAGE-----'));
      if (!armored) throw new BadRequestError('Verschlüsselter Teil fehlt');
      const keys = await pgpStore.privateKeys(userId);
      if (!keys.length) {
        security.decrypted = false;
        security.error = 'Nachricht ist mit PGP verschlüsselt, aber es ist kein eigener PGP-Schlüssel hinterlegt';
        break;
      }
      try {
        const r = await openpgp.decrypt({
          message: await openpgp.readMessage({ armoredMessage: armored }),
          decryptionKeys: keys,
          verificationKeys: verifyKeys,
          format: 'binary',
        });
        current = Buffer.from(r.data as Uint8Array);
        security.decrypted = true;
        changed = true;
        if (r.signatures.length) applyVerify(security, await outcome(r.signatures, verifyKeys, fromAddress));
      } catch {
        security.decrypted = false;
        security.error = 'Entschlüsseln fehlgeschlagen – die Nachricht ist nicht an einen deiner PGP-Schlüssel gerichtet';
        break;
      }
      continue;
    }
    if (ct.includes('multipart/signed') && ct.includes('pgp-signature')) {
      const parts = multipartParts(current);
      const signed = parts[0];
      const sigText = parts.slice(1).map(bodyText).find((t) => t.includes('-----BEGIN PGP SIGNATURE-----'));
      if (!signed || !sigText) throw new BadRequestError('Signierter Teil fehlt');
      try {
        const r = await openpgp.verify({
          message: await openpgp.createMessage({ binary: new Uint8Array(canonicalizeLineEndings(signed)) }),
          signature: await openpgp.readSignature({ armoredSignature: sigText }),
          verificationKeys: verifyKeys,
        });
        applyVerify(security, await outcome(r.signatures, verifyKeys, fromAddress));
      } catch {
        applyVerify(security, { valid: false });
      }
      current = signed;
      changed = true;
      continue;
    }
    break;
  }
  return { message: join(outer, current), security, changed };
}

/**
 * Signiert ist nur der PGP-Block. Steht daneben weiterer Text oder hängen Dateien an, gilt die Nachricht nicht als
 * signiert – sonst stünde fremder Zusatz unter dem Namen der signierenden Person.
 */
function markPartial(security: SecurityInfo, text: string, block: string, hasAttachments: boolean) {
  const extra = text.trim() !== block.trim();
  if (!security.signatureValid || (!extra && !hasAttachments)) return;
  delete security.signatureValid;
  security.trusted = false;
  security.partial = true;
  security.error = `Nur ein Teil dieser Nachricht ist signiert${security.signer ? ` (${security.signer})` : ''} – ${extra ? 'weiterer Text' : 'die Anhänge'} ${extra ? 'kann' : 'können'} von jemand anderem stammen`;
}

/** Inline-PGP im Text: verschlüsselten Block entschlüsseln bzw. Klartext-Signatur prüfen */
export async function processInline(userId: string, text: string, fromAddress?: string, hasAttachments = false): Promise<{ text: string; security: SecurityInfo } | null> {
  const security: SecurityInfo = { scheme: 'pgp' };
  const verifyKeys = await pgpStore.verificationKeys(userId, fromAddress);
  const enc = firstBlock(text, '-----BEGIN PGP MESSAGE-----', '-----END PGP MESSAGE-----');
  if (enc) {
    security.encrypted = true;
    const keys = await pgpStore.privateKeys(userId);
    if (!keys.length) return { text, security: { ...security, decrypted: false, error: 'Nachricht ist mit PGP verschlüsselt, aber es ist kein eigener PGP-Schlüssel hinterlegt' } };
    try {
      const r = await openpgp.decrypt({ message: await openpgp.readMessage({ armoredMessage: enc }), decryptionKeys: keys, verificationKeys: verifyKeys });
      security.decrypted = true;
      if (r.signatures.length) applyVerify(security, await outcome(r.signatures, verifyKeys, fromAddress));
      markPartial(security, text, enc, hasAttachments);
      return { text: text.replace(enc, () => String(r.data)), security };
    } catch {
      return { text, security: { ...security, decrypted: false, error: 'Entschlüsseln fehlgeschlagen – die Nachricht ist nicht an einen deiner PGP-Schlüssel gerichtet' } };
    }
  }
  const signed = firstBlock(text, '-----BEGIN PGP SIGNED MESSAGE-----', '-----END PGP SIGNATURE-----');
  if (!signed) return null;
  try {
    const message = await openpgp.readCleartextMessage({ cleartextMessage: signed });
    const r = await openpgp.verify({ message, verificationKeys: verifyKeys });
    applyVerify(security, await outcome(r.signatures, verifyKeys, fromAddress));
    markPartial(security, text, signed, hasAttachments);
    return { text: text.replace(signed, () => message.getText()), security };
  } catch {
    applyVerify(security, { valid: false });
    return { text, security };
  }
}
