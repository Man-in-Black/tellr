/**
 * Modul "imap": klassische E-Mail-Konten über IMAP (Lesen, IDLE-Push) und SMTP (Senden).
 *
 * Routen:
 *   POST /api/imap/autoconfig { email } → Servereinstellungen aus der Thunderbird-ISPDB
 */
import { defineModule } from '../../core/module.js';
import { BadRequestError } from '../../core/errors.js';
import { imapFields, setupImap } from './config.js';
import { lookupAutoconfig } from './autoconfig.js';
import { ImapMailProvider } from './provider.js';

export default defineModule({
  id: 'imap',
  name: 'IMAP/SMTP',
  description: 'E-Mail-Konten beliebiger Anbieter über IMAP und SMTP',
  accountTypes: [
    {
      type: 'imap',
      label: 'IMAP / SMTP',
      description: 'Beliebiges E-Mail-Konto (z. B. GMX, web.de, Posteo, eigener Mailserver)',
      icon: 'mail',
      capabilities: ['mail'],
      auth: 'form',
      fields: imapFields,
      setup: setupImap,
      createProviders: (ctx) => ({ mail: new ImapMailProvider(ctx) }),
    },
  ],
  routes(app) {
    // Ruft vom Benutzer gewählte Domains ab (über den SSRF-Schutz) – begrenzen
    // POST statt GET: Ein Bildverweis in einer Mail könnte ein GET mit dem Sitzungs-Cookie auslösen und Tellr so eine
    // Domain des Absenders abfragen lassen (Lesebestätigung trotz gesperrter externer Inhalte)
    app.post<{ Body: { email?: unknown } | undefined }>('/autoconfig', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 320) : '';
      if (!email.includes('@')) throw new BadRequestError('Parameter "email" fehlt oder ist ungültig');
      return lookupAutoconfig(email);
    });
  },
});
