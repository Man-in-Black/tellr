import type { FastifyInstance } from 'fastify';
import type { ServerEvent } from '@tellr/shared';
import { visibleEvent } from '../core/module-access.js';
import { isExternalHost } from '../core/external-host.js';
import type { ModuleContext } from '../core/module.js';
import { apiTokens } from '../core/tokens.js';
import { sessions, users } from '../core/users.js';

/** Abstand, in dem offene Verbindungen gegen Sitzung/Token und Sperre geprüft werden (eine indizierte Abfrage) */
const RECHECK_MS = 10_000;

/** Server-Sent Events: Echtzeit-Benachrichtigungen an den Browser. */
export async function eventRoutes(app: FastifyInstance, ctx: ModuleContext) {
  app.get('/api/events', async (req, reply) => {
    // Abmelden, Sitzung/Token widerrufen, Benutzer gesperrt oder gelöscht → Verbindung beenden
    const auth = req.auth;
    // Adresse für Externe: auch, wenn das Gastkonto inzwischen zum internen Konto hochgestuft wurde
    const external = isExternalHost(req.headers);
    const stillValid = () =>
      (auth.type === 'session' ? sessions.isActive(auth.sessionId) : apiTokens.isActive(auth.tokenId)) && (!external || !!users.row(req.user.id)?.is_guest);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const send = (e: ServerEvent) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    send({ type: 'hello', time: new Date().toISOString() });
    const unsubscribe = ctx.bus.subscribe(req.user.id, (e) => {
      const visible = visibleEvent(ctx, e, req.ip);
      if (visible) send(visible);
    });
    let ticks = 0;
    const timer = setInterval(() => {
      if (!stillValid()) {
        res.end();
        return;
      }
      // Ping alle 20 s hält Proxys und Browser bei der Stange
      if (++ticks % 2 === 0) send({ type: 'ping', time: new Date().toISOString() });
    }, RECHECK_MS);
    res.on('close', () => {
      clearInterval(timer);
      unsubscribe();
    });
  });
}
