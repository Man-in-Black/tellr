import { isDeepStrictEqual } from 'node:util';
import type { FastifyBaseLogger } from 'fastify';
import type { AccountInfo, AccountSettings, AccountStatus, Capability } from '@tellr/shared';
import { getDb } from './db.js';
import { decryptJson, encryptJson, uuid } from './crypto.js';
import { AppError, AuthError, NotFoundError, NotSupportedError } from './errors.js';
import type { AccountContext, AccountRecord, AccountSetupResult } from './module.js';
import { blockedError, MAIL, moduleAllowed } from './module-access.js';
import type { ProviderSet } from './providers.js';
import type { Registry } from './registry.js';
import type { EventBus } from './events.js';
import { outsideRequest } from './request-context.js';
import { loginIdentity } from './login-identity.js';

const PALETTE = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#db2777', '#4f46e5', '#059669'];

const DEFAULT_SETTINGS: AccountSettings = { includeInUnifiedInbox: true, notify: true };

/** Höchstgröße der Konto-Einstellungen (JSON nach dem Zusammenführen) – PATCH /api/accounts/:id nimmt beliebige Schlüssel an */
export const ACCOUNT_SETTINGS_MAX_BYTES = 64 * 1024;

interface AccountRow {
  id: string;
  user_id: string;
  type: string;
  name: string;
  email: string;
  color: string;
  config_json: string;
  settings_json: string;
  secrets_enc: string | null;
  enabled: number;
  status: AccountStatus;
  status_message: string | null;
  sort: number;
  login_identity: string | null;
}

function rowToRecord(r: AccountRow): AccountRecord {
  const config = JSON.parse(r.config_json || '{}');
  return {
    id: r.id,
    userId: r.user_id,
    type: r.type,
    name: r.name,
    email: r.email,
    color: r.color,
    config,
    settings: { ...DEFAULT_SETTINGS, ...JSON.parse(r.settings_json || '{}') },
    secrets: decryptJson(r.secrets_enc),
    enabled: !!r.enabled,
    status: r.status,
    statusMessage: r.status_message,
    sort: r.sort,
    loginProven: !!r.login_identity && r.login_identity === loginIdentity(r.type, config, r.email),
  };
}

type CapKey = keyof ProviderSet;

/**
 * Verwaltet Konten und hält pro Konto eine (gecachte) Provider-Instanz.
 * Provider werden in einen Proxy gehüllt, der Authentifizierungsfehler erkennt
 * und den Kontostatus automatisch auf "reauth" setzt.
 */
export class AccountService {
  private cache = new Map<string, ProviderSet>();

  constructor(
    private registry: Registry,
    private bus: EventBus,
    private log: FastifyBaseLogger,
  ) {}

  /* ───────────── Lesen ───────────── */

  list(userId: string): AccountRecord[] {
    const rows = getDb().prepare('SELECT * FROM accounts WHERE user_id = ? ORDER BY sort, created_at').all(userId) as AccountRow[];
    return rows.map(rowToRecord);
  }

  /**
   * Alle aktiven Konten – für Hintergrunddienste (Polling, IMAP IDLE, Erinnerungen, Suchindex). Konten gesperrter
   * Benutzer und von Gästen bleiben außen vor (deren Zugang ist entzogen bzw. Gäste dürfen keine Konten nutzen – z. B.
   * nach dem Herabstufen zum Gast); includeDisabledUsers nur zum Aufräumen von Verbindungen.
   */
  listAllEnabled(opts: { includeDisabledUsers?: boolean } = {}): AccountRecord[] {
    const rows = getDb()
      .prepare(
        opts.includeDisabledUsers
          ? 'SELECT * FROM accounts WHERE enabled = 1'
          : 'SELECT a.* FROM accounts a JOIN users u ON u.id = a.user_id WHERE a.enabled = 1 AND u.disabled = 0 AND u.is_guest = 0',
      )
      .all() as AccountRow[];
    return rows.map(rowToRecord);
  }

  findById(id: string): AccountRecord | undefined {
    const row = getDb().prepare('SELECT * FROM accounts WHERE id = ?').get(id) as AccountRow | undefined;
    return row ? rowToRecord(row) : undefined;
  }

  /** Ist das Modul hinter dem Konto aus dem Netz der laufenden Anfrage erreichbar? (core/module-access.ts) */
  allowed(acc: Pick<AccountRecord, 'type'>): boolean {
    return moduleAllowed(this.registry.accountTypeModule(acc.type));
  }

  get(userId: string, id: string): AccountRecord {
    const acc = this.owned(userId, id);
    if (!this.allowed(acc)) throw blockedError();
    return acc;
  }

  private owned(userId: string, id: string): AccountRecord {
    const acc = this.findById(id);
    if (!acc || acc.userId !== userId) throw new NotFoundError('Konto');
    return acc;
  }

  capabilities(acc: AccountRecord): Capability[] {
    const def = this.registry.getAccountType(acc.type);
    if (!def) return [];
    const caps = def.getCapabilities ? def.getCapabilities(acc) : def.capabilities;
    return moduleAllowed(MAIL) ? caps : caps.filter((c) => c !== 'mail');
  }

  toInfo(acc: AccountRecord): AccountInfo {
    return {
      id: acc.id,
      type: acc.type,
      name: acc.name,
      email: acc.email,
      color: acc.color,
      capabilities: this.capabilities(acc),
      enabled: acc.enabled,
      status: acc.status,
      statusMessage: acc.statusMessage,
      settings: acc.settings,
      config: acc.config,
      sort: acc.sort,
    };
  }

  /** Alle aktiven Konten eines Benutzers mit einer bestimmten Fähigkeit */
  withCapability(userId: string, cap: Capability): AccountRecord[] {
    return this.list(userId).filter((a) => a.enabled && this.allowed(a) && this.capabilities(a).includes(cap));
  }

  /* ───────────── Schreiben ───────────── */

  /**
   * opts (Konfigurationsimport): ID, Status und Reihenfolge übernehmen. loginProven: Die Anmeldung mit diesen Daten hat
   * gerade geklappt bzw. die Administration bürgt dafür – ohne Angabe gilt das Konto als nicht nachgewiesen.
   */
  create(
    userId: string,
    type: string,
    setup: AccountSetupResult,
    opts: { id?: string; enabled?: boolean; status?: AccountStatus; statusMessage?: string | null; sort?: number; loginProven?: boolean } = {},
  ): AccountRecord {
    const def = this.registry.getAccountType(type);
    if (!def) throw new AppError(400, 'unknown_type', `Unbekannter Kontotyp: ${type}`);
    const existing = this.list(userId);
    const id = opts.id ?? uuid();
    void this.invalidate(id); // übernommene ID: nie Verbindungen eines früheren Kontos weiterverwenden
    const color = setup.color ?? PALETTE[existing.length % PALETTE.length];
    getDb()
      .prepare(
        `INSERT INTO accounts (id, user_id, type, name, email, color, config_json, settings_json, secrets_enc, sort, enabled, status, status_message, login_identity)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        type,
        setup.name || setup.email,
        setup.email,
        color,
        JSON.stringify(setup.config ?? {}),
        JSON.stringify({ ...DEFAULT_SETTINGS, ...(setup.settings ?? {}) }),
        encryptJson(setup.secrets),
        opts.sort ?? existing.length,
        opts.enabled === false ? 0 : 1,
        opts.status ?? 'ok',
        opts.statusMessage ?? null,
        opts.loginProven ? loginIdentity(type, setup.config, setup.email) : null,
      );
    const acc = this.findById(id)!;
    outsideRequest(() => this.bus.internal.emit('account.created', acc));
    return acc;
  }

  /** Nach erfolgreicher Anmeldung (OAuth): bestehendes Konto (gleicher Typ + E-Mail) neu verbinden statt doppelt anlegen. */
  createOrReconnect(userId: string, type: string, setup: AccountSetupResult, accountId?: string): AccountRecord {
    const match = accountId
      ? this.get(userId, accountId)
      : this.list(userId).find((a) => a.type === type && a.email.toLowerCase() === setup.email.toLowerCase());
    if (!match) return this.create(userId, type, setup, { loginProven: true });
    this.update(userId, match.id, {
      config: { ...match.config, ...(setup.config ?? {}) },
      secrets: { ...match.secrets, ...setup.secrets },
      status: 'ok',
      statusMessage: null,
    });
    // Nachgewiesen ist die Identität, die der Anbieter gerade gemeldet hat – nicht die Adresse des bisherigen Kontos
    this.setLoginIdentity(match.id, loginIdentity(type, { ...match.config, ...(setup.config ?? {}) }, setup.email));
    return this.findById(match.id)!;
  }

  update(
    userId: string,
    id: string,
    patch: Partial<Pick<AccountRecord, 'name' | 'color' | 'enabled' | 'config' | 'secrets' | 'status' | 'statusMessage' | 'sort' | 'email'>> & {
      settings?: Partial<AccountSettings>;
    },
  ): AccountRecord {
    const acc = this.owned(userId, id);
    const next: AccountRecord = {
      ...acc,
      ...patch,
      settings: { ...acc.settings, ...(patch.settings ?? {}) },
    } as AccountRecord;
    if (patch.settings && Buffer.byteLength(JSON.stringify(next.settings)) > ACCOUNT_SETTINGS_MAX_BYTES) {
      throw new AppError(413, 'settings_too_large', `Konto-Einstellungen zu groß (höchstens ${ACCOUNT_SETTINGS_MAX_BYTES / 1024} KB)`);
    }
    getDb()
      .prepare(
        `UPDATE accounts SET name = ?, email = ?, color = ?, enabled = ?, config_json = ?, settings_json = ?, secrets_enc = ?,
         status = ?, status_message = ?, sort = ? WHERE id = ?`,
      )
      .run(
        next.name,
        next.email,
        next.color,
        next.enabled ? 1 : 0,
        JSON.stringify(next.config),
        JSON.stringify(next.settings),
        encryptJson(next.secrets),
        next.status,
        next.statusMessage ?? null,
        next.sort,
        id,
      );
    // Neue Zugangsdaten: Der bisherige Nachweis gilt nicht mehr, bis die Anmeldung damit klappt (setzt der Aufrufer bzw. der nächste Ordnerabruf)
    // – Änderungen an Anmeldename oder Server fallen schon beim Vergleich auf (rowToRecord)
    if (patch.secrets && !isDeepStrictEqual(patch.secrets, acc.secrets)) this.setLoginIdentity(id, null);
    const connectionRelevant = patch.config || patch.secrets || patch.enabled !== undefined || patch.settings?.sharedMailboxes;
    if (connectionRelevant) void this.invalidate(id);
    const updated = this.findById(id)!;
    outsideRequest(() => this.bus.internal.emit('account.updated', updated));
    return updated;
  }

  /** Anmeldung mit den Daten dieses Datensatzes hat geklappt (nur, wenn sie seither unverändert sind, gilt der Nachweis) */
  markLoginProven(acc: Pick<AccountRecord, 'id' | 'type' | 'config' | 'email'>) {
    this.setLoginIdentity(acc.id, loginIdentity(acc.type, acc.config, acc.email));
  }

  private setLoginIdentity(id: string, identity: string | null) {
    getDb().prepare('UPDATE accounts SET login_identity = ? WHERE id = ?').run(identity, id);
  }

  async delete(userId: string, id: string) {
    const acc = this.owned(userId, id);
    await this.invalidate(id);
    getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id);
    void this.invalidate(id); // während des Abmeldens neu entstandene Verbindungen
    outsideRequest(() => this.bus.internal.emit('account.deleted', acc));
  }

  reorder(userId: string, ids: string[]) {
    const stmt = getDb().prepare('UPDATE accounts SET sort = ? WHERE id = ? AND user_id = ?');
    getDb().transaction(() => ids.forEach((id, i) => stmt.run(i, id, userId)))();
  }

  setStatus(id: string, status: AccountStatus, message?: string | null) {
    const acc = this.findById(id);
    if (!acc || (acc.status === status && (acc.statusMessage ?? null) === (message ?? null))) return;
    getDb().prepare('UPDATE accounts SET status = ?, status_message = ? WHERE id = ?').run(status, message ?? null, id);
    this.bus.publish(acc.userId, { type: 'account.status', accountId: id, status, message: message ?? null });
  }

  /* ───────────── Provider ───────────── */

  async invalidate(id: string) {
    const set = this.cache.get(id);
    this.cache.delete(id);
    if (!set) return;
    for (const p of Object.values(set)) {
      try {
        await (p as { dispose?: () => Promise<void> })?.dispose?.();
      } catch (err) {
        this.log.warn({ err, accountId: id }, 'Provider dispose fehlgeschlagen');
      }
    }
  }

  /** Konto-Kontext für Module, die ein Konto außerhalb der Provider nutzen (z. B. Teams-Chat-Brücke) */
  contextFor(id: string): AccountContext {
    return this.context(id);
  }

  private context(id: string): AccountContext {
    const svc = this;
    return {
      get account() {
        const acc = svc.findById(id);
        if (!acc) throw new NotFoundError('Konto');
        return acc;
      },
      setSecrets(patch) {
        const acc = svc.findById(id);
        if (!acc) return;
        getDb().prepare('UPDATE accounts SET secrets_enc = ? WHERE id = ?').run(encryptJson({ ...acc.secrets, ...patch }), id);
      },
      setConfig(patch) {
        const acc = svc.findById(id);
        if (!acc) return;
        getDb().prepare('UPDATE accounts SET config_json = ? WHERE id = ?').run(JSON.stringify({ ...acc.config, ...patch }), id);
      },
      setStatus(status, message) {
        svc.setStatus(id, status, message);
      },
      log: this.log.child({ accountId: id }),
    };
  }

  /** Provider-Set eines Kontos (mit Prüfung, dass das Konto dem Benutzer gehört) */
  providers(userId: string, accountId: string): ProviderSet {
    const acc = this.get(userId, accountId);
    return this.providersFor(acc);
  }

  providersFor(acc: AccountRecord): ProviderSet {
    if (!this.allowed(acc)) throw blockedError();
    if (!acc.enabled) throw new AppError(409, 'account_disabled', `Konto "${acc.name}" ist deaktiviert`);
    let set = this.cache.get(acc.id);
    if (!set) {
      const def = this.registry.getAccountType(acc.type);
      if (!def) throw new AppError(500, 'unknown_type', `Kontotyp ${acc.type} ist nicht geladen (Modul deaktiviert?)`);
      const raw = def.createProviders(this.context(acc.id));
      // IMAP: Ein gelungener Ordnerabruf belegt Anmeldenamen und Server (z. B. nach einem Import oder einer Störung) –
      // solange dieses Provider-Set gilt, denn jede Änderung am Konto verwirft es. Bei OAuth steht der Name nur in der
      // Konfiguration; dort belegt ihn erst die Neuanmeldung beim Anbieter.
      const current: ProviderSet = {};
      // Lehnt der Mailserver die Anmeldung ab, erlischt der Nachweis (der Status allein genügt nicht: Ein gleichzeitig
      // gelungener anderer Aufruf setzt ihn wieder auf „ok“).
      const onLogin = (ok: boolean) => {
        const now = this.findById(acc.id);
        if (!now || now.loginProven === ok || (now.type !== 'imap' && now.type !== 'mailcow') || this.cache.get(acc.id) !== current) return;
        if (ok) this.markLoginProven(now);
        else this.setLoginIdentity(now.id, null);
      };
      set = current;
      for (const [k, v] of Object.entries(raw)) {
        if (v) (set as Record<string, unknown>)[k] = this.wrap(acc.id, v as object, k === 'mail' ? onLogin : undefined);
      }
      this.cache.set(acc.id, set);
    }
    if (!moduleAllowed(MAIL) && set.mail) {
      return Object.defineProperty({ ...set }, 'mail', {
        enumerable: false,
        get: () => {
          throw blockedError();
        },
      });
    }
    return set;
  }

  /** Liefert einen bestimmten Provider oder wirft einen verständlichen Fehler. */
  require<K extends CapKey>(userId: string, accountId: string, cap: K): NonNullable<ProviderSet[K]> {
    const p = this.providers(userId, accountId)[cap];
    if (!p) throw new NotSupportedError(`${cap} für dieses Konto`);
    return p as NonNullable<ProviderSet[K]>;
  }

  /** Proxy: Auth-Fehler → Status "reauth", erfolgreiche Aufrufe → Status "ok"; onLogin: Anmeldung am Mailserver geklappt (Ordner abgerufen) bzw. abgelehnt */
  private wrap<T extends object>(accountId: string, provider: T, onLogin?: (ok: boolean) => void): T {
    const svc = this;
    return new Proxy(provider, {
      get(target, prop, receiver) {
        const value = Reflect.get(target, prop, receiver);
        if (typeof value !== 'function' || prop === 'dispose') return value;
        return function (this: unknown, ...args: unknown[]) {
          let result: unknown;
          try {
            result = value.apply(target, args);
          } catch (err) {
            svc.onProviderError(accountId, err);
            throw err;
          }
          if (result && typeof (result as Promise<unknown>).then === 'function') {
            return (result as Promise<unknown>).then(
              (v) => {
                const acc = svc.findById(accountId);
                if (acc && acc.status !== 'ok') svc.setStatus(accountId, 'ok', null);
                if (prop === 'listFolders') onLogin?.(true);
                return v;
              },
              (err) => {
                svc.onProviderError(accountId, err);
                if (err instanceof AuthError && prop !== 'send' && prop !== 'sendRaw') onLogin?.(false); // Versand: eigene Anmeldung (SMTP)
                throw err;
              },
            );
          }
          return result;
        };
      },
    });
  }

  private onProviderError(accountId: string, err: unknown) {
    if (err instanceof AuthError) this.setStatus(accountId, 'reauth', err.message);
  }
}
