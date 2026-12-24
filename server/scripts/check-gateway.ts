/**
 * Vergleicht die feste Freigabeliste des Gateways (src/gateway.ts) mit dem, was Tellr unter PUBLIC_LINK_URL erlaubt
 * (core/external-host.ts). Läuft in der CI: Neue Gast-Routen müssen bewusst in beiden Listen stehen.
 *   npm run check:gateway
 * Startet Tellr dafür ohne Port und mit leerem, temporärem Datenverzeichnis.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { allowed, ROUTES } from '../src/gateway.js';

/** In Tellr für Gäste erlaubt, im Gateway bewusst nicht */
const NOT_IN_GATEWAY = new Set([
  'POST /api/auth/sso/link', // SSO-Verknüpfung gibt es für Gastkonten nicht
]);

async function main(): Promise<string[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tellr-gateway-'));
  process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));
  // Unabhängig von der Umgebung des Aufrufers: alle Module, nichts von außen
  for (const k of ['PUBLIC_LINK_URL', 'PUBLIC_URL', 'TRUST_PROXY', 'GATEWAY_NET', 'TELLR_MODULES', 'TELLR_DISABLED_MODULES', 'MEILI_URL']) delete process.env[k];
  Object.assign(process.env, { DATA_DIR: dir, LOG_LEVEL: 'error', NODE_ENV: 'production', AI_ENABLED: 'false', SEARCH_ENABLED: 'false' });

  const { buildServer } = await import('../src/server.js');
  const { externalAllow } = await import('../src/core/external-host.js');
  const errors: string[] = [];
  const open = new Set<string>();
  const closed: { key: string; method: string; url: string }[] = [];
  await buildServer(({ method, url, config }) => {
    if (method === 'HEAD' || method === 'OPTIONS' || !/^\/api(\/|$)/.test(url)) return;
    const key = `${method} ${url}`;
    if (externalAllow(url, config) && !NOT_IN_GATEWAY.has(key)) open.add(key);
    else closed.push({ key, method, url });
  });
  if (open.size < 50 || closed.length < 200) errors.push(`Routenliste unvollständig (${open.size} offen, ${closed.length} gesperrt)`);

  // LiveKit: Tellr hat eine Platzhalter-Route und prüft den Rest selbst, das Gateway nennt die Pfade einzeln
  const listed = new Set(Object.entries(ROUTES).flatMap(([m, list]) => list.map((r) => `${m} ${r.startsWith('/api/meet/lk/') ? '/api/meet/lk/*' : r}`)));
  for (const key of open) if (!listed.has(key)) errors.push(`fehlt im Gateway: ${key}`);
  for (const key of listed) if (!open.has(key)) errors.push(`im Gateway frei, in Tellr nicht: ${key}`);

  // Gegenprobe: Kein Platzhalter im Gateway darf eine gesperrte Route mit erfassen
  for (const { key, method, url } of closed) {
    const sample = url.replace(/:[A-Za-z]+/g, 'x1').replace(/\*/g, 'x1');
    if (allowed(method, sample)) errors.push(`gesperrte Route kommt durch das Gateway: ${key}`);
  }
  // Schreibweisen, mit denen sich Pfadregeln umgehen ließen
  for (const p of ['/%61pi/mail', '/API/users', '//api/users', '/x/../api/users', '/x/%2e%2e/api/users', '/./api/users', '/x%2f..%2fapi/users', '/api\\users', '/api/chat/files/..%2f..%2fusers', '/api/%75sers', '/api', '/api/', '/api/docs', '/api/health', '/api/chat/files/', '/api;x/users', '/%zz', 'http://tellr/api/users', '*', ''])
    if (allowed('GET', p)) errors.push(`Schreibweise kommt durch das Gateway: ${p}`);
  for (const p of ['/', '/s/abc', '/book/abc', '/join/abc', '/invite/abc', '/chat', '/assets/index-x_1.js', '/sw.js', '/api/app'])
    if (!allowed('GET', p) || !allowed('HEAD', p)) errors.push(`zu Unrecht gesperrt: ${p}`);
  for (const m of ['POST', 'PUT', 'DELETE', 'OPTIONS', 'TRACE', 'CONNECT']) if (allowed(m, '/s/abc')) errors.push(`Methode kommt durch das Gateway: ${m}`);
  if (!errors.length) console.log(`Gateway stimmt mit Tellr überein: ${open.size} Routen offen, ${closed.length} gesperrt`);
  return errors;
}

main().then(
  (errors) => {
    for (const e of errors) console.error(`FEHLER ${e}`);
    process.exit(errors.length ? 1 : 0);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
