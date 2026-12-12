/**
 * Liste aller Server-Module. Neue Module hier eintragen.
 * Einzelne Module lassen sich per TELLR_DISABLED_MODULES=id1,id2 abschalten.
 */
import type { ServerModule } from '../core/module.js';
import microsoft from './microsoft/index.js';
import google from './google/index.js';
import imap from './imap/index.js';
import dav from './dav/index.js';
import smime from './smime/index.js';
import ai from './ai/index.js';
import notifications from './notifications/index.js';
import mailcow from './mailcow/index.js';
import mailarchiver from './mailarchiver/index.js';
import search from './search/index.js';
import chat from './chat/index.js';
import triage from './triage/index.js';
import threecx from './threecx/index.js';
import timetrack from './timetrack/index.js';
import meet from './meet/index.js';
import paperless from './paperless/index.js';
import localtasks from './localtasks/index.js';
import bookstack from './bookstack/index.js';
import notes from './notes/index.js';
import booking from './booking/index.js';
import timeline from './timeline/index.js';
import teaminbox from './teaminbox/index.js';
import backup from './backup/index.js';
import transcribe from './transcribe/index.js';
import mailtools from './mailtools/index.js';
import office from './office/index.js';
import tenantsModule from './tenants/index.js';
import zammad from './zammad/index.js';
import companies from './companies/index.js';
import checkmk from './checkmk/index.js';
import remote from './remote/index.js';
import secrets from './secrets/index.js';
import automations from './automations/index.js';
import pgp from './pgp/index.js';
import updates from './updates/index.js';

export const allModules: ServerModule[] = [microsoft, google, imap, dav, smime, ai, notifications, mailcow, mailarchiver, search, chat, triage, threecx, timetrack, meet, paperless, localtasks, bookstack, notes, booking, timeline, teaminbox, backup, transcribe, mailtools, office, zammad, companies, checkmk, remote, secrets, automations, pgp, updates, tenantsModule];
