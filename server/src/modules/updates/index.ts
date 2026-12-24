/**
 * Update-Hinweise: fragt alle sechs Stunden die neuesten GitHub-Releases von Tellr und Tellr Desktop ab (öffentliche
 * API, ohne Anmeldung; GitHub erfährt dabei nur die IP-Adresse des Servers). Die Oberfläche zeigt damit Admins eine
 * neuere Tellr-Version und Nutzern der Desktop-App eine neuere App-Version an.
 *
 * Quellen: UPDATE_REPO (Standard Man-in-Black/tellr), UPDATE_DESKTOP_REPO (Standard Man-in-Black/tellr-desktop).
 * Abschalten: Admin → Module bzw. TELLR_DISABLED_MODULES=updates (dann keine Abfrage bei GitHub).
 */
import { compareVersions, type UpdateInfo, type UpdateRelease } from '@tellr/shared';
import { config } from '../../config.js';
import { kv } from '../../core/db.js';
import { defineModule, type ModuleContext } from '../../core/module.js';

const INTERVAL = 6 * 60 * 60_000;
const REPO = /^[\w.-]+\/[\w.-]+$/;

const repo = (env: string, fallback: string) => {
  const v = process.env[env]?.trim();
  return v && REPO.test(v) ? v : fallback;
};

interface Stored {
  server: UpdateRelease | null;
  desktop: UpdateRelease | null;
  checkedAt: string | null;
}

let state: Stored = { server: null, desktop: null, checkedAt: null };

async function latest(name: string): Promise<UpdateRelease | null> {
  const res = await fetch(`https://api.github.com/repos/${name}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Tellr-Update-Check' },
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
  const r = (await res.json()) as { tag_name?: string; html_url?: string; published_at?: string; draft?: boolean; prerelease?: boolean };
  const version = (r.tag_name ?? '').replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+/.test(version) || r.draft || r.prerelease) return null;
  const url = typeof r.html_url === 'string' && r.html_url.startsWith('https://github.com/') ? r.html_url : `https://github.com/${name}/releases`;
  return { version, url, publishedAt: r.published_at ?? null };
}

async function check(ctx: ModuleContext) {
  const [server, desktop] = await Promise.allSettled([latest(repo('UPDATE_REPO', 'Man-in-Black/tellr')), latest(repo('UPDATE_DESKTOP_REPO', 'Man-in-Black/tellr-desktop'))]);
  state = {
    // Fehlschlag: letzten bekannten Stand behalten
    server: server.status === 'fulfilled' ? server.value : state.server,
    desktop: desktop.status === 'fulfilled' ? desktop.value : state.desktop,
    checkedAt: server.status === 'fulfilled' || desktop.status === 'fulfilled' ? new Date().toISOString() : state.checkedAt,
  };
  kv.set('updates', 'state', state);
  for (const r of [server, desktop]) if (r.status === 'rejected') ctx.log.debug({ err: r.reason }, 'Update-Prüfung fehlgeschlagen');
}

export default defineModule({
  id: 'updates',
  networkRestrictable: false,
  name: 'Update-Hinweise',
  description: 'Hinweis auf neue Versionen von Tellr (für Admins) und Tellr Desktop (für Nutzer der App) – fragt dazu GitHub ab',
  features: ['updates'],

  init(ctx) {
    state = kv.get<Stored>('updates', 'state') ?? state;
    // Etwas verzögert, damit der Start nicht auf GitHub wartet
    setTimeout(() => void check(ctx).catch(() => undefined), 30_000).unref();
    setInterval(() => void check(ctx).catch(() => undefined), INTERVAL).unref();
  },

  routes(app) {
    app.get('/', async (): Promise<UpdateInfo> => ({
      current: config.version,
      server: state.server,
      serverNewer: !!state.server && compareVersions(state.server.version, config.version) > 0,
      desktop: state.desktop,
      checkedAt: state.checkedAt,
    }));
  },
});
