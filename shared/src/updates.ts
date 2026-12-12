/* ───────────────────────────── Update-Hinweise ───────────────────────────── */

/** Neueste veröffentlichte Version (GitHub-Release) */
export interface UpdateRelease {
  version: string;
  /** Seite des Releases (Versionshinweise, Downloads) */
  url: string;
  publishedAt: string | null;
}

export interface UpdateInfo {
  /** Laufende Server-Version */
  current: string;
  /** Neueste Tellr-Version (null = unbekannt) */
  server: UpdateRelease | null;
  /** Neuere Tellr-Version verfügbar */
  serverNewer: boolean;
  /** Neueste Version von Tellr Desktop (Abgleich mit der App im Browser) */
  desktop: UpdateRelease | null;
  checkedAt: string | null;
}

/** Versionen vergleichen (1.26.0 < 1.26.1 < 1.27.0); Zusätze wie „-beta“ werden ignoriert */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/i, '').split(/[.-]/).slice(0, 3).map((x) => Number.parseInt(x, 10) || 0);
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
