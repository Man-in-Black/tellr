/**
 * Client-IP der laufenden Anfrage eines angemeldeten Benutzers (für die Netz-Beschränkung, core/module-access.ts).
 *
 * Gilt vom Handler bis zum Ende der Antwort. Was danach weiterläuft (Warteschlangen, Verbindungen, Abfragetakte), ist
 * Hintergrundarbeit und nicht eingeschränkt. Bricht der Browser vorher ab, bleibt es bei der Einschränkung – sonst ließe
 * sich z. B. eine KI-Antwort mit gesperrten Inhalten erzeugen und später im Verlauf lesen.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyReply, FastifyRequest } from 'fastify';

const store = new AsyncLocalStorage<{ ip: string; done: boolean }>();

export function currentIp(): string | undefined {
  const s = store.getStore();
  return s && !s.done ? s.ip : undefined;
}

/** preHandler: nur für angemeldete Benutzer – öffentliche Routen (Buchung, Gäste, WOPI …) laufen ohne Einschränkung */
export function requestContext(req: FastifyRequest, reply: FastifyReply, done: () => void) {
  if (!req.user) return done();
  const s = { ip: req.ip, done: false };
  reply.raw.once('finish', () => (s.done = true));
  store.run(s, done);
}

/** fn wie eine Anfrage von dieser Adresse ausführen */
export const asClient = <T>(ip: string, fn: () => T): T => store.run({ ip, done: false }, fn);

/** fn losgelöst von der Anfrage ausführen (Hintergrundarbeit, interne Ereignisse) */
export const outsideRequest = <T>(fn: () => T): T => store.exit(fn);

/** Einschränkung der Anfrage über das Ende der Antwort hinaus behalten (vom Benutzer ausgelöste Aufträge) */
export function keepRestriction<T>(fn: () => T): T {
  const ip = currentIp();
  return ip === undefined ? fn() : asClient(ip, fn);
}
