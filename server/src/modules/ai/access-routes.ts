/**
 * Admin → KI-Modelle: Routen (nur Super-Admins) und Export/Import der Freigaben.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AiModelAccessView, AiModelInfo, AiUserModelRule } from '@tellr/shared';
import { config } from '../../config.js';
import { audit } from '../../core/audit.js';
import { type ConfigSection, parseSection, userTableSection } from '../../core/config-transfer.js';
import { users } from '../../core/users.js';
import { requireAdmin } from '../../routes/admin.js';
import { parse } from '../../routes/util.js';
import { AI_DEFAULT_SERVER } from '@tellr/shared';
import { serverById } from './servers.js';
import { modelAccess, parseRule } from './access.js';

const modelList = z.array(z.string().trim().min(1).max(200)).max(500);
const ruleSchema: z.ZodType<AiUserModelRule> = z.union([z.literal('inherit'), z.literal('all'), modelList]);

export function modelAccessRoutes(app: FastifyInstance) {
  app.get('/admin/model-access', async (req): Promise<AiModelAccessView> => {
    requireAdmin(req);
    let available: AiModelInfo[] = [];
    let error: string | undefined;
    if (config.ai.enabled) {
      try {
        available = (await serverById(AI_DEFAULT_SERVER)?.llm.listModels()) ?? [];
      } catch (err) {
        error = (err as Error).message;
      }
    }
    const rules = modelAccess.allRules();
    return {
      global: modelAccess.global(),
      users: users.adminList(null).map((u) => ({
        id: u.id,
        name: u.name,
        email: u.email,
        isAdmin: !!u.isAdmin,
        isGuest: !!u.isGuest,
        disabled: u.disabled,
        rule: rules.get(u.id) ?? 'inherit',
      })),
      available,
      defaultModel: config.ai.model,
      error,
    };
  });

  /** Globale Freigabe – null = alle Modelle */
  app.put('/admin/model-access/global', async (req) => {
    requireAdmin(req);
    const { models } = parse(z.object({ models: modelList.nullable() }), req.body);
    modelAccess.setGlobal(models);
    audit.log('ai.model_access_updated', { req, details: { scope: 'global', models } });
    return { global: modelAccess.global() };
  });

  /** Ausnahme für einen Benutzer – 'inherit' entfernt sie */
  app.put<{ Params: { id: string } }>('/admin/model-access/users/:id', async (req) => {
    requireAdmin(req);
    const { rule } = parse(z.object({ rule: ruleSchema }), req.body);
    users.require(req.params.id);
    modelAccess.setUserRule(req.params.id, rule);
    audit.log('ai.model_access_updated', { req, userId: req.params.id, details: { scope: 'user', rule } });
    return { rule: modelAccess.userRule(req.params.id) };
  });
}

/** Export/Import: globale Freigabe (System) und Ausnahmen je Benutzer (nur im Gesamt-Export der Administration) */
export const modelAccessConfigSections: ConfigSection[] = [
  {
    id: 'ai.model-access',
    label: 'KI-Assistent: freigegebene Modelle',
    scope: 'system',
    order: 210,
    export() {
      const global = modelAccess.global();
      return global ? { data: { models: global } } : undefined;
    },
    import(payload) {
      const v = parseSection(z.object({ models: modelList.nullable() }), payload.data, 'KI-Modelle');
      modelAccess.setGlobal(v.models);
    },
  },
  userTableSection({
    id: 'ai.model-access-user',
    label: 'KI-Assistent: freigegebene Modelle (Ausnahme)',
    order: 210,
    adminOnly: true,
    table: 'ai_model_access',
    conflict: ['user_id'],
    columns: ['rule_json', 'updated_at'],
    prepare(row) {
      const rule = typeof row.rule_json === 'string' ? parseRule(row.rule_json) : 'inherit';
      const valid = ruleSchema.safeParse(rule);
      if (rule === 'inherit' || !valid.success) return 'Ungültige KI-Modellfreigabe übersprungen';
      row.rule_json = JSON.stringify(valid.data);
      row.updated_at = new Date().toISOString();
    },
  }),
];
