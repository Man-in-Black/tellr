/**
 * Berechtigungen aus Rollen (siehe PermissionInfo in @tellr/shared). Super-Admins dürfen alles, Gäste nichts.
 * Nur für die Anzeige – der Server prüft jede Anfrage selbst.
 */
import type { User } from '@tellr/shared';
import type { AdminSection } from '@/modules/types';

/** Hat der Benutzer eine der Berechtigungen (z. B. can(user, 'mailcow.manage'))? */
export function can(user: User | null | undefined, ...perms: string[]): boolean {
  if (!user || user.isGuest) return false;
  if (user.isAdmin) return true;
  return perms.some((p) => user.permissions?.includes(p));
}

/** Darf der Benutzer den Admin-Bereich öffnen (Super-Admin oder mindestens eine Berechtigung)? */
export function hasAdminAccess(user: User | null | undefined): boolean {
  return !!user && !user.isGuest && (user.isAdmin || !!user.permissions?.length);
}

/** Sichtbare Abschnitte des Admin-Bereichs */
export function canSeeAdminSection(user: User | null | undefined, section: AdminSection): boolean {
  if (user?.isAdmin) return true;
  if (!section.permission) return false;
  return can(user, ...(Array.isArray(section.permission) ? section.permission : [section.permission]));
}
