/**
 * Registry aller Frontend-Module. Reihenfolge = Priorität bei Erweiterungspunkten.
 */
import type { ModuleActivationContext, WebModule } from './types';
import home from '@/features/home/module';
import mail from '@/features/mail/module';
import calendar from '@/features/calendar/module';
import contacts from '@/features/contacts/module';
import tasks from '@/features/tasks/module';
import notes from '@/features/notes/module';
import files from '@/features/files/module';
import settings from '@/features/settings/module';
import ai from '@/features/ai/module';
import smime from '@/features/smime/module';
import meetings from '@/features/meetings/module';
import notifications from '@/features/notifications/module';
import admin from '@/features/admin/module';
import profile from '@/features/profile/module';
import mailcow from '@/features/mailcow/module';
import archive from '@/features/archive/module';
import search from '@/features/search/module';
import chat from '@/features/chat/module';
import triage from '@/features/triage/module';
import threecx, { phoneModule } from '@/features/threecx/module';
import timetrack from '@/features/timetrack/module';
import meet, { meetAdhocModule, meetAdminModule, meetRecordingCardModule } from '@/features/meet/module';
import transcribe from '@/features/transcribe/module';
import paperless, { paperlessAdminModule } from '@/features/paperless/module';
import bookstack, { bookstackAdminModule } from '@/features/bookstack/module';
import booking from '@/features/booking/module';
import timeline from '@/features/timeline/module';
import teaminbox from '@/features/teaminbox/module';
import serverbackup from '@/features/serverbackup/module';
import tenants from '@/features/tenants/module';
import mailtools from '@/features/mailtools/module';
import office from '@/features/office/module';
import onboarding from '@/features/onboarding/module';
import zammad, { zammadAdminModule } from '@/features/zammad/module';
import companies from '@/features/companies/module';
import checkmk, { checkmkAdminModule } from '@/features/checkmk/module';
import remote from '@/features/remote/module';
import secrets from '@/features/secrets/module';
import automations from '@/features/automations/module';
import pgp from '@/features/pgp/module';
import updates from '@/features/updates/module';

export const allModules: WebModule[] = [
  home,
  mail,
  chat,
  calendar,
  contacts,
  companies,
  phoneModule,
  tasks,
  notes,
  timetrack,
  files,
  office,
  archive,
  settings,
  search,
  profile,
  admin,
  ai,
  triage,
  smime,
  pgp,
  meetings,
  notifications,
  mailcow,
  threecx,
  meet,
  meetAdminModule,
  meetAdhocModule,
  meetRecordingCardModule,
  transcribe,
  paperless,
  paperlessAdminModule,
  bookstack,
  bookstackAdminModule,
  zammad,
  zammadAdminModule,
  checkmk,
  checkmkAdminModule,
  remote,
  secrets,
  automations,
  booking,
  timeline,
  teaminbox,
  serverbackup,
  mailtools,
  tenants,
  onboarding,
  updates,
];

/** Gäste (per Einladung): nur Chat, Anrufe, Benachrichtigungen und die passenden Einstellungen */
const GUEST_MODULES = new Set(['chat', 'meet', 'meet-recordings', 'transcribe', 'notifications', 'settings', 'profile', 'updates']);
const GUEST_SETTINGS = new Set(['general', 'info', 'profile', 'security', 'chat', 'notifications']);

export function activeModules(ctx: ModuleActivationContext): WebModule[] {
  const active = allModules.filter((m) => (!m.feature || ctx.app.features[m.feature]) && (!m.isActive || m.isActive(ctx)));
  if (!ctx.app.user?.isGuest) return active;
  return active
    .filter((m) => GUEST_MODULES.has(m.id))
    .map((m) => (m.settings ? { ...m, settings: m.settings.filter((s) => GUEST_SETTINGS.has(s.id)) } : m));
}
