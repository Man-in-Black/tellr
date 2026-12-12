/**
 * Öffentliche Schlüssel suchen:
 *  - Web Key Directory (WKD, draft-koch-openpgp-webkey-service): beim Mailanbieter des Empfängers, zuerst die
 *    „advanced“ Adresse (openpgpkey.<domain>), dann die direkte. Die Antwort ist der Schlüssel im Binärformat.
 *  - keys.openpgp.org (VKS-API, nur bestätigte Adressen) – nur auf ausdrücklichen Wunsch (Datenschutz: der Server
 *    erfährt, nach wem gesucht wird).
 * Abrufe über safeFetch (keine internen Ziele), kleine Antworten, kurze Zeitlimits; Fehlschläge werden kurz gemerkt.
 */
import crypto from 'node:crypto';
import * as openpgp from 'openpgp';
import { safeFetch } from '../../core/safe-fetch.js';
import { emailsOf, usable } from './store.js';

const MAX_BYTES = 512 * 1024;
const NEGATIVE_TTL = 60 * 60_000;
const misses = new Map<string, number>();

const ZB32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

/** z-base-32 (RFC 6189) – Kodierung des SHA-1 im WKD-Pfad */
function zbase32(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const b of buf) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += ZB32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ZB32[(value << (5 - bits)) & 31];
  return out;
}

export function wkdUrls(email: string): string[] {
  const at = email.lastIndexOf('@');
  const local = email.slice(0, at);
  const domain = email.slice(at + 1).toLowerCase();
  const hash = zbase32(crypto.createHash('sha1').update(local.toLowerCase()).digest());
  const l = encodeURIComponent(local);
  return [
    `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`,
    `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`,
  ];
}

async function fetchBytes(url: string, accept: string): Promise<Uint8Array | null> {
  try {
    const res = await safeFetch(url, { headers: { Accept: accept }, redirect: 'manual', signal: AbortSignal.timeout(8000), maxBytes: MAX_BYTES });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

/** Passt der Schlüssel zur Adresse und ist er nutzbar? */
async function accept(keys: openpgp.Key[], email: string): Promise<openpgp.Key | null> {
  for (const k of keys) {
    if (emailsOf(k).includes(email) && (await usable(k))) return k;
  }
  return null;
}

/** Schlüssel per WKD suchen (null = keiner gefunden) */
export async function lookupWkd(email: string): Promise<openpgp.Key | null> {
  const e = email.trim().toLowerCase();
  const key = `wkd:${e}`;
  const miss = misses.get(key);
  if (miss && Date.now() - miss < NEGATIVE_TTL) return null;
  for (const url of wkdUrls(e)) {
    const data = await fetchBytes(url, 'application/octet-stream');
    if (!data?.length) continue;
    try {
      const found = await accept(await openpgp.readKeys({ binaryKeys: data }), e);
      if (found) return found;
    } catch {
      /* keine gültigen Schlüssel → nächste Adresse */
    }
  }
  misses.set(key, Date.now());
  if (misses.size > 5000) misses.delete(misses.keys().next().value!);
  return null;
}

/** Schlüssel bei keys.openpgp.org suchen (nur auf Wunsch) */
export async function lookupKeyserver(email: string): Promise<openpgp.Key | null> {
  const e = email.trim().toLowerCase();
  const data = await fetchBytes(`https://keys.openpgp.org/vks/v1/by-email/${encodeURIComponent(e)}`, 'application/pgp-keys');
  if (!data?.length) return null;
  try {
    return await accept(await openpgp.readKeys({ armoredKeys: new TextDecoder().decode(data) }), e);
  } catch {
    return null;
  }
}
