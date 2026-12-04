import { useEffect, useState } from 'react';
import type { UserSettings } from '@tellr/shared';

/** Setzt die Klasse "dark" am <html>-Element gemäß Einstellung (inkl. Systemmodus). */
export function useApplyTheme(theme: UserSettings['theme'], density: UserSettings['density']) {
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', dark);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  useEffect(() => {
    document.body.classList.toggle('density-compact', density === 'compact');
  }, [density]);
}

/** Ist Tellr gerade dunkel? Folgt der Klasse "dark" am <html>-Element (auch im Systemmodus). */
export function useIsDarkTheme(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const root = document.documentElement;
    const update = () => setDark(root.classList.contains('dark'));
    update();
    const mo = new MutationObserver(update);
    mo.observe(root, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);
  return dark;
}
