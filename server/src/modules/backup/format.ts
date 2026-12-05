/**
 * Dateiformat der Server-Sicherung: tar → gzip → blockweise AES-256-GCM.
 *
 * Verschlüsselter Container (alle Zahlen Big-Endian):
 *
 *   Kopf (48 Bytes)
 *     0  8  Magic "TELLRBAK"
 *     8  1  Formatversion (1)
 *     9  1  scrypt log2(N)
 *    10  1  scrypt r
 *    11  1  scrypt p
 *    12 16  Salt
 *    28  4  Blockgröße (Klartext, Bytes)
 *    32 16  Datei-ID (zufällig)
 *
 *   Blöcke, je
 *     1  Kennung (0 = weiterer Block folgt, 1 = letzter Block)
 *     4  Länge des Chiffrats n (≤ Blockgröße; nicht-letzte Blöcke genau Blockgröße)
 *    12  Nonce (zufällig, je Block neu)
 *     n  Chiffrat
 *    16  GCM-Tag
 *
 * Schlüssel = scrypt(Passphrase, Salt, 32). Zusätzlich authentifizierte Daten je Block: Kopf ‖ Blocknummer (8 Bytes)
 * ‖ Kennung – Blöcke lassen sich so weder vertauschen noch zwischen Dateien austauschen, und weil nur der letzte
 * Block die Kennung 1 tragen darf, fällt auch ein abgeschnittenes Ende auf.
 *
 * Gegenstück zum Entschlüsseln und Entpacken: server/scripts/restore-backup.mjs (reines Node, ohne Abhängigkeiten).
 */
import crypto from 'node:crypto';
import { Transform, type TransformCallback } from 'node:stream';

export const MAGIC = Buffer.from('TELLRBAK', 'ascii');
export const FORMAT_VERSION = 1;
export const HEADER_LEN = 48;
export const CHUNK_SIZE = 1024 * 1024;
/** scrypt: N = 2^17, r = 8, p = 1 (≈ 128 MB Speicher beim Ableiten – erschwert Raten der Passphrase) */
export const SCRYPT_LOG_N = 17;
export const SCRYPT_R = 8;
export const SCRYPT_P = 1;

export function deriveKey(passphrase: string, salt: Buffer, logN = SCRYPT_LOG_N, r = SCRYPT_R, p = SCRYPT_P): Promise<Buffer> {
  const N = 2 ** logN;
  return new Promise((resolve, reject) =>
    crypto.scrypt(passphrase.normalize('NFC'), salt, 32, { N, r, p, maxmem: 128 * N * r * 2 + 16 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

function buildHeader(salt: Buffer, fileId: Buffer, chunkSize: number): Buffer {
  const h = Buffer.alloc(HEADER_LEN);
  MAGIC.copy(h, 0);
  h[8] = FORMAT_VERSION;
  h[9] = SCRYPT_LOG_N;
  h[10] = SCRYPT_R;
  h[11] = SCRYPT_P;
  salt.copy(h, 12);
  h.writeUInt32BE(chunkSize, 28);
  fileId.copy(h, 32);
  return h;
}

/** Verschlüsselnder Transform-Stream (Kopf + Blöcke wie oben beschrieben) */
export async function createEncryptStream(passphrase: string, chunkSize = CHUNK_SIZE): Promise<Transform> {
  const salt = crypto.randomBytes(16);
  const fileId = crypto.randomBytes(16);
  const key = await deriveKey(passphrase, salt);
  const header = buildHeader(salt, fileId, chunkSize);
  let index = 0n;
  let headerSent = false;
  let pending: Buffer[] = [];
  let pendingLen = 0;

  const seal = (plain: Buffer, final: boolean): Buffer => {
    const nonce = crypto.randomBytes(12);
    const flag = final ? 1 : 0;
    const aad = Buffer.alloc(HEADER_LEN + 9);
    header.copy(aad, 0);
    aad.writeBigUInt64BE(index, HEADER_LEN);
    aad[HEADER_LEN + 8] = flag;
    const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
    const tag = cipher.getAuthTag();
    const pre = Buffer.alloc(17);
    pre[0] = flag;
    pre.writeUInt32BE(ct.length, 1);
    nonce.copy(pre, 5);
    index++;
    return Buffer.concat([pre, ct, tag]);
  };

  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      if (!headerSent) {
        this.push(header);
        headerSent = true;
      }
      pending.push(chunk);
      pendingLen += chunk.length;
      // Nur volle Blöcke ausgeben, solange danach noch Daten kommen – der letzte Block wird erst in flush versiegelt
      if (pendingLen > chunkSize) {
        let buf = Buffer.concat(pending, pendingLen);
        while (buf.length > chunkSize) {
          this.push(seal(buf.subarray(0, chunkSize), false));
          buf = buf.subarray(chunkSize);
        }
        pending = [Buffer.from(buf)];
        pendingLen = buf.length;
      }
      cb();
    },
    flush(cb: TransformCallback) {
      if (!headerSent) this.push(header);
      this.push(seal(Buffer.concat(pending, pendingLen), true));
      pending = [];
      pendingLen = 0;
      key.fill(0);
      cb();
    },
  });
}

/* ───────────────────────────── tar (ustar + PAX) ───────────────────────────── */

const BLOCK = 512;
/** Größte Dateigröße, die ins 11-stellige Oktalfeld passt (darüber PAX-Größe) */
const MAX_OCTAL_SIZE = 8 ** 11 - 1;

function octal(value: number, len: number): string {
  // len Zeichen inkl. abschließendem NUL
  return value.toString(8).padStart(len - 1, '0') + '\0';
}

function writeStr(buf: Buffer, str: string, offset: number, len: number) {
  buf.write(str, offset, Math.min(len, Buffer.byteLength(str)), 'utf8');
}

function rawHeader(name: string, size: number, mode: number, mtime: number, type: string): Buffer {
  const h = Buffer.alloc(BLOCK);
  writeStr(h, name, 0, 100);
  writeStr(h, octal(mode & 0o7777, 8), 100, 8);
  writeStr(h, octal(0, 8), 108, 8); // uid
  writeStr(h, octal(0, 8), 116, 8); // gid
  writeStr(h, octal(Math.min(size, MAX_OCTAL_SIZE), 12), 124, 12);
  writeStr(h, octal(Math.max(0, Math.floor(mtime)), 12), 136, 12);
  h.fill(0x20, 148, 156); // Prüfsummenfeld beim Berechnen als Leerzeichen
  writeStr(h, type, 156, 1);
  writeStr(h, 'ustar\0', 257, 6);
  writeStr(h, '00', 263, 2);
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += h[i]!;
  writeStr(h, sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return h;
}

function paxRecord(key: string, value: string): string {
  // Länge zählt sich selbst mit: "<len> <key>=<value>\n"
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body);
  return `${len}${body}`;
}

/** Auffüllen auf volle 512-Byte-Blöcke */
export function tarPadding(size: number): Buffer {
  const rest = size % BLOCK;
  return rest ? Buffer.alloc(BLOCK - rest) : Buffer.alloc(0);
}

/**
 * Kopf eines Eintrags (Datei '0' oder Verzeichnis '5'). Lange bzw. nicht-ASCII-Namen und Größen über 8 GB
 * stehen zusätzlich in einem PAX-Kopf (Typ 'x').
 */
export function tarHeader(entry: { name: string; size: number; mode: number; mtime: number; type: 'file' | 'dir' }): Buffer {
  const name = entry.type === 'dir' && !entry.name.endsWith('/') ? `${entry.name}/` : entry.name;
  const size = entry.type === 'dir' ? 0 : entry.size;
  const needsPaxName = Buffer.byteLength(name) > 99 || /[^\x20-\x7e]/.test(name);
  const needsPaxSize = size > MAX_OCTAL_SIZE;
  const parts: Buffer[] = [];
  if (needsPaxName || needsPaxSize) {
    let pax = '';
    if (needsPaxName) pax += paxRecord('path', name);
    if (needsPaxSize) pax += paxRecord('size', String(size));
    const body = Buffer.from(pax, 'utf8');
    parts.push(rawHeader('PaxHeader', body.length, 0o644, entry.mtime, 'x'), body, tarPadding(body.length));
  }
  // Ersatzname im ustar-Kopf (ASCII, gekürzt) – maßgeblich ist der PAX-Eintrag
  const fallback = needsPaxName ? name.replace(/[^\x20-\x7e]/g, '_').slice(-99) : name;
  parts.push(rawHeader(fallback, size, entry.mode, entry.mtime, entry.type === 'dir' ? '5' : '0'));
  return Buffer.concat(parts);
}

/** Ende des Archivs: zwei leere Blöcke */
export function tarEnd(): Buffer {
  return Buffer.alloc(BLOCK * 2);
}
