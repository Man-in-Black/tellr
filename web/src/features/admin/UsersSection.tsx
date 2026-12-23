import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Eye,
  KeyRound,
  Link2,
  LockOpen,
  LogOut,
  MailCheck,
  MoreHorizontal,
  Pencil,
  RefreshCw,
  Search,
  ShieldOff,
  Trash2,
  Unlink,
  UserCheck,
  UserPlus,
  Users,
  UserX,
} from 'lucide-react';
import type { AccountInfo, AdminUser, Role, RolesView, SessionInfo, UserAdminScope, UserGroup } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { useAppInfo } from '@/lib/queries';
import {
  Avatar,
  Badge,
  Button,
  Checkbox,
  ColorDot,
  CopyButton,
  Drawer,
  Dropdown,
  EmptyState,
  Field,
  Input,
  Modal,
  PageHeader,
  Select,
  Skeleton,
  Switch,
  Table,
  Td,
  Th,
  Tabs,
  useConfirm,
  type MenuItem,
} from '@/components/ui';
import { absoluteTime, parseUserAgent, relativeTime } from '@/features/profile/format';
import { overviewKey } from './OverviewSection';

/** SSO-Anmeldungen fragen in Tellr keinen zweiten Faktor ab – dafür ist der Anbieter zuständig */
const SSO_2FA_HINT = 'Mit SSO verknüpft: Bei der SSO-Anmeldung prüft der Anbieter den zweiten Faktor. Für die Anmeldung mit Passwort gilt das nicht.';

const usersKey = ['admin', 'users'] as const;
const rolesKey = ['admin', 'roles'] as const;
const groupsKey = ['admin', 'groups'] as const;
export const userScopeKey = ['admin', 'user-scope'] as const;

/**
 * Was die Benutzerverwaltung für mich zeigen darf: Super-Admin alles (mandantenübergreifend), Mandanten-Admin nur
 * den eigenen Mandanten und nur die Rollen, die er selbst vergeben darf
 */
export function useUserScope() {
  return useQuery({ queryKey: userScopeKey, queryFn: () => api<UserAdminScope>('/admin/user-scope'), staleTime: 60_000 });
}

interface UserRole {
  role: Role;
  /** Dem Benutzer direkt zugewiesen */
  direct: boolean;
  /** Namen der Gruppen, über die der Benutzer die Rolle hat */
  groups: string[];
}

/**
 * Rollen je Benutzer samt Herkunft (direkt oder über Gruppen) und lesbare Berechtigungsnamen. Mandanten-Admins
 * sehen nur die Rollen, die sie vergeben dürfen (direkte Zuweisungen aus AdminUser.roleIds, ohne Gruppen).
 */
function useUserRoles() {
  const { data: scope } = useUserScope();
  const superAdmin = !!scope?.superAdmin;
  const { data: rolesView } = useQuery({ queryKey: rolesKey, queryFn: () => api<RolesView>('/admin/roles'), enabled: superAdmin });
  const { data: groups } = useQuery({ queryKey: groupsKey, queryFn: () => api<UserGroup[]>('/admin/groups'), enabled: superAdmin });
  return useMemo(() => {
    const groupName = new Map((groups ?? []).map((g) => [g.id, g.name]));
    // Vergebbare Rollen (Super-Admin: alle). Für Mandanten-Admins ohne Mitgliederlisten – direkt zugewiesen laut roleIds.
    const assignable = new Set((scope?.assignableRoles ?? []).map((r) => r.id));
    const roles: Role[] = superAdmin
      ? (rolesView?.roles ?? [])
      : (scope?.assignableRoles ?? []).map((r) => ({ ...r, userIds: [], groupIds: [], createdAt: '' }));
    const rolesFor = (u: AdminUser): UserRole[] =>
      roles.flatMap((role) => {
        const direct = superAdmin ? role.userIds.includes(u.id) : !!u.roleIds?.includes(role.id);
        const via = role.groupIds.filter((g) => u.groupIds.includes(g)).map((g) => groupName.get(g) ?? 'Gruppe');
        return direct || via.length ? [{ role, direct, groups: via }] : [];
      });
    const permLabel = new Map((rolesView?.permissions ?? []).map((p) => [p.id, `${p.moduleName}: ${p.label}`]));
    return { roles, loaded: superAdmin ? !!rolesView : !!scope, rolesFor, permLabel, assignable, superAdmin };
  }, [rolesView, groups, scope, superAdmin]);
}

/** Zufälliges, gut lesbares Startpasswort */
export function generatePassword(len = 14): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!$%&?#';
  const arr = new Uint32Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, (n) => chars[n % chars.length]).join('');
}

export function UsersSection() {
  const qc = useQueryClient();
  const { data: app } = useAppInfo();
  const [params, setParams] = useSearchParams();
  const { confirm, dialog } = useConfirm();
  const { data: users, isLoading } = useQuery({ queryKey: usersKey, queryFn: () => api<AdminUser[]>('/admin/users') });
  const { data: scope } = useUserScope();
  // Super-Admin: alles; Mandanten-Admin: nur Benutzer des eigenen Mandanten, ohne Super-Admin-Funktionen
  const superAdmin = scope ? scope.superAdmin : !!app?.user?.isAdmin;
  const multiTenant = superAdmin && (scope?.tenants.length ?? 0) > 1;
  const tenantName = useMemo(() => new Map((scope?.tenants ?? []).map((t) => [t.id, t.name])), [scope]);
  const [tenantFilter, setTenantFilter] = useState('');
  const { rolesFor } = useUserRoles();
  /** Rollennamen eines Benutzers – direkt oder über eine seiner Gruppen */
  const rolesOf = (u: AdminUser) => rolesFor(u).map((r) => r.role.name);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'admins' | 'guests' | 'disabled' | 'no2fa' | 'nosso'>('all');
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [pwUser, setPwUser] = useState<AdminUser | null>(null);
  const [takeSsoUser, setTakeSsoUser] = useState<AdminUser | null>(null);
  const [details, setDetails] = useState<AdminUser | null>(null);

  useEffect(() => {
    if (params.get('new') === '1') {
      setCreating(true);
      params.delete('new');
      setParams(params, { replace: true });
    }
  }, [params, setParams]);

  const refresh = () => {
    qc.invalidateQueries({ queryKey: usersKey });
    qc.invalidateQueries({ queryKey: overviewKey });
  };

  const action = useMutation({
    mutationFn: ({ path, method = 'POST', body }: { path: string; method?: 'POST' | 'PATCH' | 'DELETE'; body?: unknown }) => api(path, { method, body }),
    onSuccess: () => refresh(),
    onError: (err) => toast.error(errorMessage(err)),
  });

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (users ?? []).filter((u) => {
      if (tenantFilter && u.tenantId !== tenantFilter) return false;
      if (filter === 'admins' && !u.isAdmin) return false;
      if (filter === 'guests' && !u.isGuest) return false;
      if (filter === 'disabled' && !u.disabled) return false;
      if (filter === 'no2fa' && u.twoFactorEnabled) return false;
      // Nach Updates prüfen: Konten ohne SSO-Verknüpfung, deren Adresse beim nächsten SSO-Login per E-Mail verknüpft würde
      if (filter === 'nosso' && (u.ssoLinked || u.isGuest)) return false;
      return !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q);
    });
  }, [users, search, filter, tenantFilter]);

  const menu = (u: AdminUser): MenuItem[] => {
    const self = u.id === app?.user?.id;
    // Mandanten-Admins: Super-Admins nur ansehen; SSO lösen und Löschen bleiben Super-Admins vorbehalten
    if (!superAdmin && u.isAdmin) return [{ label: 'Details anzeigen', icon: <Eye />, onClick: () => setDetails(u) }];
    // Eigenes Konto: Passwort, 2FA, Sperre und Sitzungen unter Profil/Sicherheit – hier nur den Namen
    if (!superAdmin && self) {
      return [
        { label: 'Details anzeigen', icon: <Eye />, onClick: () => setDetails(u) },
        { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(u) },
      ];
    }
    const items: MenuItem[] = [
      { label: 'Details anzeigen', icon: <Eye />, onClick: () => setDetails(u) },
      { label: 'Bearbeiten', icon: <Pencil />, onClick: () => setEditing(u) },
      { label: 'Passwort setzen', icon: <KeyRound />, onClick: () => setPwUser(u) },
      {
        label: '2FA zurücksetzen',
        icon: <ShieldOff />,
        disabled: !u.twoFactorEnabled,
        onClick: async () => {
          if (await confirm(<>Zwei-Faktor-Authentifizierung für <b>{u.name}</b> zurücksetzen? Der Benutzer kann sich danach nur mit Passwort anmelden (bzw. muss 2FA neu einrichten, falls vorgeschrieben).</>, { danger: true }))
            action.mutate({ path: `/admin/users/${u.id}/reset-2fa` }, { onSuccess: () => toast.success('2FA zurückgesetzt') });
        },
      },
      {
        label: 'SSO-Verknüpfung übernehmen',
        icon: <Link2 />,
        // Nur ohne eigene Verknüpfung und wenn es überhaupt ein anderes verknüpftes Konto gibt
        disabled: u.ssoLinked || u.isGuest || !(users ?? []).some((o) => o.id !== u.id && o.ssoLinked),
        onClick: () => setTakeSsoUser(u),
      },
      {
        label: 'SSO-Verknüpfung lösen',
        icon: <Unlink />,
        disabled: !u.ssoLinked,
        onClick: async () => {
          if (
            await confirm(
              <>
                Verknüpfung von <b>{u.name}</b> mit dem SSO-Anbieter lösen? Alle Sitzungen und API-Tokens werden widerrufen, Webhooks abgeschaltet. Beim nächsten SSO-Login wird das Konto wieder über die
                E-Mail-Adresse zugeordnet – so lässt es sich mit einer anderen SSO-Identität verbinden (vorher ggf. die E-Mail-Adresse anpassen).
              </>,
              { danger: true },
            )
          )
            action.mutate({ path: `/admin/users/${u.id}/unlink-sso` }, { onSuccess: () => toast.success('SSO-Verknüpfung gelöst') });
        },
      },
      {
        label: 'Anmeldesperre aufheben',
        icon: <LockOpen />,
        onClick: async () => {
          if (
            await confirm(
              <>
                Anmeldesperre für <b>{u.name}</b> aufheben? Fehlversuche (Konto, E-Mail-Adresse, Geräte und Passwortprüfungen in der Sitzung) werden
                zurückgesetzt.
                {!u.loginLockedUntil && <> Derzeit ist keine Kontosperre aktiv.</>}
              </>,
            )
          )
            action.mutate({ path: `/admin/users/${u.id}/unlock-login` }, { onSuccess: () => toast.success('Anmeldesperre aufgehoben') });
        },
      },
      {
        label: 'Überall abmelden',
        icon: <LogOut />,
        onClick: async () => {
          if (await confirm(<>Alle Sitzungen und API-Tokens von <b>{u.name}</b> beenden?</>, { danger: true }))
            action.mutate({ path: `/admin/users/${u.id}/logout` }, { onSuccess: () => toast.success('Sitzungen beendet') });
        },
      },
      { divider: true, label: '' },
      u.disabled
        ? { label: 'Aktivieren', icon: <UserCheck />, onClick: () => action.mutate({ path: `/admin/users/${u.id}`, method: 'PATCH', body: { disabled: false } }) }
        : {
            label: 'Deaktivieren',
            icon: <UserX />,
            disabled: self,
            onClick: async () => {
              if (await confirm(<>Benutzer <b>{u.name}</b> deaktivieren? Alle Sitzungen werden beendet; die Daten bleiben erhalten.</>))
                action.mutate({ path: `/admin/users/${u.id}`, method: 'PATCH', body: { disabled: true } });
            },
          },
      {
        label: 'Löschen',
        icon: <Trash2 />,
        danger: true,
        disabled: self,
        onClick: async () => {
          if (
            await confirm(
              <>
                Benutzer <b>{u.name}</b> ({u.email}) endgültig löschen?
                {u.accountCount > 0 && <> Dabei werden auch <b>{u.accountCount} verbundene(s) Konto(en)</b> aus Tellr entfernt (die Postfächer beim Anbieter bleiben unberührt).</>}
              </>,
              { danger: true },
            )
          )
            action.mutate({ path: `/admin/users/${u.id}`, method: 'DELETE' }, { onSuccess: () => toast.success('Benutzer gelöscht') });
        },
      },
    ];
    return superAdmin ? items : items.filter((i) => i.label !== 'SSO-Verknüpfung lösen' && i.label !== 'SSO-Verknüpfung übernehmen' && i.label !== 'Löschen');
  };

  return (
    <div className="space-y-5">
      <PageHeader
        icon={<Users />}
        title="Benutzer"
        description={
          superAdmin
            ? 'Benutzer anlegen, Rechte vergeben, Passwörter und Zwei-Faktor-Authentifizierung zurücksetzen.'
            : `Benutzer deines Mandanten${scope?.tenants[0] ? ` „${scope.tenants[0].name}“` : ''} anlegen, sperren, Passwörter und 2FA zurücksetzen, Rollen vergeben.`
        }
        actions={
          <Button variant="primary" icon={<UserPlus className="h-4 w-4" />} onClick={() => setCreating(true)}>
            Benutzer anlegen
          </Button>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-subtle" />
          <Input className="pl-9" placeholder="Name oder E-Mail suchen" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {multiTenant && (
          <Select className="w-auto" value={tenantFilter} onChange={(e) => setTenantFilter(e.target.value)} aria-label="Mandant">
            <option value="">Alle Mandanten</option>
            {scope!.tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </Select>
        )}
        <Tabs
          value={filter}
          onChange={setFilter}
          tabs={[
            { value: 'all', label: `Alle${users ? ` (${users.length})` : ''}` },
            { value: 'admins', label: 'Super-Admins' },
            ...(users?.some((u) => u.isGuest) ? [{ value: 'guests' as const, label: 'Gäste' }] : []),
            { value: 'no2fa', label: 'Ohne 2FA' },
            ...(users?.some((u) => u.ssoLinked) ? [{ value: 'nosso' as const, label: 'SSO noch nicht verknüpft' }] : []),
            { value: 'disabled', label: 'Deaktiviert' },
          ]}
        />
      </div>

      {isLoading ? (
        <Skeleton className="h-64 w-full rounded-2xl" />
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border py-10">
          <EmptyState icon={<Users />} title="Keine Benutzer gefunden" />
        </div>
      ) : (
        <Table scroll={false}>
          <thead>
            <tr>
              <Th>Benutzer</Th>
              <Th className="hidden md:table-cell">Rolle</Th>
              <Th className="hidden sm:table-cell">Sicherheit</Th>
              <Th className="hidden lg:table-cell">Konten</Th>
              <Th className="hidden md:table-cell">Letzte Anmeldung</Th>
              <Th className="hidden md:table-cell">Zuletzt aktiv</Th>
              <Th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {filtered.map((u) => (
              <tr key={u.id} className="transition-colors hover:bg-hover/50">
                <Td>
                  <button type="button" className="flex min-w-0 items-center gap-3 text-left" onClick={() => setDetails(u)}>
                    <Avatar name={u.name} email={u.email} src={u.avatarUrl} size={34} className={u.disabled ? 'opacity-50 grayscale' : ''} />
                    <span className="min-w-0">
                      <span className="flex items-center gap-2 truncate font-medium">
                        {u.name}
                        {u.id === app?.user?.id && <Badge>Du</Badge>}
                      </span>
                      <span className="block truncate text-xs text-muted">
                        {u.email}
                        {multiTenant && u.tenantId && <> · {tenantName.get(u.tenantId) ?? u.tenantId}</>}
                      </span>
                      {/* Auf schmalen Bildschirmen fehlt die Spalte „Rolle“ */}
                      {(u.isAdmin || rolesOf(u).length > 0) && (
                        <span className="mt-1 flex flex-wrap gap-1 md:hidden">
                          {u.isAdmin ? (
                            <Badge tone="primary">Super-Admin</Badge>
                          ) : (
                            rolesOf(u).map((n) => (
                              <Badge key={n} tone="info">
                                {n}
                              </Badge>
                            ))
                          )}
                        </span>
                      )}
                    </span>
                  </button>
                </Td>
                <Td className="hidden md:table-cell">
                  {u.isAdmin ? (
                    <Badge tone="primary">Super-Admin</Badge>
                  ) : u.isGuest ? (
                    <Badge tone="warning">Gast</Badge>
                  ) : rolesOf(u).length ? (
                    <div className="flex flex-wrap gap-1">
                      {rolesOf(u).map((n) => (
                        <Badge key={n} tone="info">
                          {n}
                        </Badge>
                      ))}
                    </div>
                  ) : (
                    <span className="text-muted">Benutzer</span>
                  )}
                </Td>
                <Td className="hidden sm:table-cell">
                  <div className="flex flex-wrap gap-1">
                    {u.disabled ? <Badge tone="danger">Deaktiviert</Badge> : <Badge tone="success">Aktiv</Badge>}
                    {u.twoFactorEnabled ? (
                      <Badge tone="info">2FA</Badge>
                    ) : (
                      <span title={u.ssoLinked ? SSO_2FA_HINT : undefined}>
                        <Badge tone={u.ssoLinked ? 'neutral' : 'warning'}>ohne 2FA</Badge>
                      </span>
                    )}
                    {u.ssoLinked && <Badge tone="info">SSO</Badge>}
                    {u.mustChangePassword && <Badge>PW-Wechsel offen</Badge>}
                    {u.loginLockedUntil && <Badge tone="danger">Anmeldung gesperrt</Badge>}
                  </div>
                </Td>
                <Td className="hidden tabular-nums lg:table-cell">{u.accountCount}</Td>
                <Td className="hidden text-muted md:table-cell">{relativeTime(u.lastLoginAt, 'noch nie')}</Td>
                <Td className="hidden text-muted md:table-cell" title={u.lastSeenAt ? absoluteTime(u.lastSeenAt) : undefined}>
                  {relativeTime(u.lastSeenAt, 'noch nie')}
                </Td>
                <Td>
                  <Dropdown
                    align="right"
                    items={menu(u)}
                    trigger={
                      <button type="button" className="rounded-md p-1.5 text-muted hover:bg-hover hover:text-fg" aria-label="Aktionen">
                        <MoreHorizontal className="h-4 w-4" />
                      </button>
                    }
                  />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      {creating && <CreateUserDialog scope={scope} superAdmin={superAdmin} onClose={() => setCreating(false)} onCreated={refresh} />}
      {editing && (
        <EditUserDialog user={editing} scope={scope} superAdmin={superAdmin} isSelf={editing.id === app?.user?.id} onClose={() => setEditing(null)} onSaved={refresh} />
      )}
      {pwUser && <PasswordDialog user={pwUser} onClose={() => setPwUser(null)} onSaved={refresh} />}
      {takeSsoUser && <TakeSsoDialog user={takeSsoUser} users={users ?? []} selfId={app?.user?.id} onClose={() => setTakeSsoUser(null)} onSaved={refresh} />}
      <UserDrawer user={details} superAdmin={superAdmin} tenantName={multiTenant && details?.tenantId ? tenantName.get(details.tenantId) : undefined} onClose={() => setDetails(null)} />
      {dialog}
    </div>
  );
}

/* ───────────────────────────── Dialoge ───────────────────────────── */

function PasswordField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex gap-2">
      <Input value={value} onChange={(e) => onChange(e.target.value)} className="font-mono" minLength={8} required />
      <Button icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => onChange(generatePassword())} title="Zufälliges Passwort erzeugen">
        Erzeugen
      </Button>
      {value && <CopyButton value={value} label="" className="h-9 px-2.5" />}
    </div>
  );
}

function CreateUserDialog({
  scope,
  superAdmin,
  onClose,
  onCreated,
}: {
  scope: UserAdminScope | undefined;
  superAdmin: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState(generatePassword());
  const [isAdmin, setIsAdmin] = useState(false);
  const [mustChange, setMustChange] = useState(true);
  /** Mandant (nur Super-Admins mit mehreren Mandanten); leer = automatisch nach Domain */
  const [tenantId, setTenantId] = useState('');
  const m = useMutation({
    mutationFn: () =>
      api('/admin/users', {
        method: 'POST',
        body: { name, email, password, mustChangePassword: mustChange, ...(superAdmin ? { isAdmin, ...(tenantId ? { tenantId } : {}) } : {}) },
      }),
    onSuccess: () => {
      toast.success(`Benutzer ${email} angelegt`);
      onCreated();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Benutzer anlegen"
      description="Teile dem Benutzer das Startpasswort auf einem sicheren Weg mit."
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={m.isPending} disabled={!name.trim() || !email.includes('@') || password.length < 8} onClick={() => m.mutate()}>
            Anlegen
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} autoFocus />
          </Field>
          <Field label="E-Mail (Anmeldename)">
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
        </div>
        <Field label="Startpasswort" hint="Mindestens 8 Zeichen">
          <PasswordField value={password} onChange={setPassword} />
        </Field>
        {superAdmin && (scope?.tenants.length ?? 0) > 1 && (
          <Field label="Mandant" hint="Automatisch: nach der Domain der E-Mail-Adresse, sonst dein eigener Mandant">
            <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
              <option value="">Automatisch</option>
              {scope!.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <div className="space-y-3 rounded-xl border border-border p-3">
          <Switch checked={mustChange} onChange={setMustChange} label="Muss Passwort bei der ersten Anmeldung ändern" />
          {superAdmin && <Switch checked={isAdmin} onChange={setIsAdmin} label="Super-Admin (darf alles)" />}
        </div>
      </div>
    </Modal>
  );
}

function EditUserDialog({
  user,
  scope,
  superAdmin,
  isSelf,
  onClose,
  onSaved,
}: {
  user: AdminUser;
  scope: UserAdminScope | undefined;
  superAdmin: boolean;
  isSelf: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const { roles, loaded: rolesLoaded, rolesFor, assignable } = useUserRoles();
  const viaGroups = new Map(rolesFor(user).map((r) => [r.role.id, r.groups]));
  const directBefore = (r: Role) => (superAdmin ? r.userIds.includes(user.id) : !!user.roleIds?.includes(r.id));
  /** Geänderte direkte Zuweisungen (Rollen-ID → zugewiesen) */
  const [roleChanges, setRoleChanges] = useState<Record<string, boolean>>({});
  const isDirect = (r: Role) => roleChanges[r.id] ?? directBefore(r);
  const [tenantId, setTenantId] = useState(user.tenantId ?? '');
  const [keepGrants, setKeepGrants] = useState(false);
  const [emailSelfSet, setEmailSelfSet] = useState(!!user.emailSelfSet);
  const confirmEmail = useMutation({
    mutationFn: () => api(`/admin/users/${user.id}/confirm-email`, { method: 'POST' }),
    onSuccess: () => {
      setEmailSelfSet(false);
      toast.success('E-Mail-Adresse bestätigt');
      onSaved();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const [name, setName] = useState(user.name);
  const [email, setEmail] = useState(user.email);
  const [isAdmin, setIsAdmin] = useState(user.isAdmin);
  const [isGuest, setIsGuest] = useState(!!user.isGuest);
  const [disabled, setDisabled] = useState(user.disabled);
  const m = useMutation({
    mutationFn: async () => {
      // Direkte Rollen nur mitschicken, wenn geändert (der Server ändert nur Rollen, die man vergeben darf)
      const changed = roles.some((r) => roleChanges[r.id] !== undefined && roleChanges[r.id] !== directBefore(r));
      const roleIds = changed ? [...new Set([...(user.roleIds ?? []).filter((id) => roleChanges[id] !== false), ...roles.filter(isDirect).map((r) => r.id)])] : undefined;
      // Mandanten-Admins ändern nur Name, Sperre und Rollen (E-Mail, Admin-/Gaststatus und Mandant nur Super-Admins)
      const body = superAdmin
        ? { name, email, isAdmin, isGuest, disabled, ...(roleIds ? { roleIds } : {}), ...(tenantId && tenantId !== user.tenantId ? { tenantId, keepGrants } : {}) }
        : { name, ...(isSelf ? {} : { disabled }), ...(roleIds && !isSelf ? { roleIds } : {}) };
      await api(`/admin/users/${user.id}`, { method: 'PATCH', body });
    },
    onSuccess: () => {
      toast.success('Gespeichert');
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
    onSettled: () => qc.invalidateQueries({ queryKey: rolesKey }),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title="Benutzer bearbeiten"
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={m.isPending} onClick={() => m.mutate()}>
            Speichern
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="E-Mail" hint={superAdmin ? undefined : 'Nur durch Super-Admins änderbar'}>
            <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} disabled={!superAdmin} />
          </Field>
        </div>
        {superAdmin && (scope?.tenants.length ?? 0) > 1 && (
          <Field
            label="Mandant"
            hint={
              tenantId !== (user.tenantId ?? '')
                ? 'Verschieben: Die Person sieht danach nur noch Benutzer des neuen Mandanten. Gruppen des alten Mandanten werden gelöst, bestehende Unterhaltungen bleiben lesbar.'
                : undefined
            }
          >
            <Select value={tenantId} onChange={(e) => setTenantId(e.target.value)}>
              {scope!.tenants.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {superAdmin && tenantId !== (user.tenantId ?? '') && (
          <Checkbox
            checked={keepGrants}
            onChange={setKeepGrants}
            label={
              <span>
                Direkte Zuweisungen behalten
                <span className="block text-xs text-muted">Sonst werden persönlich zugewiesene Dienste, Nebenstellen und fremde Postfächer entzogen. Direkt zugewiesene Rollen bleiben in jedem Fall.</span>
              </span>
            }
          />
        )}
        {superAdmin && emailSelfSet && !user.ssoLinked && email.trim().toLowerCase() === user.email.toLowerCase() && (
          <div className="flex flex-wrap items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
            <MailCheck className="h-4 w-4 shrink-0 text-warning" />
            <p className="min-w-0 flex-1">
              E-Mail vom Benutzer selbst gewählt – SSO-Verknüpfung gesperrt. Eine SSO-Anmeldung mit dieser Adresse wird nicht automatisch diesem
              Konto zugeordnet.
            </p>
            <Button
              size="sm"
              loading={confirmEmail.isPending}
              onClick={async () => {
                if (
                  await confirm(
                    <>
                      Adresse <b>{user.email}</b> als bestätigt markieren? Danach darf sich jede Person, die sich beim SSO-Anbieter mit dieser Adresse
                      anmeldet, mit diesem Konto verbinden. Nur bestätigen, wenn die Adresse nachweislich der Person gehört.
                    </>,
                    { danger: true },
                  )
                )
                  confirmEmail.mutate();
              }}
            >
              Adresse bestätigen
            </Button>
          </div>
        )}
        <div className="space-y-3 rounded-xl border border-border p-3">
          {superAdmin && (
            <>
              <Switch
                checked={isAdmin}
                onChange={(v) => {
                  setIsAdmin(v);
                  if (v) setIsGuest(false);
                }}
                disabled={isSelf}
                label="Super-Admin (darf alles)"
              />
              <Switch
                checked={isGuest}
                onChange={(v) => {
                  setIsGuest(v);
                  if (v) setIsAdmin(false);
                }}
                disabled={isSelf}
                label="Gast (nur Chat und Anrufe, sieht nur gemeinsame Kontakte)"
              />
            </>
          )}
          <Switch checked={disabled} onChange={setDisabled} disabled={isSelf} label="Deaktiviert (keine Anmeldung möglich)" />
          {isGuest !== !!user.isGuest && <p className="text-xs text-muted">Die Person wird dabei abgemeldet und sieht beim nächsten Login die passende Oberfläche.</p>}
          {isSelf && <p className="text-xs text-muted">Rolle und Status des eigenen Kontos können nicht geändert werden.</p>}
        </div>
        {rolesLoaded && (
          <div className="space-y-3 rounded-xl border border-border p-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-subtle">Rollen</div>
            {roles.length === 0 ? (
              <p className="text-sm text-muted">{superAdmin ? 'Noch keine Rollen angelegt (Admin → Rollen).' : 'Keine Rollen, die du vergeben darfst.'}</p>
            ) : (
              <div className="grid gap-2.5 sm:grid-cols-2">
                {roles.map((r) => {
                  const groups = viaGroups.get(r.id) ?? [];
                  return (
                    <Checkbox
                      key={r.id}
                      checked={isDirect(r)}
                      disabled={!assignable.has(r.id) || (!superAdmin && isSelf)}
                      onChange={(v) => setRoleChanges((c) => ({ ...c, [r.id]: v }))}
                      label={
                        <span>
                          {r.name}
                          {groups.length > 0 && <span className="text-muted"> · auch über {groups.join(', ')}</span>}
                          {r.description && <span className="block text-xs text-muted">{r.description}</span>}
                        </span>
                      }
                    />
                  );
                })}
              </div>
            )}
            {(isAdmin || isGuest) && roles.length > 0 && (
              <p className="text-xs text-muted">
                {isAdmin ? 'Super-Admins dürfen ohnehin alles' : 'Gäste erhalten über Rollen keine Berechtigungen'} – die Rollen wirken erst wieder für normale
                Benutzer.
              </p>
            )}
          </div>
        )}
      </div>
      {dialog}
    </Modal>
  );
}

function PasswordDialog({ user, onClose, onSaved }: { user: AdminUser; onClose: () => void; onSaved: () => void }) {
  const [password, setPassword] = useState(generatePassword());
  const [mustChange, setMustChange] = useState(true);
  const m = useMutation({
    mutationFn: () => api(`/admin/users/${user.id}/password`, { method: 'POST', body: { password, mustChange } }),
    onSuccess: () => {
      toast.success('Passwort gesetzt – alle Sitzungen des Benutzers wurden beendet');
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`Passwort für ${user.name} setzen`}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={m.isPending} disabled={password.length < 8} onClick={() => m.mutate()}>
            Passwort setzen
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <Field label="Neues Passwort">
          <PasswordField value={password} onChange={setPassword} />
        </Field>
        <Switch checked={mustChange} onChange={setMustChange} label="Bei nächster Anmeldung ändern lassen" />
      </div>
    </Modal>
  );
}

/**
 * SSO-Verknüpfung eines anderen Kontos übernehmen – typischer Fall: die erste SSO-Anmeldung hat wegen einer anderen
 * E-Mail-Adresse beim Anbieter ein zweites, leeres Konto angelegt. Das ausgewählte Konto gibt die Identität ab.
 */
function TakeSsoDialog({ user, users, selfId, onClose, onSaved }: { user: AdminUser; users: AdminUser[]; selfId?: string; onClose: () => void; onSaved: () => void }) {
  const candidates = useMemo(() => {
    const local = user.email.split('@')[0]!.toLowerCase();
    // Wahrscheinlichste Quelle zuerst: gleicher Name bzw. gleicher Teil vor dem @
    const score = (o: AdminUser) => (o.name.toLowerCase() === user.name.toLowerCase() ? 2 : 0) + (o.email.split('@')[0]!.toLowerCase() === local ? 1 : 0);
    return users.filter((o) => o.id !== user.id && o.ssoLinked).sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
  }, [user, users]);
  const [fromId, setFromId] = useState(candidates[0]?.id ?? '');
  const [disableSource, setDisableSource] = useState(true);
  const from = candidates.find((c) => c.id === fromId);
  const m = useMutation({
    mutationFn: () => api<{ ok: boolean; sourceDisabled: boolean }>(`/admin/users/${user.id}/take-sso`, { method: 'POST', body: { fromUserId: fromId, disableSource } }),
    onSuccess: (res) => {
      toast.success(res.sourceDisabled ? 'SSO-Verknüpfung übernommen, das andere Konto ist deaktiviert' : 'SSO-Verknüpfung übernommen');
      onSaved();
      onClose();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={`SSO-Verknüpfung für ${user.name} übernehmen`}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" loading={m.isPending} disabled={!from} onClick={() => m.mutate()}>
            Übernehmen
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Die SSO-Identität des ausgewählten Kontos wird auf <b className="text-fg">{user.email}</b> übertragen. Wer sich danach per SSO anmeldet, landet in diesem Konto. Das
          ausgewählte Konto verliert die Verknüpfung; seine Sitzungen, API-Tokens und Webhooks werden beendet.
        </p>
        <Field label="Verknüpfung übernehmen von">
          <Select value={fromId} onChange={(e) => setFromId(e.target.value)}>
            {candidates.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} – {c.email}
                {c.disabled ? ' (deaktiviert)' : ''}
              </option>
            ))}
          </Select>
        </Field>
        {from && from.id !== selfId && (
          <Switch checked={disableSource} onChange={setDisableSource} label="Ausgewähltes Konto danach deaktivieren (Daten bleiben erhalten)" />
        )}
      </div>
    </Modal>
  );
}

/* ───────────────────────────── Details ───────────────────────────── */

function UserDrawer({ user, superAdmin, tenantName, onClose }: { user: AdminUser | null; superAdmin: boolean; tenantName?: string; onClose: () => void }) {
  const { rolesFor, permLabel } = useUserRoles();
  // Konten und Sitzungen sehen nur Super-Admins
  const { data: accounts, isLoading: la } = useQuery({
    queryKey: ['admin', 'users', user?.id, 'accounts'],
    queryFn: () => api<AccountInfo[]>(`/admin/users/${user!.id}/accounts`),
    enabled: !!user && superAdmin,
  });
  const { data: sessions, isLoading: ls } = useQuery({
    queryKey: ['admin', 'users', user?.id, 'sessions'],
    queryFn: () => api<SessionInfo[]>(`/admin/users/${user!.id}/sessions`),
    enabled: !!user && superAdmin,
  });
  if (!user) return null;
  const p = user.profile;
  const profileRows = [
    ['Position', p.jobTitle],
    ['Abteilung', p.department],
    ['Firma', p.company],
    ['Telefon', p.phone],
    ['Mobil', p.mobile],
    ['Zeitzone', p.timezone],
  ].filter(([, v]) => v);

  return (
    <Drawer open onClose={onClose} title={user.name} description={user.email} width="max-w-lg">
      <div className="space-y-6">
        <div className="flex items-center gap-4">
          <Avatar name={user.name} email={user.email} src={user.avatarUrl} size={56} />
          <div className="flex flex-wrap gap-1.5">
            {user.isAdmin && <Badge tone="primary">Super-Admin</Badge>}
            {user.isGuest && <Badge tone="warning">Gast</Badge>}
            {user.disabled ? <Badge tone="danger">Deaktiviert</Badge> : <Badge tone="success">Aktiv</Badge>}
            {user.twoFactorEnabled ? (
              <Badge tone="info">2FA aktiv</Badge>
            ) : (
              <span title={user.ssoLinked ? SSO_2FA_HINT : undefined}>
                <Badge tone={user.ssoLinked ? 'neutral' : 'warning'}>ohne 2FA</Badge>
              </span>
            )}
            {user.ssoLinked && <Badge tone="info">mit SSO verknüpft</Badge>}
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <dt className="text-xs text-muted">Angelegt</dt>
            <dd>{relativeTime(user.createdAt)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Letzte Anmeldung</dt>
            <dd>{relativeTime(user.lastLoginAt, 'noch nie')}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Zuletzt aktiv</dt>
            <dd title={user.lastSeenAt ? absoluteTime(user.lastSeenAt) : undefined}>{relativeTime(user.lastSeenAt, 'noch nie')}</dd>
          </div>
          {tenantName && (
            <div>
              <dt className="text-xs text-muted">Mandant</dt>
              <dd className="truncate">{tenantName}</dd>
            </div>
          )}
          {profileRows.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-muted">{k}</dt>
              <dd className="truncate">{v}</dd>
            </div>
          ))}
        </dl>

        <section>
          <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">Rollen und Berechtigungen</h3>
          {user.isAdmin ? (
            <p className="text-sm text-muted">Super-Admin – darf alles, unabhängig von Rollen.</p>
          ) : user.isGuest ? (
            <p className="text-sm text-muted">Gast – Rollen wirken für Gäste nicht.</p>
          ) : !rolesFor(user).length ? (
            <p className="text-sm text-muted">Keine Rollen – normale Benutzerrechte.</p>
          ) : (
            <ul className="space-y-1.5">
              {rolesFor(user).map(({ role, direct, groups }) => (
                <li key={role.id} className="rounded-xl border border-border px-3 py-2 text-sm">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{role.name}</span>
                    {direct && <Badge>direkt</Badge>}
                    {groups.map((g) => (
                      <Badge key={g} tone="info">
                        über {g}
                      </Badge>
                    ))}
                  </div>
                  <div className="mt-1 text-xs text-muted">
                    {role.permissions.length ? role.permissions.map((p) => permLabel.get(p) ?? p).join(' · ') : 'Keine Berechtigungen'}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        {superAdmin && (
          <>
            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">Verbundene Konten</h3>
              {la ? (
                <Skeleton className="h-12 w-full" />
              ) : !accounts?.length ? (
                <p className="text-sm text-muted">Keine Konten.</p>
              ) : (
                <ul className="space-y-1.5">
                  {accounts.map((a) => (
                    <li key={a.id} className="flex items-center gap-2.5 rounded-xl border border-border px-3 py-2 text-sm">
                      <ColorDot color={a.color} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{a.name}</span>
                        <span className="block truncate text-xs text-muted">
                          {a.type} · {a.email}
                        </span>
                      </span>
                      {a.status !== 'ok' && <Badge tone={a.status === 'reauth' ? 'warning' : 'danger'}>{a.status === 'reauth' ? 'Neu verbinden' : 'Fehler'}</Badge>}
                      {!a.enabled && <Badge>aus</Badge>}
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <section>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">Aktive Sitzungen</h3>
              {ls ? (
                <Skeleton className="h-12 w-full" />
              ) : !sessions?.length ? (
                <p className="text-sm text-muted">Keine aktiven Sitzungen.</p>
              ) : (
                <ul className="space-y-1.5">
                  {sessions.map((s) => {
                    const ua = parseUserAgent(s.userAgent);
                    return (
                      <li key={s.id} className="rounded-xl border border-border px-3 py-2 text-sm">
                        <div className="font-medium">
                          {ua.browser} {ua.os && <span className="font-normal text-muted">auf {ua.os}</span>}
                        </div>
                        <div className="text-xs text-muted">
                          {s.ip ?? '–'} · zuletzt {relativeTime(s.lastSeenAt ?? s.createdAt)}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Drawer>
  );
}
