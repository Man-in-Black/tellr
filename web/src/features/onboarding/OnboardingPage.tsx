/**
 * Einrichtungsassistent unter /onboarding: links alle Schritte nach Gruppen mit Fortschritt, rechts die Anleitung
 * des gewählten Schritts und darunter der echte Einstellungsabschnitt – eingestellt wird also genau wie unter
 * Einstellungen, nur geführt. Der Fortschritt liegt in den Benutzereinstellungen (siehe state.ts).
 */
import { useEffect, useMemo, useRef } from 'react';
import { Navigate, NavLink, Route, Routes, useMatch, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, Circle, CircleDashed, Lightbulb, PartyPopper, Rocket, SkipForward } from 'lucide-react';
import { Badge, Button, EmptyState, Progress, Select, useConfirm } from '@/components/ui';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { useAppInfo } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { useNavItems, useShellActions, useSidePanels } from '@/layout/shell-helpers';
import { useOnboarding, type StepStatus } from './state';
import { GROUPS, useOnboardingProgress, type OnboardingProgress, type OnboardingStep } from './steps';
import { rememberOnboardingStep, resumeTarget } from './resume';

export default function OnboardingPage() {
  const ob = useOnboarding();
  const progress = useOnboardingProgress(ob.state);
  const { update, stored, loaded } = ob;

  // Erstes Öffnen (neues Konto) bzw. Start durch ein Bestandskonto: als begonnen speichern
  useEffect(() => {
    if (!loaded) return;
    if (!stored) void update((s) => ({ ...s, status: 'active' }));
    else if (stored.status === 'legacy') void update((s) => ({ ...s, status: 'active', hideReminder: false }));
  }, [loaded, stored, update]);

  if (!loaded) return null;

  return (
    <div className="flex h-full flex-col md:flex-row">
      <Sidebar progress={progress} />
      <div className="min-h-0 min-w-0 flex-1 overflow-auto">
        <Routes>
          <Route index element={<Start progress={progress} />} />
          <Route path="done" element={<Finish progress={progress} />} />
          <Route path=":stepId/*" element={<StepRoute progress={progress} />} />
        </Routes>
      </div>
    </div>
  );
}

/* ═════════════════════════════ Schrittliste links ═════════════════════════════ */

function StatusIcon({ status, className }: { status: StepStatus; className?: string }) {
  if (status === 'done') return <CheckCircle2 className={cn('h-4 w-4 shrink-0 text-success', className)} />;
  if (status === 'skipped') return <CircleDashed className={cn('h-4 w-4 shrink-0 text-warning', className)} />;
  return <Circle className={cn('h-4 w-4 shrink-0 text-subtle', className)} />;
}

function Sidebar({ progress }: { progress: OnboardingProgress }) {
  const navigate = useNavigate();
  const { update } = useOnboarding();
  const { confirm, dialog } = useConfirm();
  // Die Leiste liegt außerhalb der Schritt-Route – den Schritt daher aus dem Pfad lesen
  const stepId = useMatch('/onboarding/:stepId/*')?.params.stepId;

  const finishAll = async () => {
    const open = progress.remaining.filter((s) => progress.statusOf(s.id) === 'open');
    const ok = await confirm(
      open.length > 0
        ? `${open.length} offene Punkte werden übersprungen. Sie bleiben links oben als Erinnerung, bis du sie erledigst – fortsetzen kannst du jederzeit dort oder unter Einstellungen → Einrichtung.`
        : 'Die Einrichtung wird abgeschlossen. Übersprungene Punkte bleiben links oben als Erinnerung.',
    );
    if (!ok) return;
    void update((s) => {
      const steps = { ...s.steps };
      for (const st of open) steps[st.id] = 'skipped';
      return { ...s, status: 'finished', steps };
    });
    navigate('/');
  };

  return (
    <aside className="shrink-0 border-b border-border bg-sidebar md:flex md:w-72 md:flex-col md:border-b-0 md:border-r">
      {dialog}
      <div className="px-4 pb-3 pt-4 md:px-5 md:pt-6">
        <div className="flex items-center gap-2.5">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-soft text-primary">
            <Rocket className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold tracking-tight">Einrichtung</div>
            <div className="text-xs text-muted">
              {progress.done} von {progress.total} erledigt
            </div>
          </div>
        </div>
        <Progress value={progress.done} max={progress.total} tone={progress.done === progress.total ? 'success' : 'primary'} className="mt-3" />
        {/* Mobil: Auswahl statt Liste */}
        <Select className="mt-3 md:hidden" value={stepId ?? ''} onChange={(e) => navigate(e.target.value ? `/onboarding/${e.target.value}` : '/onboarding')} aria-label="Schritt wählen">
          <option value="">Willkommen</option>
          {progress.steps.map((s) => (
            <option key={s.id} value={s.id}>
              {progress.statusOf(s.id) === 'done' ? '✓ ' : progress.statusOf(s.id) === 'skipped' ? '↷ ' : ''}
              {s.label}
            </option>
          ))}
        </Select>
      </div>

      <nav className="hidden min-h-0 flex-1 overflow-y-auto px-3 pb-3 md:block">
        {GROUPS.map((g) => {
          const items = progress.steps.filter((s) => s.group === g.id);
          if (!items.length) return null;
          return (
            <div key={g.id} className="mb-2">
              <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wide text-subtle">{g.label}</div>
              {items.map((s) => (
                <NavLink
                  key={s.id}
                  to={`/onboarding/${s.id}`}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm transition-colors',
                      isActive ? 'bg-surface font-medium text-fg shadow-soft ring-1 ring-border' : 'text-muted hover:bg-hover hover:text-fg',
                    )
                  }
                >
                  <StatusIcon status={progress.statusOf(s.id)} />
                  <span className="min-w-0 flex-1 truncate">{s.label}</span>
                  {s.guide.optional && progress.statusOf(s.id) !== 'done' && <span className="text-[10px] text-subtle">optional</span>}
                </NavLink>
              ))}
            </div>
          );
        })}
      </nav>

      <div className="flex gap-2 border-t border-border p-3 md:flex-col">
        <Button size="sm" className="flex-1 justify-center md:w-full" onClick={() => navigate('/')}>
          Später fortsetzen
        </Button>
        <Button size="sm" variant="ghost" className="flex-1 justify-center md:w-full" onClick={() => void finishAll()}>
          Einrichtung abschließen
        </Button>
      </div>
    </aside>
  );
}

/* ═════════════════════════════ Begrüßung ═════════════════════════════ */

function Start({ progress }: { progress: OnboardingProgress }) {
  const { state } = useOnboarding();
  const navigate = useNavigate();
  const { data: app } = useAppInfo();
  const begun = !!state.current || Object.keys(state.steps).length > 0;
  if (begun) return <Navigate to={`/onboarding/${resumeTarget(state, progress)}`} replace />;
  const first = progress.steps[0];
  const firstName = app?.user?.name?.split(' ')[0];

  return (
    <div className="mx-auto max-w-2xl animate-fade-in px-4 py-10 md:px-10 md:py-16">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary">
        <Rocket className="h-6 w-6" />
      </span>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight">Willkommen bei Tellr{firstName ? `, ${firstName}` : ''}!</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        Tellr bündelt E-Mail, Kalender, Kontakte, Aufgaben, Chat, Telefonie und vieles mehr an einem Ort. Dieser Assistent führt dich
        einmal durch alles, was du für dich einrichten kannst – {progress.total} Punkte, jeder mit einer kurzen Erklärung.
      </p>
      <ul className="mt-6 space-y-3 text-sm">
        <Tip>Oben steht bei jedem Punkt, worum es geht und was du tun kannst – darunter stellst du es direkt ein.</Tip>
        <Tip>
          Mit <b>Erledigt</b> geht es zum nächsten Punkt. Was du (noch) nicht brauchst, <b>überspringst</b> du einfach.
        </Tip>
        <Tip>
          Dein Fortschritt wird gespeichert. Mit <b>Später fortsetzen</b> machst du jederzeit Pause – links oben in der Leiste siehst du, was noch offen
          ist, und kommst mit einem Klick zurück. Auch unter Einstellungen → Einrichtung.
        </Tip>
      </ul>
      <div className="mt-8 flex flex-wrap gap-2">
        <Button variant="primary" size="lg" onClick={() => first && navigate(`/onboarding/${first.id}`)} icon={<ArrowRight className="h-4 w-4" />}>
          Los geht&apos;s
        </Button>
        <Button size="lg" variant="ghost" onClick={() => navigate('/')}>
          Später
        </Button>
      </div>
    </div>
  );
}

function Tip({ children }: { children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
      <span className="leading-relaxed text-fg/90">{children}</span>
    </li>
  );
}

/* ═════════════════════════════ Ein Schritt ═════════════════════════════ */

function StepRoute({ progress }: { progress: OnboardingProgress }) {
  const { stepId } = useParams();
  const step = progress.steps.find((s) => s.id === stepId);
  if (!step) return <EmptyState title="Diesen Punkt gibt es nicht (mehr)">Vielleicht wurde das zugehörige Modul abgeschaltet.</EmptyState>;
  return <StepView key={step.id} step={step} progress={progress} />;
}

function StepView({ step, progress }: { step: OnboardingStep; progress: OnboardingProgress }) {
  const navigate = useNavigate();
  const { state, update } = useOnboarding();
  const status = progress.statusOf(step.id);
  const configured = progress.isConfigured(step.id);
  const idx = progress.steps.findIndex((s) => s.id === step.id);
  const group = GROUPS.find((g) => g.id === step.group);
  const root = useRef<HTMLDivElement>(null);

  // Neuer Schritt beginnt oben (der Bildlauf gehört dem umgebenden Bereich und bliebe sonst stehen)
  useEffect(() => {
    root.current?.parentElement?.scrollTo({ top: 0 });
  }, [step.id]);

  // Zuletzt geöffneten Schritt merken (Fortsetzen) – auch für die Rückkehr nach einer Anmeldung beim Anbieter
  useEffect(() => {
    if (state.current !== step.id) void update((s) => ({ ...s, current: step.id }));
    return rememberOnboardingStep(step.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step.id]);

  /** Nächster offener Schritt nach diesem (ringsum), sonst der nächste übersprungene, sonst die Abschlussseite */
  const goNext = () => {
    const n = progress.steps.length;
    for (const wanted of ['open', 'skipped'] as const) {
      for (let i = 1; i < n; i++) {
        const s = progress.steps[(idx + i) % n];
        if (progress.statusOf(s.id) === wanted) return navigate(`/onboarding/${s.id}`);
      }
    }
    navigate('/onboarding/done');
  };

  const mark = (value: 'done' | 'skipped' | null) =>
    update((s) => {
      const steps = { ...s.steps };
      if (value) steps[step.id] = value;
      else delete steps[step.id];
      return { ...s, steps };
    });

  const prev = idx > 0 ? progress.steps[idx - 1] : null;
  const Section = step.component;

  return (
    <div ref={root} className="flex min-h-full flex-col">
      <div className="mx-auto w-full max-w-5xl flex-1 animate-fade-in px-4 py-6 md:px-10 md:py-8">
        {/* Anleitung */}
        <div className="mb-6 rounded-2xl border border-primary/25 bg-primary-soft/60 p-5">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <span>
              Schritt {idx + 1} von {progress.total}
            </span>
            {group && <span>· {group.label}</span>}
            {step.guide.optional && <Badge tone="neutral">optional</Badge>}
            {status === 'done' && <Badge tone="success">{configured && state.steps[step.id] !== 'done' ? 'bereits eingerichtet' : 'erledigt'}</Badge>}
            {status === 'skipped' && <Badge tone="warning">übersprungen</Badge>}
          </div>
          <div className="mt-2 flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface text-primary shadow-soft">
              {step.icon ? <step.icon className="h-[18px] w-[18px]" /> : <Lightbulb className="h-[18px] w-[18px]" />}
            </span>
            <div className="min-w-0">
              <h1 className="text-lg font-semibold tracking-tight">{step.label}</h1>
              <p className="mt-1 text-sm leading-relaxed text-fg/90">{step.guide.intro}</p>
            </div>
          </div>
          {step.guide.points && step.guide.points.length > 0 && (
            <ul className="mt-3 space-y-1.5 pl-12 text-sm">
              {step.guide.points.map((p, i) => (
                <li key={i} className="flex gap-2 leading-relaxed text-fg/85">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-primary" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Der echte Einstellungsabschnitt bzw. der Rundgang */}
        <ErrorBoundary key={step.id} label={step.label}>
          {Section ? <Section /> : <Tour />}
        </ErrorBoundary>
      </div>

      {/* Navigation */}
      <div className="sticky bottom-0 z-10 border-t border-border bg-surface/90 backdrop-blur-xl">
        <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-2 px-4 py-3 md:px-10">
          <Button
            variant="ghost"
            icon={<ArrowLeft className="h-4 w-4" />}
            onClick={() => navigate(prev ? `/onboarding/${prev.id}` : '/onboarding')}
            disabled={!prev}
          >
            Zurück
          </Button>
          {state.steps[step.id] && (
            <button type="button" className="hidden text-xs text-muted hover:text-fg hover:underline sm:inline" onClick={() => void mark(null)}>
              Als offen markieren
            </button>
          )}
          <div className="flex-1" />
          {status !== 'done' && (
            <Button
              icon={<SkipForward className="h-4 w-4" />}
              onClick={() => {
                void mark('skipped');
                goNext();
              }}
            >
              Überspringen
            </Button>
          )}
          <Button
            variant="primary"
            icon={<Check className="h-4 w-4" />}
            onClick={() => {
              if (state.steps[step.id] !== 'done') void mark('done');
              goNext();
            }}
          >
            {status === 'done' ? 'Weiter' : 'Erledigt – weiter'}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* ═════════════════════════════ Rundgang ═════════════════════════════ */

function Tour() {
  const { main } = useNavItems();
  const panels = useSidePanels();
  const actions = useShellActions().filter((a) => !a.sidePanel);
  const groups = useMemo(
    () => [
      {
        title: 'Deine Bereiche',
        hint: 'Links in der Leiste – jeder Bereich ist eine eigene Seite.',
        items: main.map((n) => ({ key: n.path, icon: n.icon, label: n.label, description: n.description })),
      },
      {
        title: 'Seitenleiste rechts',
        hint: 'Am rechten Rand: klappt neben dem aktuellen Bereich auf, z. B. um beim Schreiben einer Mail in den Kalender zu schauen. Angepinnt bleibt sie offen, und der Inhalt rückt zur Seite.',
        items: panels.map((p) => ({ key: `p:${p.id}`, icon: p.icon, label: (p.actionLabel ?? p.label).replace(/-Leiste$/, ''), description: p.description })),
      },
      {
        title: 'Schnellaktionen',
        hint: 'Links in der Leiste unter den Bereichen und in der Befehlspalette (Strg + K).',
        items: actions.map((a) => ({ key: `a:${a.id}`, icon: a.icon, label: a.label, description: a.description })),
      },
    ],
    [main, panels, actions],
  );
  return (
    <div className="space-y-8">
      {groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <section key={g.title}>
            <h2 className="text-sm font-semibold">{g.title}</h2>
            <p className="mb-3 mt-0.5 text-xs text-muted">{g.hint}</p>
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {g.items.map((i) => (
                <div key={i.key} className="flex gap-3 rounded-2xl border border-border bg-surface p-4 shadow-card">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary-soft text-primary">
                    <i.icon className="h-[18px] w-[18px]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-medium">{i.label}</div>
                    {i.description && <p className="mt-0.5 text-xs leading-relaxed text-muted">{i.description}</p>}
                  </div>
                </div>
              ))}
            </div>
          </section>
        ))}
    </div>
  );
}

/* ═════════════════════════════ Abschluss ═════════════════════════════ */

function Finish({ progress }: { progress: OnboardingProgress }) {
  const navigate = useNavigate();
  const { update } = useOnboarding();
  const left = progress.remaining;
  const close = () => {
    void update((s) => ({ ...s, status: 'finished', current: null }));
    navigate('/');
  };
  return (
    <div className="mx-auto max-w-2xl animate-fade-in px-4 py-10 md:px-10 md:py-16">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-success/15 text-success">
        <PartyPopper className="h-6 w-6" />
      </span>
      <h1 className="mt-5 text-2xl font-semibold tracking-tight">{left.length ? 'Fast geschafft!' : 'Alles eingerichtet!'}</h1>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        {left.length
          ? `Du hast ${progress.done} von ${progress.total} Punkten erledigt. Die übrigen bleiben links oben als Erinnerung, bis du sie erledigst – oder du machst gleich hier weiter.`
          : 'Du hast alle Punkte durch. Ändern kannst du alles jederzeit unter Einstellungen.'}
      </p>
      {left.length > 0 && (
        <div className="mt-6 divide-y divide-border rounded-2xl border border-border bg-surface shadow-card">
          {left.map((s) => (
            <NavLink key={s.id} to={`/onboarding/${s.id}`} className="flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-hover">
              <StatusIcon status={progress.statusOf(s.id)} />
              <span className="flex-1">{s.label}</span>
              <span className="text-xs text-muted">{progress.statusOf(s.id) === 'skipped' ? 'übersprungen' : 'offen'}</span>
              <ArrowRight className="h-4 w-4 text-subtle" />
            </NavLink>
          ))}
        </div>
      )}
      <div className="mt-8">
        <Button variant="primary" size="lg" onClick={close}>
          Zu Tellr
        </Button>
      </div>
    </div>
  );
}
