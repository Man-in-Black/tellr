/**
 * Admin → KI-Server: zusätzliche KI-Server (nur Super-Admins – sie dürfen auch interne Adressen eintragen) und deren
 * Export/Import. Der Standard-Server wird weiter unter „Dienste & Anmeldung“ eingestellt.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiServerAdmin, AiServersAdminView, AiServerTestResult, ServicePrincipals } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { parseSection, sameOriginUrl, tryDecrypt, type ConfigSection } from '../../core/config-transfer.js';
import { decrypt } from '../../core/crypto.js';
import { AppError } from '../../core/errors.js';
import { assignmentExportFields, assignmentFields, importAssignment, principals } from '../../core/instance-access.js';
import { requireAdmin } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { createBackend } from './backends.js';
import { aiServers, assertAiUrl, MAX_AI_SERVERS, normalizeAiUrl, sameAiOrigin, serverAccess, type AiServerInputData } from './servers.js';

const backendSchema = z.enum(['ollama', 'openai']);

const inputSchema = z.object({
  name: z.string().trim().max(100).default(''),
  backend: backendSchema,
  baseUrl: z.string().trim().min(1).max(500),
  apiKey: z.string().max(2000).optional(),
  /** true = gespeicherten Schlüssel entfernen */
  clearApiKey: z.boolean().optional(),
  model: z.string().trim().max(200).default(''),
  enabled: z.boolean().default(true),
  ...assignmentFields,
});

function view(): AiServersAdminView {
  return {
    standard: { name: 'Standard', backend: config.ai.backend, baseUrl: config.ai.baseUrl, model: config.ai.model, enabled: config.ai.enabled },
    servers: aiServers.rows().map((r) => aiServers.admin(r)),
  };
}

export function aiServerRoutes(app: FastifyInstance) {
  app.get('/admin/servers', async (req): Promise<AiServersAdminView> => {
    requireAdmin(req);
    return view();
  });

  app.get('/admin/servers/principals', async (req): Promise<ServicePrincipals> => {
    requireAdmin(req);
    return principals(null);
  });

  app.post('/admin/servers', async (req): Promise<AiServerAdmin> => {
    requireAdmin(req);
    const b = parse(inputSchema, req.body);
    const r = aiServers.create(b, null);
    audit.log('ai.server_created', { req, details: { id: r.id, name: r.name, backend: r.backend, baseUrl: r.base_url, model: r.model, allUsers: !!r.all_users } });
    return aiServers.admin(r);
  });

  app.put<{ Params: { id: string } }>('/admin/servers/:id', async (req): Promise<AiServerAdmin> => {
    requireAdmin(req);
    const prev = aiServers.get(req.params.id);
    const b = parse(inputSchema, req.body);
    if (b.clearApiKey && !b.apiKey?.trim()) aiServers.clearKey(prev.id);
    const r = aiServers.update(prev.id, b, null);
    audit.log('ai.server_updated', {
      req,
      details: {
        id: r.id,
        name: r.name,
        backend: r.backend,
        baseUrl: r.base_url,
        model: r.model,
        enabled: !!r.enabled,
        allUsers: !!r.all_users,
        keyChanged: !!b.apiKey?.trim() || !!b.clearApiKey,
      },
    });
    return aiServers.admin(r);
  });

  app.delete<{ Params: { id: string } }>('/admin/servers/:id', async (req) => {
    requireAdmin(req);
    const r = aiServers.get(req.params.id);
    aiServers.remove(r.id);
    audit.log('ai.server_deleted', { req, details: { id: r.id, name: r.name, baseUrl: r.base_url } });
    return { ok: true };
  });

  /**
   * Verbindung prüfen und Modelle abrufen – gespeicherter Server oder noch nicht gespeicherte Werte. Der gespeicherte
   * Schlüssel geht nur an die gespeicherte Adresse; für eine andere Adresse muss er mitgeschickt werden.
   */
  app.post('/admin/servers/test', async (req): Promise<AiServerTestResult> => {
    requireAdmin(req);
    const b = parse(
      z.object({ id: z.string().max(100).optional(), backend: backendSchema, baseUrl: z.string().trim().min(1).max(500), apiKey: z.string().max(2000).optional() }),
      req.body,
    );
    const baseUrl = normalizeAiUrl(b.baseUrl);
    assertAiUrl(baseUrl);
    let apiKey = b.apiKey?.trim() ?? '';
    if (!apiKey && b.id) {
      const r = aiServers.get(b.id);
      if (r.api_key_enc && sameAiOrigin(baseUrl, r.base_url)) apiKey = decrypt(r.api_key_enc);
    }
    try {
      const models = await createBackend({ backend: b.backend, baseUrl, apiKey }).listModels();
      return {
        ok: true,
        models,
        message: models.length ? `Verbunden – ${models.length} Modell${models.length === 1 ? '' : 'e'} verfügbar` : 'Verbunden – aber keine Modelle gefunden',
      };
    } catch (err) {
      return { ok: false, message: err instanceof AppError ? err.message : `Nicht erreichbar: ${(err as Error).message}` };
    }
  });
}

/* ───────────────────────────── Export/Import ───────────────────────────── */

const exportSchema = z.object({
  id: z.string().max(100).optional(),
  name: z.string().max(100).default(''),
  backend: backendSchema,
  baseUrl: z.string().max(500),
  model: z.string().max(200).default(''),
  enabled: z.boolean().default(true),
  ...assignmentExportFields,
});

export const aiServerConfigSections: ConfigSection[] = [
  {
    id: 'ai.servers',
    label: 'KI-Assistent: weitere KI-Server',
    scope: 'system',
    order: 209,
    hasSecrets: true,
    export() {
      const rows = aiServers.rows();
      if (!rows.length) return undefined;
      const secrets: Record<string, string> = {};
      for (const r of rows) {
        const k = tryDecrypt(r.api_key_enc);
        if (k) secrets[r.id] = k;
      }
      return {
        data: {
          servers: rows.map((r) => ({
            id: r.id,
            name: r.name,
            backend: r.backend === 'openai' ? 'openai' : 'ollama',
            baseUrl: r.base_url,
            model: r.model,
            enabled: !!r.enabled,
            allUsers: !!r.all_users,
            ...serverAccess.exportNames(r.id),
          })),
        },
        secrets: Object.keys(secrets).length ? secrets : undefined,
      };
    },
    import(payload, ctx) {
      const v = parseSection(z.object({ servers: z.array(exportSchema).max(MAX_AI_SERVERS) }), payload.data, 'KI-Server');
      const sec = (payload.secrets && typeof payload.secrets === 'object' ? payload.secrets : {}) as Record<string, unknown>;
      let missing = 0;
      for (const s of v.servers) {
        const raw = s.id ? sec[s.id] : undefined;
        const apiKey = typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
        const a = importAssignment(s, (e, o) => ctx.userIdByEmail(e, o));
        missing += a.missing;
        const input: AiServerInputData = {
          name: s.name,
          backend: s.backend,
          baseUrl: s.baseUrl,
          apiKey,
          model: s.model,
          enabled: s.enabled,
          allUsers: s.allUsers,
          userIds: a.userIds,
          groupIds: a.groupIds,
        };
        try {
          const rows = aiServers.rows();
          const match = rows.find((r) => r.id === s.id) ?? rows.find((r) => sameAiOrigin(r.base_url, s.baseUrl) && r.backend === s.backend);
          if (match) {
            // Gespeicherten Schlüssel nie an eine andere Adresse binden (update prüft das ebenfalls)
            if (!apiKey && match.api_key_enc && !sameOriginUrl(normalizeAiUrl(s.baseUrl), match.base_url)) {
              ctx.warn(`KI-Server „${s.name || s.baseUrl}“: andere Adresse, ohne API-Schlüssel nicht übernommen (Export mit Passphrase)`);
              continue;
            }
            aiServers.update(match.id, input, null);
          } else {
            // ID behalten, damit die Zuordnung der Postfächer (Konto-Einstellung aiServer) weiter passt
            aiServers.create(input, null, s.id && !aiServers.row(s.id) ? s.id : undefined);
          }
        } catch (err) {
          ctx.warn(`KI-Server „${s.name || s.baseUrl}“ übersprungen – ${(err as Error).message}`);
        }
      }
      if (missing) ctx.warn(`KI-Server: ${missing} Zuweisung(en) übersprungen – Benutzer bzw. Gruppe hier nicht vorhanden`);
    },
  },
];
