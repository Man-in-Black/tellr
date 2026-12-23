/**
 * Kontotyp "mailcow": ein Formular, alles eingerichtet – Mail über IMAP/SMTP des
 * mailcow-Servers, Kalender/Aufgaben/Kontakte über SOGo (CalDAV/CardDAV).
 * Nutzt die Provider der Module "imap" und "dav".
 */
import type { Capability, FieldDef } from '@tellr/shared';
import { AppError, AuthError, BadRequestError } from '../../core/errors.js';
import type { AccountContext, AccountRecord, AccountSetupResult, AccountTypeDefinition } from '../../core/module.js';
import type { ProviderSet } from '../../core/providers.js';
import { setupImap, normalize as normalizeImap } from '../imap/config.js';
import { ImapMailProvider } from '../imap/provider.js';
import { DavCalendarProvider } from '../dav/calendar.js';
import { DavContactsProvider } from '../dav/contacts.js';
import { DavSession, mapDavError } from '../dav/session.js';
import { instances } from './store.js';

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim());
const bool = (v: unknown, def: boolean) => (v === undefined || v === null || v === '' ? def : v === true || v === 'true' || v === 1 || v === '1' || v === 'on');

export const sogoDavUrl = (host: string) => `https://${host}/SOGo/dav/`;

function cleanHost(v: string): string {
  return v
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
}

/** Formularfelder – die Instanzauswahl wird bei jedem Abruf neu aufgebaut (mit Benutzer: nur ihm zugewiesene) */
function fields(userId?: string): FieldDef[] {
  const list = userId ? instances.visibleTo(userId) : instances.list();
  const f: FieldDef[] = [
    { key: 'name', label: 'Ihr Name (Absendername)', type: 'text', required: true, placeholder: 'Max Mustermann' },
    { key: 'email', label: 'E-Mail-Adresse (mailcow-Postfach)', type: 'email', required: true, placeholder: 'max@example.com' },
    { key: 'password', label: 'Passwort des Postfachs', type: 'password', required: true, secret: true, help: 'Bei aktivierter 2FA in mailcow ein App-Passwort verwenden' },
  ];
  if (list.length) {
    f.push({
      key: 'instanceId',
      label: 'mailcow-Server',
      type: 'select',
      default: list[0]!.id,
      options: [...list.map((i) => ({ value: i.id, label: `${i.name} (${i.hostname})` })), { value: '', label: 'Anderer Server …' }],
    });
    f.push({ key: 'hostname', label: 'Hostname des mailcow-Servers', type: 'text', placeholder: 'mail.example.com', showIf: { key: 'instanceId', equals: '' } });
  } else {
    f.push({ key: 'hostname', label: 'Hostname des mailcow-Servers', type: 'text', required: true, placeholder: 'mail.example.com' });
  }
  f.push({ key: 'enableDav', label: 'Kalender, Aufgaben & Kontakte über SOGo einbinden', type: 'checkbox', default: true, group: 'Optionen' });
  return f;
}

export interface MailcowSetupInput {
  name?: string;
  email: string;
  password: string;
  instanceId?: string;
  hostname?: string;
  enableDav?: boolean;
}

/**
 * Baut die Kontokonfiguration. Mit verify=true werden IMAP/SMTP (und SOGo) geprüft –
 * das beweist zugleich, dass der Benutzer das Postfach besitzt.
 */
export async function buildMailcowSetup(
  values: Record<string, unknown>,
  opts: { verify: boolean; userId?: string; prev?: Record<string, unknown> },
): Promise<AccountSetupResult> {
  const email = str(values.email).toLowerCase();
  const password = str(values.password) || str(values.imapPassword);
  if (!password) throw new BadRequestError('Passwort fehlt');
  const instanceId = str(values.instanceId);
  let host = '';
  if (instanceId) {
    // Benutzer: nur zugewiesene Instanzen (ein bestehendes Konto darf bei seiner Instanz bleiben)
    if (opts.userId && !instances.canUse(instanceId, opts.userId) && str(opts.prev?.instanceId) !== instanceId) {
      throw new BadRequestError('Dieser mailcow-Server ist dir nicht zugewiesen');
    }
    host = instances.get(instanceId).hostname;
  }
  else host = cleanHost(str(values.hostname));
  if (!host) throw new BadRequestError('Bitte mailcow-Server auswählen oder Hostname angeben');
  // Konto bearbeiten: Der Host kommt frisch aus der Instanz, das Passwort ggf. aus dem gespeicherten Konto. Hat sich die
  // Instanz-Adresse inzwischen geändert (z. B. durch eine delegierte Rolle), das gespeicherte Passwort nie dorthin schicken.
  const prevHost = cleanHost(str(values.imapHost));
  if (prevHost && prevHost !== cleanHost(host) && !str(values.password)) {
    throw new AppError(400, 'credentials_required', `Der mailcow-Server hat sich geändert (${prevHost} → ${host}) – bitte das Passwort erneut eingeben.`);
  }
  const matched = instanceId || instances.findByHost(host)?.id || '';
  // Von der Administration eingerichtetes Konto: Die Kennung des App-Passworts bleibt beim Bearbeiten erhalten – sonst liefe
  // ein späterer Entzug ins Leere. Ein anderes Postfach wäre ein anderes Konto.
  const appPasswordId = opts.prev?.appPasswordId;
  if (appPasswordId && (str(opts.prev?.instanceId) !== matched || str(opts.prev?.email).toLowerCase() !== email)) {
    throw new BadRequestError('Dieses Konto hat die Administration für ein bestimmtes Postfach eingerichtet – Adresse und Server lassen sich nicht ändern. Bitte ein weiteres Konto anlegen.');
  }

  const imapValues: Record<string, unknown> = {
    name: str(values.name) || email,
    email,
    imapHost: host,
    imapPort: 993,
    imapSecurity: 'ssl',
    imapUser: email,
    imapPassword: password,
    smtpHost: host,
    smtpPort: 587,
    smtpSecurity: 'starttls',
    appendSent: true,
  };
  const imap = opts.verify ? await setupImap(imapValues) : (() => {
    const n = normalizeImap(imapValues);
    return { email: n.config.email, name: n.config.name, config: { ...n.config }, secrets: { ...n.secrets } } as AccountSetupResult;
  })();

  let enableDav = bool(values.enableDav, true);
  const serverUrl = sogoDavUrl(host);
  if (enableDav && opts.verify) {
    try {
      const session = new DavSession(() => ({ serverUrl, username: email, password }));
      await (await session.caldav()).fetchCalendars();
    } catch (err) {
      // SOGo für das Postfach deaktiviert oder nicht erreichbar → nur Mail einrichten
      const mapped = mapDavError(err, 'SOGo');
      if (!(mapped instanceof AuthError) && !/nicht erreichbar|not found|404/i.test(mapped.message)) throw new BadRequestError(mapped.message);
      enableDav = false;
    }
  }

  return {
    email,
    name: imap.name,
    config: {
      ...(imap.config ?? {}),
      instanceId: matched,
      hostname: host,
      enableDav,
      serverUrl,
      username: email,
      enableCalendar: enableDav,
      enableContacts: enableDav,
      ...(appPasswordId ? { appPasswordId } : {}),
    },
    secrets: { imapPassword: password },
  };
}

/**
 * Import (Konfigurationsdatei): Server wie bei buildMailcowSetup aus der gewählten Instanz bzw. dem Hostnamen ableiten,
 * nie aus der Datei. appPasswordId gehört dem Modul (nur grantMailAccess setzt es, beim Löschen des Kontos löscht
 * Tellr dieses App-Passwort mit dem Admin-Schlüssel) – aus der Datei nur beim Gesamtimport der Administration,
 * sonst bleibt der Wert des bestehenden Kontos (gleiche Instanz) erhalten.
 */
function importMailcowConfig(cfg: Record<string, unknown>, opts: { trusted: boolean; prev?: Record<string, unknown> }): Record<string, unknown> | null {
  const { appPasswordId, ...rest } = cfg;
  const byId = str(rest.instanceId) ? instances.list().find((i) => i.id === str(rest.instanceId)) : undefined;
  const inst = byId ?? instances.findByHost(cleanHost(str(rest.hostname)));
  const host = inst ? inst.hostname.toLowerCase() : cleanHost(str(rest.hostname));
  if (!host) return null;
  const instanceId = inst?.id ?? '';
  const email = str(rest.email).toLowerCase();
  const out: Record<string, unknown> = {
    ...rest,
    instanceId,
    hostname: host,
    imapHost: host,
    imapPort: 993,
    imapSecurity: 'ssl',
    smtpHost: host,
    smtpPort: 587,
    smtpSecurity: 'starttls',
    serverUrl: sogoDavUrl(host),
  };
  // Wie bei der Einrichtung: Anmeldename = Postfach (sonst beweist eine Anmeldung nichts über dieses Postfach)
  if (email) {
    out.imapUser = email;
    out.username = email;
  }
  // Verwaltetes Konto nie auf ein anderes Postfach umschreiben (das App-Passwort bliebe beim Entzug bestehen)
  if (!opts.trusted && opts.prev?.appPasswordId && (str(opts.prev.instanceId) !== instanceId || str(opts.prev.email).toLowerCase() !== email)) return null;
  const managed = opts.trusted ? appPasswordId : opts.prev && str(opts.prev.instanceId) === instanceId ? opts.prev.appPasswordId : undefined;
  if (managed !== undefined && managed !== null && managed !== '') out.appPasswordId = managed;
  return out;
}

function capabilities(acc: AccountRecord): Capability[] {
  const caps: Capability[] = ['mail'];
  if (acc.config.enableDav !== false) caps.push('calendar', 'tasks', 'contacts');
  return caps;
}

function providers(ctx: AccountContext): ProviderSet {
  const set: ProviderSet = { mail: new ImapMailProvider(ctx) };
  if (ctx.account.config.enableDav !== false) {
    const session = new DavSession(() => ({
      serverUrl: ctx.account.config.serverUrl || sogoDavUrl(ctx.account.config.hostname),
      username: ctx.account.config.username || ctx.account.email,
      password: ctx.account.secrets.imapPassword,
    }));
    const cal = new DavCalendarProvider(ctx, session, () => [ctx.account.email.toLowerCase()]);
    set.calendar = cal;
    set.tasks = cal;
    set.contacts = new DavContactsProvider(ctx, session);
  }
  return set;
}

export const mailcowAccountType: AccountTypeDefinition = {
  type: 'mailcow',
  label: 'mailcow',
  description: 'Postfach auf einem mailcow-Server: E-Mail, Kalender, Aufgaben und Kontakte (SOGo) in einem Schritt',
  icon: 'mail',
  capabilities: ['mail', 'calendar', 'tasks', 'contacts'],
  auth: 'form',
  get fields() {
    return fields();
  },
  fieldsFor: (userId) => fields(userId),
  setup: (values, o) => buildMailcowSetup(values, { verify: true, userId: o?.userId, prev: o?.prev }),
  importConfig: importMailcowConfig,
  getCapabilities: capabilities,
  createProviders: providers,
};
