/**
 * Verschlüsselung der sicheren Links im Browser (WebCrypto): AES-256-GCM mit einem zufälligen Schlüssel, der nur im
 * Fragment des Links steht. Mit Passphrase wird der eigentliche Schlüssel aus beiden abgeleitet:
 * SHA-256(Zufallsschlüssel ‖ PBKDF2-SHA256(Passphrase, Salz, 310 000 Runden)).
 */

const ITERATIONS = 310_000;
const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64url(v: string): Uint8Array<ArrayBuffer> {
  const s = atob(v.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((v.length + 3) % 4));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

async function deriveKey(raw: Uint8Array<ArrayBuffer>, passphrase: string | null, salt: Uint8Array<ArrayBuffer> | null): Promise<CryptoKey> {
  let material: Uint8Array<ArrayBuffer> = raw;
  if (passphrase && salt) {
    const base = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveBits']);
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, base, 256));
    const both = new Uint8Array(raw.length + bits.length);
    both.set(raw);
    both.set(bits, raw.length);
    material = new Uint8Array(await crypto.subtle.digest('SHA-256', both));
  }
  return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

/** Text verschlüsseln: Chiffrat, Nonce und Salz für den Server, Schlüssel für das Fragment des Links */
export async function encryptSecret(text: string, passphrase: string | null) {
  const raw = random(32);
  const iv = random(12);
  const salt = passphrase ? random(16) : null;
  const key = await deriveKey(raw, passphrase, salt);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(text)));
  return { ciphertext: b64url(ct), iv: b64url(iv), salt: salt ? b64url(salt) : null, key: b64url(raw) };
}

/** Entschlüsseln (wirft bei falschem Schlüssel bzw. falscher Passphrase) */
export async function decryptSecret(p: { ciphertext: string; iv: string; salt: string | null }, keyB64: string, passphrase: string | null): Promise<string> {
  const key = await deriveKey(fromB64url(keyB64), passphrase, p.salt ? fromB64url(p.salt) : null);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64url(p.iv) }, key, fromB64url(p.ciphertext));
  return dec.decode(pt);
}
