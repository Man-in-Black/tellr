/**
 * Checkmk-Integration (Monitoring, https://checkmk.com):
 *  - Bereich „Monitoring“: aktuelle Probleme aller eingerichteten Sites, quittieren, Wartung einplanen
 *  - Hosts werden in Tellr Firmen (Domains) zugeordnet – über Ordner, Host-Labels, Host-Gruppen oder Host-Namen;
 *    Checkmk selbst bleibt unverändert
 *  - Probleme einer Firma auf der Firmenseite, im Zeitstrahl und auf der Anrufkarte (Quelle „Monitoring“)
 *
 * Die Administration legt Sites als Instanzen an und weist sie zu; jeder Benutzer hinterlegt je Instanz seinen
 * Checkmk-Benutzer mit Automation-Secret – es gelten seine Rechte in Checkmk (core/service-instances.ts).
 */
import { z } from 'zod';
import type { CheckmkCompanyStatus, CheckmkMapping, CheckmkMappingOptions, CheckmkProblemList, TimelineItem } from '@tellr/shared';
import { CHECKMK_STATE_LABELS } from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { BadRequestError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import { trimSlashes } from '../../core/text.js';
import type { TimelineSource } from '../../core/hooks.js';
import { parse } from '../../routes/util.js';
import { normalizeCompanyDomain } from '../companies/index.js';
import { forgetSnapshots } from './monitor.js';
import { collectProblems, companyStatus, mappingsFor, migrations, replaceMappings } from './problems.js';
import { checkmk } from './store.js';

const domainParam = z.object({ domain: z.string().min(1).max(253) });

const mappingInput = z.object({
  domain: z.string().min(1).max(253),
  mappings: z
    .array(
      z.object({
        instanceId: z.string().max(100),
        kind: z.enum(['folder', 'label', 'hostgroup', 'host']),
        value: z.string().trim().min(1).max(300),
      }),
    )
    .max(50),
});

const targetSchema = z.object({
  host: z.string().trim().min(1).max(300),
  service: z.string().trim().max(500).nullish(),
  comment: z.string().trim().max(1000).optional(),
});

const ackSchema = targetSchema.extend({ sticky: z.boolean().default(true) });
const downtimeSchema = targetSchema.extend({ minutes: z.number().int().min(5).max(60 * 24 * 30) });

function timelineSource(): TimelineSource {
  return {
    id: 'checkmk',
    label: 'Monitoring',
    type: 'alert',
    available(userId) {
      try {
        return checkmk.ready(userId);
      } catch {
        return false;
      }
    },
    /** Nur aktuelle Probleme der zugeordneten Hosts – auch bei einer Person (Firma aus ihrer Adresse) */
    async fetch(userId, q) {
      if (!q.companyDomain) return [];
      const status = await companyStatus(userId, q.companyDomain);
      if (!status.problems.length && status.errors.length) throw new BadRequestError(status.errors[0]!.error);
      return status.problems.map(
        (p): Omit<TimelineItem, 'source'> => ({
          id: p.key,
          type: 'alert',
          at: p.since ?? new Date().toISOString(),
          title: p.service ? `${p.host}: ${p.service}` : `${p.host} ist ${CHECKMK_STATE_LABELS[p.state]}`,
          subtitle: p.output.slice(0, 200) || null,
          open: true,
          badge: [CHECKMK_STATE_LABELS[p.state], p.acknowledged ? 'quittiert' : null, p.downtime ? 'Wartung' : null].filter(Boolean).join(' · '),
          link: `/monitoring?instance=${encodeURIComponent(p.instanceId)}&host=${encodeURIComponent(p.host)}`,
        }),
      );
    },
  };
}

export default defineModule({
  id: 'checkmk',
  name: 'Checkmk',
  description: 'Monitoring aus Checkmk: Probleme quittieren, Wartungen planen, Hosts den Firmen zuordnen',
  permissions: [{ kind: 'config', description: 'Checkmk-Sites anlegen und Benutzern/Gruppen zuweisen, Modul ein-/ausschalten, Verbindung testen' }],
  configSections: checkmk.configSections,
  migrations,
  /** Feature-Flag nur, wenn der Admin die Anbindung aktiviert hat */
  get features() {
    try {
      return checkmk.enabled() ? ['checkmk'] : [];
    } catch {
      return [];
    }
  },
  init(ctx) {
    checkmk.migrateLegacy();
    ctx.hooks.timelineSources.push(timelineSource());
  },

  routes(app) {
    checkmk.routes(app);

    /** Alle aktuellen Probleme (fresh=1: Zwischenspeicher umgehen) */
    app.get('/problems', async (req): Promise<CheckmkProblemList> => {
      const q = parse(z.object({ fresh: z.enum(['0', '1']).optional() }), req.query);
      return collectProblems(req.user.id, { fresh: q.fresh === '1' });
    });

    /** Unbehandelte Probleme (nicht quittiert, keine Wartung, kein WARN) – Zähler an der Navigation */
    app.get('/summary', async (req) => {
      if (!checkmk.ready(req.user.id)) return { unhandled: 0 };
      const r = await collectProblems(req.user.id);
      return { unhandled: r.problems.filter((p) => !p.acknowledged && !p.downtime && p.state !== 'warn').length };
    });

    app.get('/company', async (req): Promise<CheckmkCompanyStatus> => {
      const q = parse(domainParam, req.query);
      return companyStatus(req.user.id, normalizeCompanyDomain(q.domain));
    });

    /** Zuordnungen (alle bzw. einer Firma) für die Instanzen des Benutzers */
    app.get('/mappings', async (req): Promise<CheckmkMapping[]> => {
      const q = parse(z.object({ domain: z.string().max(253).optional() }), req.query);
      const ids = checkmk.clients(req.user.id).map((c) => c.instance.id);
      return mappingsFor(ids, q.domain ? normalizeCompanyDomain(q.domain) : undefined);
    });

    app.put('/mappings', async (req): Promise<CheckmkMapping[]> => {
      const b = parse(mappingInput, req.body);
      const domain = normalizeCompanyDomain(b.domain);
      for (const m of b.mappings) if (m.kind === 'label' && !/^[^:]+:.+$/.test(m.value)) throw new BadRequestError('Host-Label bitte als „Schlüssel:Wert“ angeben');
      replaceMappings(req.user.id, domain, b.mappings);
      audit.log('checkmk.mappings_updated', { req, details: { domain, count: b.mappings.length } });
      const ids = checkmk.clients(req.user.id).map((c) => c.instance.id);
      return mappingsFor(ids, domain);
    });

    /** Ordner und Host-Gruppen einer Instanz als Vorschläge (fehlen die Rechte dafür, bleiben die Listen leer) */
    app.get('/mapping-options', async (req): Promise<CheckmkMappingOptions> => {
      const o = checkmk.open(req.user.id, checkmk.instanceParam(req));
      const [folders, groups] = await Promise.allSettled([
        o.client.json<{ value?: { id?: string; extensions?: { path?: string } }[] }>('domain-types/folder_config/collections/all', { parent: '~', recursive: true, show_hosts: false }),
        o.client.json<{ value?: { id?: string }[] }>('domain-types/host_group_config/collections/all'),
      ]);
      const folderList =
        folders.status === 'fulfilled'
          ? (folders.value.value ?? [])
              .map((f) => trimSlashes(f.extensions?.path ?? (f.id ?? '').replace(/~/g, '/')))
              .filter(Boolean)
          : [];
      const groupList = groups.status === 'fulfilled' ? (groups.value.value ?? []).map((g) => g.id ?? '').filter(Boolean) : [];
      return { folders: [...new Set(folderList)].sort(), hostgroups: [...new Set(groupList)].sort() };
    });

    /** Problem quittieren (mit den Rechten des Benutzers in Checkmk) */
    app.post('/acknowledge', async (req) => {
      const b = parse(ackSchema, req.body);
      const o = checkmk.open(req.user.id, checkmk.instanceParam(req));
      const comment = b.comment || `Quittiert in Tellr von ${req.user.name}`;
      if (b.service) {
        await o.client.action('domain-types/acknowledge/collections/service', {
          acknowledge_type: 'service',
          host_name: b.host,
          service_description: b.service,
          sticky: b.sticky,
          persistent: false,
          notify: true,
          comment,
        });
      } else {
        await o.client.action('domain-types/acknowledge/collections/host', {
          acknowledge_type: 'host',
          host_name: b.host,
          sticky: b.sticky,
          persistent: false,
          notify: true,
          comment,
        });
      }
      forgetSnapshots(o.instance.id);
      audit.log('checkmk.acknowledged', { req, details: { instance: o.instance.id, host: b.host, service: b.service ?? null } });
      return { ok: true };
    });

    /** Wartung ab jetzt für die angegebene Dauer */
    app.post('/downtime', async (req) => {
      const b = parse(downtimeSchema, req.body);
      const o = checkmk.open(req.user.id, checkmk.instanceParam(req));
      const start = new Date();
      const end = new Date(start.getTime() + b.minutes * 60_000);
      const comment = b.comment || `Wartung aus Tellr von ${req.user.name}`;
      if (b.service) {
        await o.client.action('domain-types/downtime/collections/service', {
          downtime_type: 'service',
          host_name: b.host,
          service_descriptions: [b.service],
          start_time: start.toISOString(),
          end_time: end.toISOString(),
          comment,
        });
      } else {
        await o.client.action('domain-types/downtime/collections/host', {
          downtime_type: 'host',
          host_name: b.host,
          start_time: start.toISOString(),
          end_time: end.toISOString(),
          comment,
        });
      }
      forgetSnapshots(o.instance.id);
      audit.log('checkmk.downtime', { req, details: { instance: o.instance.id, host: b.host, service: b.service ?? null, minutes: b.minutes } });
      return { ok: true };
    });
  },
});
