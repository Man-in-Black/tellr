/** Startseite „Mein Tag“: Begrüßung, Datum und die Kacheln aller aktiven Module */
import { Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { Settings2, Sun } from 'lucide-react';
import { EmptyState } from '@/components/ui';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useAppInfo } from '@/lib/queries';
import { useExtensions } from '@/modules/context';
import { cn } from '@/lib/utils';
import { HomeSlotContext } from './HomeCard';

/** Rasterzeile und Abstand des Masonry-Rasters (px) */
const ROW = 4;
const GAP = 16;

/**
 * Kachel im Masonry-Raster: misst ihre Höhe und belegt entsprechend viele (kleine) Rasterzeilen. So rücken Kacheln
 * je Spalte nach oben auf, statt unter einer kürzeren Kachel eine Lücke bis zur höchsten der Zeile zu lassen.
 */
function MasonryItem({ wide, children }: { wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [span, setSpan] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const h = el.getBoundingClientRect().height;
      setSpan(h > 0 ? Math.ceil((h + GAP) / ROW) : 0);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div className={cn('min-w-0', wide && 'sm:col-span-2', span === 0 && 'pointer-events-none invisible absolute')} style={span ? { gridRowEnd: `span ${span}` } : undefined}>
      {/* Innerer Block wird gemessen; leere Kacheln (null) liegen unsichtbar außerhalb des Rasters, bis sie Inhalt haben */}
      <div ref={ref} className="flex flex-col [&>*]:min-w-0">
        {children}
      </div>
    </div>
  );
}

function greeting(h: number): string {
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 18) return 'Guten Tag';
  return 'Guten Abend';
}

/** Minütlich aktualisierte Uhrzeit (Begrüßung, Datum nach Mitternacht) */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

export default function HomePage() {
  const { data: app } = useAppInfo();
  const widgets = useExtensions('homeWidgets');
  const sorted = useMemo(() => [...widgets].sort((a, b) => a.order - b.order), [widgets]);
  const now = useMinute();
  const first = (app?.user?.name ?? '').trim().split(/\s+/)[0];

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-4 py-5 sm:px-6 sm:py-7">
        <header className="mb-5 flex items-end justify-between gap-3 sm:mb-7">
          <div className="min-w-0">
            <p className="text-sm font-medium text-muted">{format(now, 'EEEE, d. MMMM yyyy', { locale: de })}</p>
            <h1 className="mt-0.5 truncate text-2xl font-semibold tracking-tight sm:text-3xl">
              {greeting(now.getHours())}
              {first ? `, ${first}` : ''}
            </h1>
          </div>
          <Link
            to="/settings/general"
            className="hidden shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs text-muted hover:bg-hover hover:text-fg sm:inline-flex"
            title="Startseite in den Einstellungen festlegen"
          >
            <Settings2 className="h-3.5 w-3.5" /> Startseite
          </Link>
        </header>

        {sorted.length === 0 ? (
          <EmptyState icon={<Sun />} title="Noch nichts zu zeigen">
            Sobald Kalender, Aufgaben, Chat oder Zeiterfassung eingerichtet sind, erscheinen sie hier.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-1 items-start gap-x-4 sm:grid-cols-2 xl:grid-cols-3" style={{ gridAutoRows: `${ROW}px` }}>
            {sorted.map((w) => (
              <MasonryItem key={w.id} wide={w.wide}>
                <HomeSlotContext.Provider value={{ wide: w.wide }}>
                  <ErrorBoundary label={w.title}>
                    {/* Kacheln dürfen per lazy() nachgeladen werden */}
                    <Suspense fallback={null}>
                      <w.component />
                    </Suspense>
                  </ErrorBoundary>
                </HomeSlotContext.Provider>
              </MasonryItem>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
