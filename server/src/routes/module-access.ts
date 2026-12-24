/** Admin → Module: aus welchen Netzen sind welche Module erreichbar? (core/module-access.ts) */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ModuleNetworksView } from '@tellr/shared';
import { audit } from '../core/audit.js';
import { AppError } from '../core/errors.js';
import { MAIL, moduleAllowed, networkAccess, networkAccessSchema, type NetworkAccess } from '../core/module-access.js';
import type { ModuleContext } from '../core/module.js';
import { users } from '../core/users.js';
import { requireAdmin } from './admin.js';
import { confirmSecondFactor } from './auth.js';
import { parse } from './util.js';

const HINTS: Record<string, string> = {
  [MAIL]: 'Mailbereich aller Konten; sperrt auch Mail-Werkzeuge, KI-Triage und Team-Posteingang',
  chat: 'auch verbundene Chat-Dienste; Gäste mit Einladungslink können weiter beitreten',
  meet: 'Gäste mit Link können weiter teilnehmen',
  booking: 'öffentliche Buchungsseiten bleiben erreichbar',
  secrets: 'verschickte Links bleiben abrufbar',
};

export async function moduleAccessRoutes(app: FastifyInstance, ctx: ModuleContext) {
  const modules = () => [
    { id: MAIL, name: 'E-Mail', accounts: false },
    ...ctx.registry.modules
      .filter((m) => m.networkRestrictable !== false)
      .map((m) => ({ id: m.id, name: m.name, accounts: !!m.accountTypes?.length }))
      .sort((a, b) => a.name.localeCompare(b.name, 'de')),
  ];

  const view = (req: FastifyRequest): ModuleNetworksView => {
    const data = networkAccess.get();
    return {
      networks: data.networks,
      modules: modules().map((m) => ({ id: m.id, name: m.name, networkIds: data.modules[m.id] ?? [], hint: HINTS[m.id] ?? (m.accounts ? 'auch verbundene Konten dieses Typs' : undefined) })),
      clientIp: req.ip,
      // Proxy davor, dem Tellr nicht vertraut: req.ip ist dann die Adresse des Proxys und die Sperre träfe alle gleich
      proxyUntrusted: !!req.headers['x-forwarded-for'] && (req.ips?.length ?? 1) <= 1,
      twoFactorEnabled: users.totp(req.user.id).enabled,
    };
  };

  app.get('/api/admin/module-networks', async (req) => {
    requireAdmin(req);
    return view(req);
  });

  /** Netze und Zuordnungen ersetzen – nur mit Browser-Anmeldung und Code aus der Authenticator-App */
  app.put('/api/admin/module-networks', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireAdmin(req);
    if (req.auth?.type !== 'session') throw new AppError(403, 'session_required', 'Nur mit Browser-Anmeldung möglich');
    const body = parse(networkAccessSchema.extend({ code: z.string().max(40).default(''), force: z.boolean().default(false) }), req.body);
    const before = networkAccess.get();
    const known = new Set(modules().map((m) => m.id));
    // Zuordnungen gerade abgeschalteter Module behalten – sonst wären sie nach dem Einschalten offen
    const kept = Object.entries(before.modules).filter(([id]) => !known.has(id));
    const next: NetworkAccess = networkAccess.normalize({
      networks: body.networks,
      modules: Object.fromEntries([...Object.entries(body.modules).filter(([id]) => known.has(id)), ...kept]),
    });
    // Vor dem Code prüfen: Ein Code gilt nur einmal, nach der Rückfrage soll derselbe noch passen
    const locked = modules().filter((m) => moduleAllowed(m.id, req.ip) && networkAccess.blocks(next, m.id, req.ip));
    if (locked.length && !body.force) {
      throw new AppError(409, 'own_ip_excluded', `Von deiner aktuellen Adresse ${req.ip} aus wären danach gesperrt: ${locked.map((m) => m.name).join(', ')}`);
    }
    confirmSecondFactor(req, body.code, 'module_networks');
    networkAccess.set(next);
    const names = new Map(next.networks.map((n) => [n.id, n.name]));
    audit.log('admin.module_networks', {
      req,
      details: {
        networks: next.networks.map((n) => `${n.name}: ${n.entries.join(', ')}`),
        modules: Object.entries(next.modules).map(([id, ids]) => `${id}: ${ids.map((n) => names.get(n)).join(', ')}`),
        opened: Object.keys(before.modules).filter((id) => !next.modules[id]),
      },
    });
    return view(req);
  });
}
