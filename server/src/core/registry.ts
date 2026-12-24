import { TENANT_ADMIN_PERMISSION, type AccountTypeInfo, type ModuleInfo, type PermissionInfo } from '@tellr/shared';
import type { AccountTypeDefinition, ServerModule } from './module.js';
import { moduleAllowed } from './module-access.js';
import { tenantsModuleActive } from './tenants.js';

/** Hält alle geladenen Module und deren Kontotypen. */
export class Registry {
  readonly modules: ServerModule[] = [];
  private accountTypes = new Map<string, AccountTypeDefinition>();
  private typeModules = new Map<string, string>();

  add(mod: ServerModule) {
    if (this.modules.some((m) => m.id === mod.id)) throw new Error(`Modul doppelt registriert: ${mod.id}`);
    this.modules.push(mod);
    for (const t of mod.accountTypes ?? []) {
      if (this.accountTypes.has(t.type)) throw new Error(`Kontotyp doppelt registriert: ${t.type}`);
      this.accountTypes.set(t.type, t);
      this.typeModules.set(t.type, mod.id);
    }
  }

  getAccountType(type: string): AccountTypeDefinition | undefined {
    return this.accountTypes.get(type);
  }

  /** Modul, das den Kontotyp bereitstellt */
  accountTypeModule(type: string | undefined): string | undefined {
    return type ? this.typeModules.get(type) : undefined;
  }

  /** userId: Formularfelder für diesen Benutzer (fieldsFor), sonst die allgemeinen */
  listAccountTypes(userId?: string, ip?: string): AccountTypeInfo[] {
    return [...this.accountTypes.values()].filter((t) => moduleAllowed(this.typeModules.get(t.type), ip)).map((t) => ({
      type: t.type,
      label: t.label,
      description: t.description,
      icon: t.icon,
      capabilities: t.capabilities,
      auth: t.auth,
      configured: t.isConfigured ? t.isConfigured() : true,
      // Hinweis „Konto einer anderen Organisation?“ nur, wenn fremde Organisationen zugelassen sind
      adminConsent: !!t.oauth?.adminConsent?.available() && (t.oauth.adminConsent.otherTenants?.() ?? true),
      fields: (userId && t.fieldsFor ? t.fieldsFor(userId) : undefined) ?? t.fields,
      settingsFields: t.settingsFields,
    }));
  }

  /** ip: ohne Module, die von dieser Adresse aus gesperrt sind (Standard: Adresse der laufenden Anfrage) */
  listModules(ip?: string): ModuleInfo[] {
    return this.modules.filter((m) => moduleAllowed(m.id, ip)).map((m) => ({ id: m.id, name: m.name, description: m.description, features: m.features }));
  }

  /** Über Rollen vergebbare Berechtigungen: Kern (Mandanten-Admin) und aller aktiven Module */
  permissions(): PermissionInfo[] {
    const core: PermissionInfo[] = [
      {
        id: TENANT_ADMIN_PERMISSION,
        module: 'users',
        moduleName: 'Benutzer',
        kind: 'manage',
        label: tenantsModuleActive() ? 'Mandanten-Admin' : 'Benutzer-Admin',
        description:
          tenantsModuleActive()
            ? 'Benutzer des eigenen Mandanten verwalten: anlegen, sperren, Passwort und 2FA zurücksetzen, Rollen vergeben (nur Rollen mit eigenen Berechtigungen), Audit-Log des Mandanten'
            : 'Benutzer verwalten: anlegen, sperren, Passwort und 2FA zurücksetzen, Rollen vergeben (nur Rollen mit eigenen Berechtigungen), Audit-Log',
      },
    ];
    return core.concat(this.modules.flatMap((m) =>
      (m.permissions ?? []).map((p) => ({
        id: `${m.id}.${p.kind}`,
        module: m.id,
        moduleName: m.name,
        kind: p.kind,
        label: p.label ?? (p.kind === 'config' ? 'Anbindung einrichten' : 'Verwalten'),
        description: p.description,
        instanceWide: p.instanceWide ?? p.kind === 'config',
      })),
    ));
  }

  features(ip?: string): Record<string, boolean> {
    const f: Record<string, boolean> = {};
    for (const m of this.modules) if (moduleAllowed(m.id, ip)) for (const feat of m.features ?? []) f[feat] = true;
    return f;
  }
}
