#!/usr/bin/env node
/**
 * Tellr: Server-Sicherung entschlüsseln und entpacken (reines Node, keine Abhängigkeiten).
 *
 *   node server/scripts/restore-backup.mjs <sicherung.tar.gz.enc> <zielverzeichnis> [--force] [--skip-verify]
 *   node server/scripts/restore-backup.mjs --verify <sicherung.tar.gz.enc>
 *   node server/scripts/restore-backup.mjs --list <sicherung.tar.gz.enc>
 *
 * Passphrase: Umgebungsvariable TELLR_BACKUP_PASSPHRASE, --passphrase-file <datei> oder Eingabe im Terminal.
 *
 * Das Zielverzeichnis wird zum neuen Datenverzeichnis (DATA_DIR): tellr.db, app-secret.key, uploads/, chat-files/ …
 * Es muss leer sein oder fehlen; mit --force wird in ein vorhandenes Verzeichnis geschrieben (gleichnamige Dateien
 * werden überschrieben, alte SQLite-Nebendateien -wal/-shm entfernt, andere vorhandene Dateien bleiben liegen).
 * Vor dem Entpacken wird die ganze Datei einmal geprüft (Passphrase, Unversehrtheit) – --skip-verify spart diesen
 * Durchgang. Tellr darf währenddessen NICHT auf das Zielverzeichnis zugreifen (Server vorher stoppen).
 *
 * Format: siehe server/src/modules/backup/format.ts (Kopf „TELLRBAK“, scrypt, AES-256-GCM in Blöcken; darin tar.gz).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable, pipeline } from 'node:stream';
import zlib from 'node:zlib';

const MAGIC = 'TELLRBAK';
const HEADER_LEN = 48;

class UserError extends Error {}

/* ───────────────────────────── Byte-Puffer ───────────────────────────── */

class ByteQueue {
  constructor() {
    this.bufs = [];
    this.length = 0;
  }
  push(b) {
    if (b.length) {
      this.bufs.push(b);
      this.length += b.length;
    }
  }
  read(n) {
    if (n > this.length) throw new Error('ByteQueue: zu wenig Daten');
    if (n === 0) return Buffer.alloc(0);
    const first = this.bufs[0];
    if (first.length === n) {
      this.bufs.shift();
      this.length -= n;
      return first;
    }
    if (first.length > n) {
      this.bufs[0] = first.subarray(n);
      this.length -= n;
      return first.subarray(0, n);
    }
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const b = this.bufs[0];
      const take = Math.min(b.length, n - off);
      b.copy(out, off, 0, take);
      off += take;
      if (take === b.length) this.bufs.shift();
      else this.bufs[0] = b.subarray(take);
    }
    this.length -= n;
    return out;
  }
}

/** Liest aus einem async-Iterator in eine ByteQueue nach */
function reader(iterable) {
  const it = iterable[Symbol.asyncIterator]();
  const q = new ByteQueue();
  let eof = false;
  return {
    q,
    /** true, wenn mindestens n Bytes bereitstehen; false bei Dateiende */
    async need(n) {
      while (q.length < n && !eof) {
        const r = await it.next();
        if (r.done) eof = true;
        else q.push(Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value));
      }
      return q.length >= n;
    },
    /** Rest bis zum Ende lesen (damit die Prüfung des letzten Blocks auch nach dem tar-Ende läuft) */
    async drain() {
      while (!eof) {
        const r = await it.next();
        if (r.done) eof = true;
      }
      q.bufs = [];
      q.length = 0;
    },
    /** irgendetwas lesen (für gestreamte Dateiinhalte) */
    async some() {
      if (q.length === 0 && !eof) await this.need(1);
      return q.length > 0;
    },
  };
}

/* ───────────────────────────── Entschlüsseln ───────────────────────────── */

function deriveKey(passphrase, salt, logN, r, p) {
  const N = 2 ** logN;
  return new Promise((resolve, reject) =>
    crypto.scrypt(passphrase.normalize('NFC'), salt, 32, { N, r, p, maxmem: 128 * N * r * 2 + 16 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

async function* decrypt(file, passphrase) {
  const rd = reader(fs.createReadStream(file, { highWaterMark: 1024 * 1024 }));
  if (!(await rd.need(HEADER_LEN))) throw new UserError('Datei ist zu kurz – keine Tellr-Sicherung');
  const header = rd.q.read(HEADER_LEN);
  if (header.subarray(0, 8).toString('latin1') !== MAGIC) throw new UserError('Keine Tellr-Sicherung (Kennung „TELLRBAK“ fehlt)');
  const version = header[8];
  if (version !== 1) throw new UserError(`Nicht unterstützte Formatversion ${version} – bitte ein neueres Wiederherstellungsskript verwenden`);
  const logN = header[9];
  const r = header[10];
  const p = header[11];
  const salt = header.subarray(12, 28);
  const chunkSize = header.readUInt32BE(28);
  // Grenzen gegen manipulierte Köpfe (Speicher-/Zeitbedarf beim Ableiten)
  if (logN < 10 || logN > 22 || r < 1 || r > 32 || p < 1 || p > 16) throw new UserError('Ungültige scrypt-Parameter im Dateikopf – Datei beschädigt oder manipuliert');
  if (chunkSize < 1024 || chunkSize > 64 * 1024 * 1024) throw new UserError('Ungültige Blockgröße im Dateikopf – Datei beschädigt oder manipuliert');
  const key = await deriveKey(passphrase, salt, logN, r, p);
  let index = 0n;
  let sawFinal = false;
  try {
    for (;;) {
      if (!(await rd.need(1))) break;
      if (sawFinal) throw new UserError('Daten nach dem letzten Block – Datei manipuliert');
      if (!(await rd.need(17))) throw new UserError('Datei ist abgeschnitten (unvollständiger Block)');
      const pre = rd.q.read(17);
      const flag = pre[0];
      const len = pre.readUInt32BE(1);
      const nonce = pre.subarray(5, 17);
      if (flag > 1 || len > chunkSize || (flag === 0 && len !== chunkSize)) throw new UserError(`Ungültiger Block ${index} – Datei beschädigt oder manipuliert`);
      if (!(await rd.need(len + 16))) throw new UserError('Datei ist abgeschnitten (unvollständiger Block)');
      const ct = rd.q.read(len);
      const tag = rd.q.read(16);
      const aad = Buffer.alloc(HEADER_LEN + 9);
      header.copy(aad, 0);
      aad.writeBigUInt64BE(index, HEADER_LEN);
      aad[HEADER_LEN + 8] = flag;
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(tag);
      let plain;
      try {
        plain = Buffer.concat([decipher.update(ct), decipher.final()]);
      } catch {
        throw new UserError(
          index === 0n
            ? 'Entschlüsselung fehlgeschlagen – falsche Passphrase oder Datei beschädigt/manipuliert'
            : `Block ${index} ist nicht authentisch – Datei beschädigt oder manipuliert`,
        );
      }
      index++;
      if (flag === 1) sawFinal = true;
      if (plain.length) yield plain;
    }
  } finally {
    key.fill(0);
  }
  if (!sawFinal) throw new UserError('Datei ist unvollständig (letzter Block fehlt) – abgeschnitten oder manipuliert');
}

/** Entschlüsselter, entpackter tar-Strom */
function tarStream(file, passphrase) {
  const gunzip = zlib.createGunzip();
  pipeline(Readable.from(decrypt(file, passphrase)), gunzip, () => undefined);
  return gunzip;
}

/* ───────────────────────────── tar lesen ───────────────────────────── */

function cstr(buf) {
  const i = buf.indexOf(0);
  return (i < 0 ? buf : buf.subarray(0, i)).toString('utf8');
}

function num(buf) {
  // GNU base-256 (höchstes Bit gesetzt) oder Oktal
  if (buf[0] & 0x80) {
    let v = BigInt(buf[0] & 0x7f);
    for (let i = 1; i < buf.length; i++) v = (v << 8n) | BigInt(buf[i]);
    return Number(v);
  }
  const s = cstr(buf).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) throw new UserError('Ungültiges tar-Archiv (Zahlenfeld)');
  return parseInt(s, 8);
}

function parsePax(body) {
  const out = {};
  let off = 0;
  while (off < body.length) {
    const sp = body.indexOf(0x20, off);
    if (sp < 0) break;
    const len = Number(body.subarray(off, sp).toString('ascii'));
    if (!Number.isInteger(len) || len <= 0 || off + len > body.length) break;
    // "<len> <key>=<value>\n" – len zählt Bytes des ganzen Datensatzes
    const rec = body.subarray(sp + 1, off + len - 1).toString('utf8');
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return out;
}

/** Sicherer relativer Pfad (keine absoluten Pfade, kein „..“, keine Steuerzeichen) oder null */
function safeRel(name) {
  if (!name || name.includes('\0') || /[\x00-\x1f]/.test(name)) return null;
  const n = name.replace(/\\/g, '/').replace(/\/+$/, '');
  if (n.startsWith('/') || /^[a-zA-Z]:/.test(n)) return null;
  const parts = n.split('/').filter((x) => x !== '' && x !== '.');
  if (!parts.length || parts.some((x) => x === '..')) return null;
  return parts.join('/');
}

/**
 * Archiv durchlaufen. onEntry({ type, name, size, mode, mtime }) liefert für Dateien optional einen Schreiber
 * { write(buf), close() } zurück.
 */
async function walkTar(stream, onEntry) {
  const rd = reader(stream);
  let pax = {};
  let longName = null;
  let ended = false;
  const skip = async (n) => {
    let rest = n;
    while (rest > 0) {
      if (!(await rd.some())) throw new UserError('tar-Archiv ist unvollständig');
      const take = Math.min(rest, rd.q.length);
      rd.q.read(take);
      rest -= take;
    }
  };
  const pad = (n) => (n % 512 ? 512 - (n % 512) : 0);
  const readBody = async (n) => {
    if (n > 16 * 1024 * 1024) throw new UserError('tar-Archiv: Zusatzkopf zu groß');
    if (!(await rd.need(n + pad(n)))) throw new UserError('tar-Archiv ist unvollständig');
    const b = rd.q.read(n);
    rd.q.read(pad(n));
    return b;
  };
  for (;;) {
    if (!(await rd.need(512))) break;
    const h = rd.q.read(512);
    if (h.every((x) => x === 0)) {
      ended = true;
      break;
    }
    // Prüfsumme
    const stored = num(h.subarray(148, 156));
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (sum !== stored) throw new UserError('tar-Archiv beschädigt (Prüfsumme)');
    const type = String.fromCharCode(h[156] || 0x30);
    let size = num(h.subarray(124, 136));
    const mode = num(h.subarray(100, 108));
    const mtime = num(h.subarray(136, 148));
    let name = cstr(h.subarray(0, 100));
    if (cstr(h.subarray(257, 263)).startsWith('ustar')) {
      const prefix = cstr(h.subarray(345, 500));
      if (prefix) name = `${prefix}/${name}`;
    }
    if (type === 'x') {
      pax = parsePax(await readBody(size));
      continue;
    }
    if (type === 'g') {
      await readBody(size);
      continue;
    }
    if (type === 'L') {
      longName = cstr(await readBody(size));
      continue;
    }
    if (pax.path) name = pax.path;
    else if (longName) name = longName;
    if (pax.size && /^\d+$/.test(pax.size)) size = Number(pax.size);
    pax = {};
    longName = null;

    const kind = type === '0' || type === '\0' || type === '7' ? 'file' : type === '5' ? 'dir' : 'other';
    const sink = await onEntry({ type: kind, name, size: kind === 'dir' ? 0 : size, mode, mtime });
    if (kind === 'dir' || (kind === 'other' && size === 0)) {
      if (kind === 'other' && size) await skip(size + pad(size));
      continue;
    }
    let rest = size;
    try {
      while (rest > 0) {
        if (!(await rd.some())) throw new UserError('tar-Archiv ist unvollständig');
        const take = Math.min(rest, rd.q.length);
        const buf = rd.q.read(take);
        if (sink) await sink.write(buf);
        rest -= take;
      }
    } finally {
      if (sink) await sink.close(rest === 0);
    }
    await skip(pad(size));
  }
  if (!ended) throw new UserError('tar-Archiv ist unvollständig (Ende fehlt)');
  await rd.drain();
}

/* ───────────────────────────── Passphrase ───────────────────────────── */

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new UserError('Keine Passphrase: TELLR_BACKUP_PASSPHRASE setzen oder --passphrase-file angeben'));
      return;
    }
    process.stderr.write(question);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let input = '';
    const finish = () => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stderr.write('\n');
    };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') {
          finish();
          resolve(input);
          return;
        }
        if (c === '\u0003') {
          finish();
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') input = [...input].slice(0, -1).join('');
        else input += c;
      }
    };
    stdin.on('data', onData);
  });
}

async function getPassphrase(args) {
  const i = args.indexOf('--passphrase-file');
  if (i >= 0) {
    const f = args[i + 1];
    if (!f) throw new UserError('--passphrase-file: Datei fehlt');
    args.splice(i, 2);
    return fs.readFileSync(f, 'utf8').replace(/\r?\n$/, '');
  }
  if (process.env.TELLR_BACKUP_PASSPHRASE) return process.env.TELLR_BACKUP_PASSPHRASE;
  return promptHidden('Passphrase der Sicherung: ');
}

/* ───────────────────────────── Befehle ───────────────────────────── */

const fmtBytes = (n) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(2)} GB`);

async function verify(file, passphrase, { list = false } = {}) {
  let files = 0;
  let bytes = 0;
  let manifest = null;
  await walkTar(tarStream(file, passphrase), async (e) => {
    if (list) console.log(`${e.type === 'dir' ? 'd' : e.type === 'file' ? '-' : '?'} ${String(e.size).padStart(12)}  ${e.name}`);
    if (e.type === 'file') {
      files++;
      bytes += e.size;
      if (e.name === 'tellr-backup.json' && e.size < 64 * 1024) {
        const parts = [];
        return { write: (b) => void parts.push(b), close: () => void (manifest = safeJson(Buffer.concat(parts).toString('utf8'))) };
      }
    }
    return null;
  });
  return { files, bytes, manifest };
}

function safeJson(s) {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

async function extract(file, passphrase, target, force) {
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  const root = fs.realpathSync(target);
  if (!force && fs.readdirSync(root).length) throw new UserError(`Zielverzeichnis ${root} ist nicht leer – leeres Verzeichnis angeben oder --force verwenden`);
  let files = 0;
  let bytes = 0;
  let manifest = null;
  const dirs = [];
  const skipped = [];

  /** Ziel-Pfad prüfen: muss (auch nach Auflösen von Symlinks der Elternordner) innerhalb des Zielverzeichnisses liegen */
  const resolveTarget = (rel) => {
    const full = path.join(root, rel);
    const parent = path.dirname(full);
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
    const realParent = fs.realpathSync(parent);
    if (realParent !== root && !realParent.startsWith(root + path.sep)) throw new UserError(`Pfad außerhalb des Zielverzeichnisses: ${rel}`);
    return path.join(realParent, path.basename(full));
  };

  await walkTar(tarStream(file, passphrase), async (e) => {
    if (e.name === 'tellr-backup.json' && e.type === 'file') {
      if (e.size > 64 * 1024) return null;
      const parts = [];
      return { write: (b) => void parts.push(b), close: () => void (manifest = safeJson(Buffer.concat(parts).toString('utf8'))) };
    }
    const rel0 = safeRel(e.name);
    if (!rel0 || (rel0 !== 'data' && !rel0.startsWith('data/'))) {
      skipped.push(e.name);
      return null;
    }
    if (rel0 === 'data') return null;
    const rel = rel0.slice('data/'.length);
    if (e.type === 'dir') {
      const full = resolveTarget(rel);
      fs.mkdirSync(full, { recursive: true, mode: 0o700 });
      dirs.push({ full, mode: (e.mode & 0o777) | 0o700, mtime: e.mtime });
      return null;
    }
    if (e.type !== 'file') {
      skipped.push(e.name);
      return null;
    }
    const full = resolveTarget(rel);
    // Alte SQLite-Nebendateien würden sonst auf die wiederhergestellte Datenbank angewendet
    if (/\.(db|sqlite|sqlite3)$/i.test(full)) for (const s of ['-wal', '-shm', '-journal']) fs.rmSync(full + s, { force: true });
    const fd = fs.openSync(full, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | (fs.constants.O_NOFOLLOW ?? 0), e.mode & 0o777 || 0o600);
    files++;
    bytes += e.size;
    return {
      write: (b) =>
        new Promise((resolve, reject) => {
          fs.write(fd, b, 0, b.length, null, (err) => (err ? reject(err) : resolve()));
        }),
      close: () => {
        fs.fchmodSync(fd, e.mode & 0o777 || 0o600);
        fs.closeSync(fd);
        if (e.mtime) fs.utimesSync(full, e.mtime, e.mtime);
      },
    };
  });
  // Verzeichnisrechte/-zeiten zum Schluss (Schreiben in die Verzeichnisse ist dann erledigt)
  for (const d of dirs.reverse()) {
    try {
      fs.chmodSync(d.full, d.mode);
      if (d.mtime) fs.utimesSync(d.full, d.mtime, d.mtime);
    } catch {
      /* egal */
    }
  }
  return { files, bytes, manifest, skipped, root };
}

function usage() {
  console.error(`Tellr-Sicherung wiederherstellen

  node restore-backup.mjs <sicherung.tar.gz.enc> <zielverzeichnis> [--force] [--skip-verify] [--passphrase-file <datei>]
  node restore-backup.mjs --verify <sicherung.tar.gz.enc>    nur prüfen (Passphrase, Unversehrtheit)
  node restore-backup.mjs --list <sicherung.tar.gz.enc>      Inhalt auflisten

Passphrase: TELLR_BACKUP_PASSPHRASE, --passphrase-file oder Eingabe im Terminal.
Das Zielverzeichnis wird das neue DATA_DIR von Tellr. Tellr vorher stoppen.`);
}

function describeManifest(m) {
  if (!m) return;
  console.log(`Sicherung von ${m.app ?? 'Tellr'} ${m.version ?? ''} (${m.host ?? '?'}), erstellt ${m.createdAt ?? '?'}`);
  if (m.appSecretIncluded === false) {
    console.log('HINWEIS: APP_SECRET kam aus der Umgebung und ist NICHT enthalten – beim Start dieselbe APP_SECRET setzen,');
    console.log('         sonst sind gespeicherte Zugangsdaten (Konten, Tokens) nicht mehr entschlüsselbar.');
  }
}

/** Entpacken hat begonnen – bei Fehlern ist das Zielverzeichnis unvollständig */
let extracting = false;

async function main() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    usage();
    process.exit(args.length ? 0 : 2);
  }
  const passphrase = await getPassphrase(args);
  if (!passphrase) throw new UserError('Leere Passphrase');
  const flag = (f) => {
    const i = args.indexOf(f);
    if (i >= 0) args.splice(i, 1);
    return i >= 0;
  };
  const listMode = flag('--list');
  const verifyMode = flag('--verify');
  const force = flag('--force');
  const skipVerify = flag('--skip-verify');
  const unknown = args.find((a) => a.startsWith('--'));
  if (unknown) throw new UserError(`Unbekannte Option ${unknown}`);
  const file = args[0];
  if (!file || !fs.existsSync(file)) throw new UserError(`Sicherungsdatei nicht gefunden: ${file ?? '(fehlt)'}`);

  if (listMode || verifyMode) {
    const r = await verify(file, passphrase, { list: listMode });
    describeManifest(r.manifest);
    console.log(`OK – Datei ist unversehrt: ${r.files} Dateien, ${fmtBytes(r.bytes)}`);
    return;
  }
  const target = args[1];
  if (!target) {
    usage();
    process.exit(2);
  }
  if (!force && fs.existsSync(target) && fs.readdirSync(target).length) {
    throw new UserError(`Zielverzeichnis ${path.resolve(target)} ist nicht leer – leeres Verzeichnis angeben oder --force verwenden`);
  }
  if (!skipVerify) {
    console.log('Prüfe die Sicherung …');
    await verify(file, passphrase);
  }
  console.log('Entpacke …');
  extracting = true;
  const r = await extract(file, passphrase, target, force);
  describeManifest(r.manifest);
  if (r.skipped.length) console.log(`Übersprungen (nicht unterstützt oder außerhalb von data/): ${r.skipped.slice(0, 20).join(', ')}${r.skipped.length > 20 ? ' …' : ''}`);
  console.log(`Fertig: ${r.files} Dateien (${fmtBytes(r.bytes)}) nach ${r.root} wiederhergestellt.`);
  console.log('Tellr mit DATA_DIR auf dieses Verzeichnis starten (Docker: Volume/Bind-Mount nach /data).');
}

main().catch((err) => {
  if (err instanceof UserError) console.error(`Fehler: ${err.message}`);
  else console.error('Fehler:', err);
  if (extracting) {
    console.error('Die Wiederherstellung ist NICHT vollständig – das Zielverzeichnis nicht verwenden.');
  }
  process.exit(1);
});
