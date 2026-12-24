/**
 * Zweite, öffentliche Adresse nur für Externe (PUBLIC_LINK_URL): sichere Links, Terminbuchung, Gast-Links zu Anrufen und
 * die Anmeldung von GASTKONTEN (Chat, Anrufe). So lässt sich PUBLIC_URL auf bestimmte Netze beschränken (Firewall,
 * Cloudflare …), ohne dass diese Funktionen ausfallen.
 *
 * Unter dieser Adresse gilt (server.ts, onRequest):
 * - öffentliche Routen nur mit `config.external`, angemeldete nur, soweit Gäste sie nutzen dürfen (guestAllow) – alles
 *   andere ist 404, neue Routen sind damit automatisch gesperrt
 * - Sitzungen zählen nur für Gastkonten, API-Tokens nie; die Anmeldung weist interne Konten wie unbekannte ab
 */
import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyContextConfig } from 'fastify';
import { config } from '../config.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    /** Öffentliche Route, die auch unter PUBLIC_LINK_URL erreichbar ist (nur zusammen mit `public`) */
    external?: boolean;
  }
}

/** Hostname ohne Port, Groß-/Kleinschreibung und abschließenden Punkt (alles davon erreicht denselben Server) */
function hostname(host: string): string {
  return host.trim().toLowerCase().replace(/:\d*$/, '').replace(/\.$/, '');
}

const linkHostname = config.linkUrl === config.publicUrl ? null : hostname(new URL(config.linkUrl).host);

/**
 * Kommt die Anfrage über die Adresse für Externe? Es genügt, wenn Host ODER X-Forwarded-Host darauf zeigt: Bewusst nicht
 * req.host – dort gewänne ein vom Client mitgeschickter X-Forwarded-Host (cloudflared reicht ihn durch) und die
 * Beschränkung ließe sich mit der internen Adresse umgehen. Der Host-Header selbst bestimmt, wohin der Proxy leitet.
 */
export function isExternalHost(headers: IncomingHttpHeaders): boolean {
  if (!linkHostname) return false;
  const forwarded = headers['x-forwarded-host'];
  return [headers.host ?? '', ...String(forwarded ?? '').split(',')].some((h) => hostname(h) === linkHostname);
}

/**
 * Gäste (per Einladung) dürfen nur Chat, Anrufe, Profil/Sicherheit und die nötigen Grundfunktionen nutzen –
 * kein Mail, Kalender, Kontakte, keine Konten, API-Tokens, Webhooks oder verbundenen Chat-Dienste.
 * Geprüft wird das Routenmuster, nie die rohe URL.
 */
export const guestAllow = (route: string): boolean =>
  /^\/api\/(app(\?|$)|auth\/|events|settings(\?|$)|uploads|users\/[^/]+\/avatar|notifications\/|profile(\?|$|\/(avatar|sessions|export))|chat\/(?!connections|categories|ext\/)|meet\/(?!meetings|admin|c\/[^/]+\/guest-link|lobby\/))/.test(route);

/**
 * API-Route über die Adresse für Externe erreichbar? Öffentliche Routen nur mit `external`, angemeldete nur, soweit für
 * Gäste erlaubt. Das optionale Gateway (src/gateway.ts) führt dieselbe Freigabe als eigene, feste Liste –
 * `npm run check:gateway` vergleicht beide.
 */
export function externalAllow(route: string, config?: FastifyContextConfig): boolean {
  if (config?.ownAuth) return false;
  return config?.public ? !!config.external : guestAllow(route);
}
