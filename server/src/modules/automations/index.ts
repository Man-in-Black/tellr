/**
 * Automationen („Wenn → Dann“) je Benutzer:
 *  - Auslöser: neue Mail im Posteingang (Konto, Absender, Betreff), verpasster Anruf (3CX; optional nur mit offenen
 *    Vorgängen des Anrufers) und neues Monitoring-Problem (Checkmk; optional nur einer Firma, nur CRIT)
 *  - Aktionen: Tellr-Aufgabe, Benachrichtigung, Webhook – dazu Aktionen anderer Module über den Hook
 *    `automationActions` (Chat-Nachricht, Zammad-Ticket)
 *
 * Alles läuft mit den Rechten des Regel-Besitzers, nacheinander je Benutzer und mit Obergrenze je Regel und Stunde,
 * damit eine Mailflut keine Ticketflut auslöst. Jeder Lauf landet im Protokoll der Regel.
 *
 * Regeln gesperrter Benutzer und Gäste ruhen. Webhook-Aktionen gelten wie die Webhooks im Profil: Anlegen, neues Ziel
 * und Wiedereinschalten nur mit aktuellem Passwort; wird der Zugang entzogen, schaltet das diese Regeln ab.
 *
 * Abschalten: TELLR_DISABLED_MODULES=automations
 */
import { z } from 'zod';
import {
  AUTOMATION_MAX_ACTIONS,
  AUTOMATION_MAX_RULES,
  type AutomationAction,
  type AutomationRule,
  type AutomationRun,
  type AutomationTrigger,
  type CheckmkProblem,
  type ThreeCxIncomingCall,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { uuid } from '../../core/crypto.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import type { AutomationActionRunner, AutomationEvent } from '../../core/hooks.js';
import { moduleAllowed } from '../../core/module-access.js';
import { defineModule, type ModuleContext } from '../../core/module.js';
import { safeFetch } from '../../core/safe-fetch.js';
import { resolveSubject, runTimeline } from '../../core/timeline.js';
import { getDb } from '../../core/db.js';
import { confirmCurrentPassword } from '../../core/users.js';
import { outboundRevokers } from '../../core/webhooks.js';
import { parse } from '../../routes/util.js';
import { collectProblems } from '../checkmk/problems.js';
import { pushStore } from '../notifications/push.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
/** Höchstens so viele Läufe je Regel und Stunde */
const MAX_RUNS_PER_HOUR = 20;
const KEEP_RUNS = 30;
const MONITOR_INTERVAL = 2 * 60_000;

const migrations = [
  {
    id: 'automations-001',
    sql: `
      CREATE TABLE automation_rules (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        trigger_kind TEXT NOT NULL,
        trigger_json TEXT NOT NULL,
        actions_json TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        last_run_at TEXT,
        last_ok INTEGER,
        last_result TEXT,
        run_count INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX automation_rules_trigger ON automation_rules(trigger_kind, enabled);
      CREATE TABLE automation_runs (
        rule_id TEXT NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
        at TEXT NOT NULL DEFAULT (${NOW}),
        ok INTEGER NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX automation_runs_rule ON automation_runs(rule_id, at);
    `,
  },
];

interface RuleRow {
  id: string;
  user_id: string;
  name: string;
  enabled: number;
  trigger_kind: string;
  trigger_json: string;
  actions_json: string;
  created_at: string;
  last_run_at: string | null;
  last_ok: number | null;
  last_result: string | null;
  run_count: number;
}

/* ───────────────────────────── Eingaben ───────────────────────────── */

const text = (max: number) => z.string().trim().max(max);

const triggerSchema = z.object({
  kind: z.enum(['mail', 'call_missed', 'monitoring']),
  accountId: z.string().max(200).nullish(),
  from: text(200).optional(),
  subject: text(300).optional(),
  number: text(50).optional(),
  withOpenCase: z.boolean().optional(),
  domain: text(253).nullish(),
  severity: z.enum(['crit', 'all']).optional(),
});

const actionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('task'), title: text(300).min(1), due: z.enum(['none', 'today', 'tomorrow']).default('today'), importance: z.enum(['normal', 'high']).default('normal') }),
  z.object({ kind: z.literal('chat'), conversationId: z.string().min(1).max(200), text: text(2000).min(1) }),
  z.object({ kind: z.literal('notify'), title: text(200).min(1) }),
  z.object({ kind: z.literal('zammad'), instanceId: z.string().max(100).nullish(), groupId: z.number().int().positive(), title: text(250).min(1), customer: text(254).min(1) }),
  z.object({ kind: z.literal('webhook'), url: z.string().trim().url().max(2000).refine((u) => /^https:\/\//i.test(u), 'Webhooks nur über https://') }),
]);

const ruleSchema = z.object({
  name: text(120).min(1, 'Bitte einen Namen angeben'),
  enabled: z.boolean().default(true),
  trigger: triggerSchema,
  actions: z.array(actionSchema).min(1, 'Mindestens eine Aktion').max(AUTOMATION_MAX_ACTIONS),
});

/** password: aktuelles Passwort, nötig für neue oder wieder eingeschaltete Webhook-Aktionen */
const ruleInputSchema = ruleSchema.extend({ password: z.string().max(1024).optional() });

/** Protokoll von Monitoring-Regeln nennt Hosts – nicht zeigen, wenn das Monitoring aus diesem Netz gesperrt ist */
const monitoringHidden = (kind: string) => kind === 'monitoring' && !moduleAllowed('checkmk');
const HIDDEN_RUN = 'Monitoring ist aus deinem Netz nicht erreichbar';

function toRule(r: RuleRow): AutomationRule {
  return {
    id: r.id,
    name: r.name,
    enabled: !!r.enabled,
    trigger: JSON.parse(r.trigger_json) as AutomationTrigger,
    actions: JSON.parse(r.actions_json) as AutomationAction[],
    createdAt: r.created_at,
    lastRunAt: r.last_run_at,
    lastOk: r.last_ok === null ? null : !!r.last_ok,
    lastResult: monitoringHidden(r.trigger_kind) ? null : r.last_result,
    runCount: r.run_count,
  };
}

/* ───────────────────────────── Bedingungen ───────────────────────────── */

const includesAny = (value: string, pattern: string | undefined) => {
  const terms = (pattern ?? '')
    .split('|')
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  return !terms.length || terms.some((t) => value.toLowerCase().includes(t));
};

const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

const CRIT_STATES = new Set(['crit', 'down', 'unreachable', 'unknown']);

/* ───────────────────────────── Modul ───────────────────────────── */

let ctxRef: ModuleContext | null = null;
/** Läufe je Regel in der letzten Stunde (Zeitstempel) */
const recentRuns = new Map<string, number[]>();
/** Ausführung je Benutzer nacheinander */
const queues = new Map<string, Promise<void>>();
/** Bereits gemeldete Monitoring-Probleme je Benutzer (erste Abfrage füllt nur auf) */
const seenProblems = new Map<string, Set<string>>();
/** Verpasste Anrufe nur einmal auslösen */
const seenCalls = new Map<string, number>();

/** Regeln nur aktiver Benutzer – gesperrte und Gäste (auch herabgestufte) haben keinen Zugang mehr */
const ACTIVE_RULES = 'SELECT r.* FROM automation_rules r JOIN users u ON u.id = r.user_id AND u.disabled = 0 AND u.is_guest = 0';

function rulesFor(kind: AutomationTrigger['kind'], userId?: string): RuleRow[] {
  const db = ctxRef!.db;
  return (
    userId
      ? db.prepare(`${ACTIVE_RULES} WHERE r.trigger_kind = ? AND r.enabled = 1 AND r.user_id = ?`).all(kind, userId)
      : db.prepare(`${ACTIVE_RULES} WHERE r.trigger_kind = ? AND r.enabled = 1`).all(kind)
  ) as RuleRow[];
}

const webhookUrls = (actions: AutomationAction[]) => actions.flatMap((a) => (a.kind === 'webhook' ? [a.url] : []));

/** Regeln mit Webhook-Aktion abschalten (Entzug des Zugangs, siehe outboundRevokers) */
function disableWebhookRules(userId: string): number {
  if (!getDb().prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'automation_rules'`).get()) return 0;
  return getDb()
    .prepare(
      `UPDATE automation_rules SET enabled = 0 WHERE user_id = ? AND enabled = 1
       AND EXISTS (SELECT 1 FROM json_each(actions_json) a WHERE json_extract(a.value, '$.kind') = 'webhook')`,
    )
    .run(userId).changes;
}
// Schon beim Laden: auch bei abgeschaltetem Modul – sonst liefen die Regeln nach dem Wiedereinschalten weiter
outboundRevokers.push(disableWebhookRules);

function withinLimit(ruleId: string): boolean {
  const now = Date.now();
  const list = (recentRuns.get(ruleId) ?? []).filter((t) => now - t < 3_600_000);
  if (list.length >= MAX_RUNS_PER_HOUR) {
    recentRuns.set(ruleId, list);
    return false;
  }
  list.push(now);
  recentRuns.set(ruleId, list);
  return true;
}

function record(ruleId: string, ok: boolean, subject: string, result: string) {
  const db = ctxRef!.db;
  db.transaction(() => {
    db.prepare(`UPDATE automation_rules SET last_run_at = ${NOW}, last_ok = ?, last_result = ?, run_count = run_count + 1 WHERE id = ?`).run(ok ? 1 : 0, result.slice(0, 500), ruleId);
    db.prepare('INSERT INTO automation_runs (rule_id, ok, subject, result) VALUES (?, ?, ?, ?)').run(ruleId, ok ? 1 : 0, subject.slice(0, 300), result.slice(0, 1000));
    db.prepare(`DELETE FROM automation_runs WHERE rule_id = @r AND rowid NOT IN (SELECT rowid FROM automation_runs WHERE rule_id = @r ORDER BY at DESC LIMIT @n)`).run({ r: ruleId, n: KEEP_RUNS });
  })();
}

const render = (template: string, data: Record<string, string>) => template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => data[k] ?? '');

/** Eingebaute Aktionen: Aufgabe, Benachrichtigung, Webhook */
function builtinActions(ctx: ModuleContext): AutomationActionRunner[] {
  return [
    {
      kind: 'task',
      available: (userId) => ctx.hooks.taskSources.some((s) => s.id === 'tellr' && s.available(userId)),
      async run(userId, action, { render: r }) {
        if (action.kind !== 'task') throw new BadRequestError('Falsche Aktion');
        const src = ctx.hooks.taskSources.find((s) => s.id === 'tellr' && s.available(userId));
        if (!src) throw new AppError(409, 'tasks_unavailable', 'Tellr-Aufgaben sind nicht verfügbar');
        const p = src.provider(userId);
        const lists = await p.listTaskLists();
        const list = lists.find((l) => l.isDefault) ?? lists[0];
        if (!list) throw new AppError(409, 'tasks_unavailable', 'Keine Aufgabenliste vorhanden');
        const due = action.due === 'none' ? null : new Date(Date.now() + (action.due === 'tomorrow' ? 86_400_000 : 0)).toISOString().slice(0, 10);
        const title = r(action.title).slice(0, 300) || 'Automation';
        await p.createTask(list.id, { title, due, importance: action.importance === 'high' ? 'high' : 'normal' });
        return `Aufgabe „${title.slice(0, 80)}“ angelegt`;
      },
    },
    {
      kind: 'notify',
      available: () => true,
      async run(userId, action, { render: r }) {
        if (action.kind !== 'notify') throw new BadRequestError('Falsche Aktion');
        const title = r(action.title).slice(0, 200) || 'Automation';
        if (!ctx.registry.modules.some((m) => m.id === 'notifications') || !pushStore.hasSubscriptions(userId)) {
          return 'Keine Push-Benachrichtigung eingerichtet – nichts gesendet';
        }
        await pushStore.send(userId, { title, body: 'Tellr-Automation', url: '/settings/automations', tag: `automation-${Date.now()}` });
        return 'Benachrichtigung gesendet';
      },
    },
    {
      kind: 'webhook',
      available: () => true,
      async run(_userId, action, { event }) {
        if (action.kind !== 'webhook') throw new BadRequestError('Falsche Aktion');
        // Keine internen Ziele (SSRF-Schutz), keine Weiterleitungen
        const res = await safeFetch(action.url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'User-Agent': 'Tellr-Automation' },
          body: JSON.stringify({ trigger: event.trigger, subject: event.subject, data: event.data, at: new Date().toISOString() }),
          redirect: 'manual',
          signal: AbortSignal.timeout(15_000),
          maxBytes: 64 * 1024,
        });
        if (!res.ok) throw new AppError(502, 'webhook_failed', `Webhook antwortet mit ${res.status}`);
        return `Webhook aufgerufen (${res.status})`;
      },
    },
  ];
}

/**
 * Alle Aktionen einer Regel nacheinander; Ergebnis ins Protokoll. Vor jeder Aktion wird geprüft, ob die Regel noch
 * gilt (Besitzer aktiv, Regel vorhanden und unverändert, beim echten Auslöser auch eingeschaltet) – eingereihte Läufe
 * enden so mit dem Entzug des Zugangs.
 */
async function execute(rule: RuleRow, event: AutomationEvent, opts: { test?: boolean } = {}): Promise<{ ok: boolean; result: string }> {
  const ctx = ctxRef!;
  const actions = JSON.parse(rule.actions_json) as AutomationAction[];
  const results: string[] = [];
  let ok = true;
  const stillValid = () => {
    const r = ctx.db.prepare(`${ACTIVE_RULES} WHERE r.id = ?`).get(rule.id) as RuleRow | undefined;
    return !!r && r.actions_json === rule.actions_json && (!!opts.test || !!r.enabled);
  };
  for (const a of actions) {
    if (!stillValid()) {
      if (!results.length) return { ok: false, result: 'Regel ist nicht mehr aktiv' };
      ok = false;
      results.push('Abgebrochen – Regel ist nicht mehr aktiv');
      break;
    }
    const runner = ctx.hooks.automationActions.find((r) => r.kind === a.kind);
    try {
      if (!runner || !runner.available(rule.user_id)) throw new AppError(409, 'action_unavailable', `Aktion „${a.kind}“ ist nicht verfügbar`);
      results.push(await runner.run(rule.user_id, a, { event, render: (t) => render(t, event.data) }));
    } catch (err) {
      ok = false;
      results.push(err instanceof AppError ? err.message : 'Fehler bei der Ausführung');
      ctx.log.debug({ err, rule: rule.id, action: a.kind }, 'Automation: Aktion fehlgeschlagen');
    }
  }
  const result = results.join(' · ');
  record(rule.id, ok, event.subject, result);
  return { ok, result };
}

/** Regel einreihen (nacheinander je Benutzer, mit Obergrenze je Stunde) */
function fire(rule: RuleRow, event: AutomationEvent) {
  if (!withinLimit(rule.id)) {
    ctxRef?.log.info({ rule: rule.id }, 'Automation: Obergrenze je Stunde erreicht – Lauf übersprungen');
    return;
  }
  const prev = queues.get(rule.user_id) ?? Promise.resolve();
  const next = prev
    .then(() => execute(rule, event))
    .then(
      () => undefined,
      () => undefined,
    );
  queues.set(rule.user_id, next);
  void next.then(() => {
    if (queues.get(rule.user_id) === next) queues.delete(rule.user_id);
  });
}

/* ───────────── Auslöser: Mail ───────────── */

function onNewMail(ctx: ModuleContext): Parameters<ModuleContext['hooks']['newMail']['push']>[0] {
  return ({ userId, accountId, messages }) => {
    const rules = rulesFor('mail', userId);
    if (!rules.length) return;
    let account: { email?: string | null } | null = null;
    try {
      account = ctx.accounts.get(userId, accountId);
    } catch {
      /* Konto inzwischen entfernt */
    }
    for (const rule of rules) {
      const t = JSON.parse(rule.trigger_json) as AutomationTrigger;
      if (t.accountId && t.accountId !== accountId) continue;
      for (const m of messages) {
        const from = m.from?.address ?? '';
        if (!includesAny(from, t.from) || !includesAny(m.subject ?? '', t.subject)) continue;
        fire(rule, {
          trigger: 'mail',
          subject: m.subject || '(Kein Betreff)',
          data: {
            subject: m.subject ?? '',
            from,
            fromName: m.from?.name || from,
            preview: (m.preview ?? '').slice(0, 500),
            account: account?.email ?? '',
          },
        });
      }
    }
  };
}

/* ───────────── Auslöser: verpasster Anruf ───────────── */

async function hasOpenCase(ctx: ModuleContext, userId: string, number: string): Promise<boolean> {
  const u = ctx.db.prepare('SELECT id, email FROM users WHERE id = ?').get(userId) as { id: string; email: string } | undefined;
  if (!u) return false;
  const subject = await resolveSubject(ctx, u, { mode: 'person', emails: [], phones: [number] });
  const now = Date.now();
  const r = await runTimeline(ctx, userId, subject, {
    from: new Date(now - 365 * 86_400_000).toISOString(),
    to: new Date(now + 86_400_000).toISOString(),
    limit: 20,
    timeoutMs: 8000,
    sources: ctx.hooks.timelineSources.filter((s) => s.type === 'case').map((s) => s.id),
  });
  return r.items.some((i) => i.type === 'case' && i.open);
}

function onMissedCall(ctx: ModuleContext, userId: string, call: ThreeCxIncomingCall) {
  const rules = rulesFor('call_missed', userId);
  if (!rules.length || call.internal) return;
  const key = `${userId}|${call.key}`;
  const now = Date.now();
  for (const [k, t] of seenCalls) if (now - t > 3_600_000) seenCalls.delete(k);
  if (seenCalls.has(key)) return;
  seenCalls.set(key, now);
  void (async () => {
    let openCase: boolean | null = null;
    for (const rule of rules) {
      const t = JSON.parse(rule.trigger_json) as AutomationTrigger;
      if (t.number && !digits(call.number).includes(digits(t.number))) continue;
      if (t.withOpenCase) {
        if (!call.number) continue;
        openCase ??= await hasOpenCase(ctx, userId, call.number).catch(() => false);
        if (!openCase) continue;
      }
      const who = call.name ?? call.number ?? 'Unbekannt';
      fire(rule, {
        trigger: 'call_missed',
        subject: `Verpasster Anruf von ${who}`,
        data: { number: call.number ?? '', name: call.name ?? '', company: call.company ?? '', line: call.instanceName ?? '' },
      });
    }
  })();
}

/* ───────────── Auslöser: Monitoring ───────────── */

async function pollMonitoring(ctx: ModuleContext) {
  if (!ctx.registry.modules.some((m) => m.id === 'checkmk')) return;
  const rules = rulesFor('monitoring');
  const users = [...new Set(rules.map((r) => r.user_id))];
  for (const u of seenProblems.keys()) if (!users.includes(u)) seenProblems.delete(u);
  if (!users.length) return;
  for (const userId of users) {
    let problems: CheckmkProblem[];
    try {
      const r = await collectProblems(userId);
      // Ohne Antwort einer Site nichts als „neu“ werten (sonst käme nach einer Störung alles doppelt)
      if (r.errors.length) continue;
      problems = r.problems.filter((p) => !p.acknowledged && !p.downtime);
    } catch {
      continue;
    }
    const prev = seenProblems.get(userId);
    const current = new Set(problems.map((p) => `${p.key}|${p.state}`));
    seenProblems.set(userId, current);
    if (!prev) continue;
    const fresh = problems.filter((p) => !prev.has(`${p.key}|${p.state}`));
    if (!fresh.length) continue;
    for (const rule of rules.filter((r) => r.user_id === userId)) {
      const t = JSON.parse(rule.trigger_json) as AutomationTrigger;
      for (const p of fresh) {
        if ((t.severity ?? 'crit') === 'crit' && !CRIT_STATES.has(p.state)) continue;
        if (t.domain && !p.domains.includes(t.domain.toLowerCase())) continue;
        const state = p.state.toUpperCase();
        fire(rule, {
          trigger: 'monitoring',
          subject: `${state}: ${p.service ? `${p.host} – ${p.service}` : p.host}`,
          data: { host: p.host, service: p.service ?? '', state, output: p.output.slice(0, 1000), domain: p.domains[0] ?? '', url: p.url },
        });
      }
    }
  }
}

/** Beispielwerte für den Probelauf */
const SAMPLE: Record<AutomationTrigger['kind'], AutomationEvent> = {
  mail: { trigger: 'mail', subject: 'Probelauf: Drucker druckt nicht', data: { subject: 'Drucker druckt nicht', from: 'kunde@example.com', fromName: 'Erika Muster', preview: 'Hallo, unser Drucker …', account: '' } },
  call_missed: { trigger: 'call_missed', subject: 'Probelauf: Verpasster Anruf', data: { number: '+49 30 1234567', name: 'Erika Muster', company: 'Muster GmbH', line: '' } },
  monitoring: {
    trigger: 'monitoring',
    subject: 'Probelauf: CRIT srv01 – Disk C:',
    data: { host: 'srv01', service: 'Disk C:', state: 'CRIT', output: 'CRIT - 97% used', domain: 'example.com', url: 'https://monitoring.example.com' },
  },
};

export default defineModule({
  id: 'automations',
  name: 'Automationen',
  description: 'Wenn → Dann: bei neuen Mails, verpassten Anrufen oder Monitoring-Problemen Aufgaben, Chat-Nachrichten, Tickets …',
  features: ['automations'],
  migrations,

  init(ctx) {
    ctxRef = ctx;
    ctx.hooks.automationActions.push(...builtinActions(ctx));
    ctx.hooks.newMail.push(onNewMail(ctx));
    ctx.bus.internal.on('user.event', (userId, ev) => {
      if (ev.type === 'threecx.call' && ev.call.state === 'missed') onMissedCall(ctx, userId, ev.call);
    });
    setInterval(() => void pollMonitoring(ctx).catch((err) => ctx.log.debug({ err }, 'Automation: Monitoring-Abfrage fehlgeschlagen')), MONITOR_INTERVAL).unref();
    setTimeout(() => void pollMonitoring(ctx).catch(() => undefined), 20_000).unref();
  },

  routes(app, ctx) {
    const db = ctx.db;
    const own = (userId: string, id: string) => {
      const r = db.prepare('SELECT * FROM automation_rules WHERE id = ? AND user_id = ?').get(id, userId) as RuleRow | undefined;
      if (!r) throw new NotFoundError('Regel');
      return r;
    };
    /** Aktionen, die es (für diesen Benutzer) nicht gibt, gar nicht erst speichern */
    const check = (userId: string, b: z.infer<typeof ruleSchema>) => {
      for (const a of b.actions) {
        const runner = ctx.hooks.automationActions.find((r) => r.kind === a.kind);
        if (!runner || !runner.available(userId)) throw new BadRequestError(`Die Aktion „${a.kind}“ ist für dich nicht verfügbar`);
      }
      if (b.trigger.kind === 'monitoring' && !ctx.registry.modules.some((m) => m.id === 'checkmk')) throw new BadRequestError('Checkmk ist nicht verfügbar');
      if (b.trigger.kind === 'call_missed' && !ctx.registry.modules.some((m) => m.id === 'threecx')) throw new BadRequestError('Die Telefonanlage ist nicht angebunden');
      return { ...b.trigger, domain: b.trigger.domain?.toLowerCase() || null };
    };

    app.get('/', async (req): Promise<AutomationRule[]> =>
      (db.prepare('SELECT * FROM automation_rules WHERE user_id = ? ORDER BY created_at').all(req.user.id) as RuleRow[]).map(toRule),
    );

    /** Verfügbare Aktionen und Auslöser (für den Editor) */
    app.get('/capabilities', async (req) => ({
      actions: ctx.hooks.automationActions.filter((r) => r.available(req.user.id)).map((r) => r.kind),
      triggers: ['mail', ...(ctx.registry.modules.some((m) => m.id === 'threecx') ? ['call_missed'] : []), ...(ctx.registry.modules.some((m) => m.id === 'checkmk') ? ['monitoring'] : [])],
    }));

    app.post('/', async (req): Promise<AutomationRule> => {
      const { password, ...b } = parse(ruleInputSchema, req.body);
      const trigger = check(req.user.id, b);
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM automation_rules WHERE user_id = ?').get(req.user.id) as { n: number };
      if (n >= AUTOMATION_MAX_RULES) throw new BadRequestError(`Höchstens ${AUTOMATION_MAX_RULES} Regeln`);
      // Leitet Ereignisse dauerhaft nach außen – wie ein Webhook im Profil nur mit aktuellem Passwort
      if (webhookUrls(b.actions).length) await confirmCurrentPassword(req, password);
      const id = uuid();
      db.prepare('INSERT INTO automation_rules (id, user_id, name, enabled, trigger_kind, trigger_json, actions_json) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        id,
        req.user.id,
        b.name,
        b.enabled ? 1 : 0,
        trigger.kind,
        JSON.stringify(trigger),
        JSON.stringify(b.actions),
      );
      audit.log('automations.created', { req, details: { id, trigger: trigger.kind, actions: b.actions.map((a) => a.kind) } });
      return toRule(own(req.user.id, id));
    });

    app.put<{ Params: { id: string } }>('/:id', async (req): Promise<AutomationRule> => {
      const old = own(req.user.id, req.params.id);
      const { password, ...b } = parse(ruleInputSchema, req.body);
      const trigger = check(req.user.id, b);
      // Neues Ziel oder Wiedereinschalten (abgeschaltet wird auch beim Entzug des Zugangs) → Passwort bestätigen
      const urls = webhookUrls(b.actions);
      const known = new Set(webhookUrls(JSON.parse(old.actions_json) as AutomationAction[]));
      if (urls.some((u) => !known.has(u)) || (urls.length && b.enabled && !old.enabled)) await confirmCurrentPassword(req, password);
      db.prepare('UPDATE automation_rules SET name = ?, enabled = ?, trigger_kind = ?, trigger_json = ?, actions_json = ? WHERE id = ?').run(
        b.name,
        b.enabled ? 1 : 0,
        trigger.kind,
        JSON.stringify(trigger),
        JSON.stringify(b.actions),
        old.id,
      );
      audit.log('automations.updated', { req, details: { id: old.id, trigger: trigger.kind, actions: b.actions.map((a) => a.kind), enabled: b.enabled } });
      return toRule(own(req.user.id, old.id));
    });

    app.delete<{ Params: { id: string } }>('/:id', async (req) => {
      const old = own(req.user.id, req.params.id);
      db.prepare('DELETE FROM automation_rules WHERE id = ?').run(old.id);
      audit.log('automations.deleted', { req, details: { id: old.id } });
      return { ok: true };
    });

    app.get<{ Params: { id: string } }>('/:id/runs', async (req): Promise<AutomationRun[]> => {
      const r = own(req.user.id, req.params.id);
      const hidden = monitoringHidden(r.trigger_kind);
      return (db.prepare('SELECT at, ok, subject, result FROM automation_runs WHERE rule_id = ? ORDER BY at DESC').all(r.id) as { at: string; ok: number; subject: string; result: string }[]).map(
        (x) => ({ ...x, ok: !!x.ok, ...(hidden ? { subject: HIDDEN_RUN, result: '' } : {}) }),
      );
    });

    /** Probelauf mit Beispielwerten – führt die Aktionen wirklich aus */
    app.post<{ Params: { id: string } }>('/:id/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
      const r = own(req.user.id, req.params.id);
      return execute(r, SAMPLE[r.trigger_kind as AutomationTrigger['kind']] ?? SAMPLE.mail, { test: true });
    });
  },
});
