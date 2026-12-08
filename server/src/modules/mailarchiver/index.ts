/**
 * Mail-Archiver-Integration (https://github.com/s1t5/mail-archiver):
 * Durchsuchen und Öffnen archivierter E-Mails direkt in Tellr, Anhänge laden,
 * Nachrichten als .eml herunterladen oder weiterleiten.
 *
 * Die Administration legt Instanzen an und weist sie Benutzern bzw. Gruppen zu; jeder Benutzer hinterlegt je
 * Instanz seinen persönlichen API-Schlüssel (ma_…), damit die Sichtbarkeitsregeln des Archivs gelten
 * (core/service-instances.ts). Routen nehmen die Instanz als ?instance=…, ohne Angabe gilt die erste eingerichtete.
 * MAILARCHIVER_URL wird nur bei der Übernahme des Bestands als Instanz „Standard“ angelegt.
 */
import { z } from 'zod';
import type {
  ArchiverAccount,
  ArchiverEmailDetail,
  ArchiverFolder,
  ArchiverSearchResult,
  ArchiverStats,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError } from '../../core/errors.js';
import { emlFilename } from '../../core/mime.js';
import { defineModule } from '../../core/module.js';
import { uploads } from '../../core/uploads.js';
import { parse, sendFile } from '../../routes/util.js';
import type { ArchiverClient } from './client.js';
import { archiver, migrations } from './store.js';
import { timelineSource } from './timeline.js';

type IdParams = { Params: { id: string } };

const searchSchema = z.object({
  q: z.string().max(500).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  accountId: z.coerce.number().int().positive().optional(),
  folder: z.string().max(500).optional(),
  direction: z.enum(['incoming', 'outgoing']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
  sortBy: z.enum(['sentDate', 'receivedDate', 'subject', 'from', 'to']).optional(),
  sortOrder: z.enum(['asc', 'desc']).optional(),
});

const numericId = (v: string, what = 'ID') => {
  if (!/^\d+$/.test(v)) throw new BadRequestError(`Ungültige ${what}`);
  return v;
};

/** Original (raw) bevorzugen, sonst rekonstruierte .eml */
async function loadEml(client: ArchiverClient, id: string) {
  try {
    return await client.binary(`emails/${id}/raw`);
  } catch (err) {
    if (err instanceof AppError && err.status === 404) return client.binary(`emails/${id}/eml`);
    throw err;
  }
}

export default defineModule({
  id: 'mailarchiver',
  configSections: archiver.configSections,
  name: 'Mail-Archiver',
  permissions: [{ kind: 'config', description: 'Mail-Archiver-Instanzen anlegen und Benutzern/Gruppen zuweisen, Modul ein-/ausschalten, Verbindung testen' }],
  description: 'Archivierte E-Mails aus Mail-Archiver durchsuchen und öffnen',
  migrations,
  /** Bestand einmalig an die aktuelle Admin-URL binden (nur nötig, wenn diese aus der Umgebung stammt), Quelle für den Zeitstrahl */
  init(ctx) {
    archiver.migrateLegacy();
    // Archivierte Mails im Kontakt-Zeitstrahl
    ctx.hooks.timelineSources.push(timelineSource());
  },
  /** Feature-Flag nur, wenn der Admin die Anbindung aktiviert hat */
  get features() {
    try {
      return archiver.enabled() ? ['mailarchiver'] : [];
    } catch {
      return [];
    }
  },

  routes(app) {
    // Instanzen (Administration), persönliche Zugangsdaten je Instanz, eigene Instanzen
    archiver.routes(app);

    app.get('/me/status', async (req): Promise<ArchiverStats> => archiver.client(req.user.id, archiver.instanceParam(req)).json<ArchiverStats>('stats'));

    /* ═════════════════════════════ Archiv durchsuchen ═════════════════════════════ */

    app.get('/accounts', async (req): Promise<ArchiverAccount[]> => archiver.client(req.user.id, archiver.instanceParam(req)).json<ArchiverAccount[]>('accounts'));

    app.get<IdParams>('/accounts/:id/folders', async (req): Promise<ArchiverFolder[]> =>
      archiver.client(req.user.id, archiver.instanceParam(req)).json<ArchiverFolder[]>(`accounts/${numericId(req.params.id, 'Konto-ID')}/folders`),
    );

    app.get('/emails', async (req): Promise<ArchiverSearchResult> => {
      const q = parse(searchSchema, req.query);
      return archiver.client(req.user.id, archiver.instanceParam(req)).json<ArchiverSearchResult>('emails', q);
    });

    app.get<IdParams>('/emails/:id', async (req): Promise<ArchiverEmailDetail> =>
      archiver.client(req.user.id, archiver.instanceParam(req)).json<ArchiverEmailDetail>(`emails/${numericId(req.params.id)}`),
    );

    app.get<IdParams & { Params: { aid: string }; Querystring: { inline?: string } }>('/emails/:id/attachments/:aid', async (req, reply) => {
      const file = await archiver.client(req.user.id, archiver.instanceParam(req)).binary(`emails/${numericId(req.params.id)}/attachments/${numericId(req.params.aid, 'Anhang-ID')}`);
      return sendFile(reply, { filename: file.filename ?? `anhang-${req.params.aid}`, contentType: file.contentType, data: file.data }, req.query.inline === '1');
    });

    app.get<IdParams>('/emails/:id/eml', async (req, reply) => {
      const id = numericId(req.params.id);
      const file = await loadEml(archiver.client(req.user.id, archiver.instanceParam(req)), id);
      return sendFile(reply, { filename: await emlFilename(file.data, `archiv-${id}`), contentType: 'message/rfc822', data: file.data });
    });

    /** Nachricht als .eml-Upload bereitstellen (zum Weiterleiten als Anhang) */
    app.post<IdParams>('/emails/:id/to-upload', async (req) => {
      const id = numericId(req.params.id);
      const file = await loadEml(archiver.client(req.user.id, archiver.instanceParam(req)), id);
      return uploads.save(req.user.id, await emlFilename(file.data, `archiv-${id}`), 'message/rfc822', file.data);
    });
  },
});
