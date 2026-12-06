import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import type { LinkOpenMode, UserSettings } from '@tellr/shared';
import { errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { Link } from 'react-router-dom';
import { useAppInfo, useProfile, useSettings, useUpdateSettings } from '@/lib/queries';
import { Button, Input, Select, Switch, Tabs } from '@/components/ui';
import { canRegisterMailtoHandler, registerMailtoHandler } from '@/features/mail/mailto';
import { Card, SavedIndicator, SectionHeader, SettingRow } from '../ui';
import { LINK_MODE_LABELS, linkPolicy } from '../link-mode';
import { useModules } from '@/modules/context';
import { useStartPage, type StartPage } from '@/features/home/start-page';

/** Startseite nach dem Anmelden bzw. beim Öffnen von Tellr: Mail oder „Mein Tag“ */
function StartPageRow({ onSaved }: { onSaved: () => void }) {
  const hasHome = useModules().some((m) => m.id === 'home');
  const { startPage, setStartPage } = useStartPage();
  if (!hasHome) return null;
  return (
    <SettingRow label="Startseite" hint="Was beim Öffnen von Tellr zuerst erscheint – „Mein Tag“ zeigt Termine, fällige Aufgaben, wichtige Mails, Chats und Zeiten auf einen Blick.">
      <Tabs<StartPage>
        value={startPage}
        onChange={(v) =>
          void setStartPage(v).then(onSaved, (err: unknown) => {
            toast.error(errorMessage(err));
          })
        }
        tabs={[
          { value: 'mail', label: 'Mail' },
          { value: 'home', label: 'Mein Tag' },
        ]}
      />
    </SettingRow>
  );
}

const MARK_READ_HINTS: Record<UserSettings['markReadMode'], string> = {
  delay: 'Wenn eine Nachricht im Lesebereich angezeigt wird',
  leave: 'Erst wenn eine andere Nachricht geöffnet oder die Ansicht geschlossen wird',
  manual: 'Nur über „Als gelesen markieren" bzw. die Taste U',
};

/** Sekunden-Eingabe, die erst beim Verlassen bzw. mit Enter speichert */
function DelayInput({ value, onCommit }: { value: number; onCommit: (v: number) => void }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const n = draft.trim() === '' ? NaN : Math.round(Number(draft.replace(',', '.')));
    const v = Number.isFinite(n) ? Math.min(Math.max(n, 0), 600) : value;
    setDraft(String(v));
    if (v !== value) onCommit(v);
  };
  return (
    <label className="flex items-center gap-2 text-sm text-muted">
      <span>nach</span>
      <Input
        type="number"
        inputMode="numeric"
        min={0}
        max={600}
        step={1}
        className="w-20 text-right"
        value={draft}
        aria-label="Verzögerung in Sekunden"
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <span>{draft.trim() === '1' ? 'Sekunde' : 'Sekunden'}</span>
      {draft.trim() === '0' && <span className="text-xs">(sofort)</span>}
    </label>
  );
}

/** Desktop-App als E-Mail-Programm des Systems festlegen */
function DesktopMailtoRow({ app }: { app: NonNullable<typeof desktop> }) {
  const [isDefault, setIsDefault] = useState<boolean | null>(null);
  useEffect(() => {
    void app.isDefaultMailClient().then(setIsDefault, () => setIsDefault(false));
  }, [app]);
  const register = async () => {
    try {
      const ok = await app.setDefaultMailClient();
      if (app.platform === 'win32') {
        toast.info('Bitte in den Windows-Einstellungen Tellr für E-Mail wählen');
        return;
      }
      setIsDefault(ok ? await app.isDefaultMailClient() : false);
    } catch (err) {
      toast.error('Konnte nicht festgelegt werden', { description: errorMessage(err) });
    }
  };
  return (
    <SettingRow
      label="E-Mail-Links (mailto:)"
      hint={
        isDefault
          ? 'Die Tellr-App ist das E-Mail-Programm des Systems – mailto:-Links aus anderen Programmen öffnen eine neue Nachricht in Tellr'
          : 'Die Tellr-App als E-Mail-Programm des Systems festlegen – mailto:-Links aus anderen Programmen öffnen dann eine neue Nachricht in Tellr'
      }
    >
      <Button className="w-full justify-center" disabled={!!isDefault} onClick={() => void register()}>
        {isDefault ? 'Festgelegt' : 'Tellr-App verwenden'}
      </Button>
    </SettingRow>
  );
}

/** Tellr im Browser als Programm für mailto:-Links anmelden */
function MailtoRow() {
  if (desktop) return <DesktopMailtoRow app={desktop} />;
  const supported = canRegisterMailtoHandler();
  const register = () => {
    try {
      registerMailtoHandler();
      toast.info('Bitte im Browser bestätigen', {
        description: 'Je nach Browser erscheint dazu ein Hinweis oder Symbol in der Adressleiste.',
      });
    } catch (err) {
      toast.error('Konnte nicht angemeldet werden', { description: errorMessage(err) });
    }
  };
  return (
    <SettingRow
      label="E-Mail-Links (mailto:)"
      hint={
        supported
          ? 'Tellr im Browser als Programm für E-Mail-Links festlegen – Klicks auf mailto:-Links auf anderen Seiten öffnen dann eine neue Nachricht in Tellr'
          : 'Dieser Browser unterstützt das Festlegen nicht (oder die Seite läuft ohne HTTPS). Links in Tellr selbst öffnen trotzdem eine neue Nachricht.'
      }
    >
      <Button className="w-full justify-center" disabled={!supported} onClick={register}>
        Tellr verwenden
      </Button>
    </SettingRow>
  );
}

const LINK_MODE_HINTS: Record<LinkOpenMode, string> = {
  ask: 'Bei jedem Klick auf einen fremden Link fragt die Tellr-App, ob er im Browser oder in der Sandbox geöffnet wird.',
  browser: 'Fremde Links öffnen im Standardbrowser des Systems.',
  sandbox:
    'Fremde Links öffnen in einem abgeschotteten Fenster der Tellr-App: eigene Sitzung ohne Cookies, Anmeldungen, Downloads und Berechtigungen, die beim Schließen gelöscht wird. Von dort lässt sich der Link jederzeit im Browser öffnen.',
};

/** Fremde Links in der Desktop-App: Browser, Sandbox oder nachfragen */
function LinkModeRow({ value, onChange }: { value: UserSettings['linkOpenMode']; onChange: (v: UserSettings['linkOpenMode']) => void }) {
  const { data: app } = useAppInfo();
  const policy = linkPolicy(app);
  const current = value === 'default' || !value ? 'default' : value;
  const effective: LinkOpenMode = policy.enforced || current === 'default' ? policy.mode : current;
  const appHint = !desktop
    ? ' Gilt in der Tellr-App für den Desktop; im Browser öffnet der Browser selbst die Links.'
    : !desktop.setLinkMode
      ? ' Diese Version der Tellr-App kennt die Einstellung noch nicht – bitte auf Tellr Desktop 1.1.0 oder neuer aktualisieren.'
      : '';
  return (
    <SettingRow
      label="Links öffnen"
      hint={`${policy.enforced ? 'Vom Administrator festgelegt. ' : ''}${LINK_MODE_HINTS[effective]}${appHint}`}
    >
      <Select
        value={policy.enforced ? 'default' : current}
        disabled={policy.enforced}
        onChange={(e) => onChange(e.target.value as UserSettings['linkOpenMode'])}
      >
        <option value="default">{policy.enforced ? LINK_MODE_LABELS[policy.mode] : `Vorgabe (${LINK_MODE_LABELS[policy.mode]})`}</option>
        {!policy.enforced &&
          (Object.keys(LINK_MODE_LABELS) as LinkOpenMode[]).map((m) => (
            <option key={m} value={m}>
              {LINK_MODE_LABELS[m]}
            </option>
          ))}
      </Select>
    </SettingRow>
  );
}

const HOUR_PAD_CHOICES = [0, 1, 2, 3, 4];

/** Kalender: sichtbare Stunden in Tages-/Wochenansicht (ganzer Tag oder Arbeitszeit ± Puffer) */
function CalendarCard({ set }: { set: (patch: Partial<UserSettings>) => void }) {
  const { settings } = useSettings();
  const hasCalendar = useModules().some((m) => m.id === 'calendar');
  const guest = !!useAppInfo().data?.user?.isGuest;
  const { data: profile } = useProfile(hasCalendar && !guest);
  if (!hasCalendar || guest) return null;
  const ch = settings.calendarHours;
  const hasHours = !!profile?.profile.workingHours?.length;
  const setHours = (patch: Partial<UserSettings['calendarHours']>) => set({ calendarHours: { ...ch, ...patch } });
  return (
    <Card title="Kalender">
      <SettingRow
        label="Sichtbare Stunden"
        hint={
          hasHours ? (
            'Tag und Woche zeigen nur deine Arbeitszeit plus Puffer – Termine außerhalb erweitern den Bereich.'
          ) : (
            <>
              Dafür zuerst die{' '}
              <Link to="/settings/profile" className="text-primary hover:underline">
                Arbeitszeiten im Profil
              </Link>{' '}
              hinterlegen.
            </>
          )
        }
      >
        <Select value={ch.mode} onChange={(e) => setHours({ mode: e.target.value as UserSettings['calendarHours']['mode'] })}>
          <option value="all">Ganzer Tag</option>
          <option value="work">Arbeitszeit</option>
        </Select>
      </SettingRow>
      {ch.mode === 'work' && (
        <>
          <SettingRow label="Davor anzeigen" hint="Stunden vor Arbeitsbeginn">
            <Select value={ch.before} onChange={(e) => setHours({ before: Number(e.target.value) })}>
              {HOUR_PAD_CHOICES.map((h) => (
                <option key={h} value={h}>
                  {h === 0 ? 'nichts' : `${h} Std.`}
                </option>
              ))}
            </Select>
          </SettingRow>
          <SettingRow label="Danach anzeigen" hint="Stunden nach Arbeitsende">
            <Select value={ch.after} onChange={(e) => setHours({ after: Number(e.target.value) })}>
              {HOUR_PAD_CHOICES.map((h) => (
                <option key={h} value={h}>
                  {h === 0 ? 'nichts' : `${h} Std.`}
                </option>
              ))}
            </Select>
          </SettingRow>
        </>
      )}
    </Card>
  );
}

export function GeneralSection() {
  const { settings } = useSettings();
  const update = useUpdateSettings();
  const [saved, setSaved] = useState(0);
  const [newTrusted, setNewTrusted] = useState('');

  const set = (patch: Partial<UserSettings>) =>
    update.mutate(patch, {
      onSuccess: () => setSaved((n) => n + 1),
      onError: (err) => toast.error(errorMessage(err)),
    });

  // Alte Einstellung: negative Verzögerung bedeutete „nie"
  const readMode: UserSettings['markReadMode'] = settings.markReadDelaySec < 0 ? 'manual' : (settings.markReadMode ?? 'delay');

  const addTrusted = () => {
    const v = newTrusted.trim().toLowerCase();
    if (!v) return;
    if (!settings.trustedSenders.includes(v)) set({ trustedSenders: [...settings.trustedSenders, v] });
    setNewTrusted('');
  };

  return (
    <div className="space-y-5">
      <SectionHeader title="Allgemein" description="Darstellung und Verhalten von Tellr. Änderungen werden sofort gespeichert." actions={<SavedIndicator trigger={saved} />} />

      <Card title="Darstellung">
        <StartPageRow onSaved={() => setSaved((n) => n + 1)} />
        <SettingRow label="Farbschema">
          <Tabs
            value={settings.theme}
            onChange={(v) => set({ theme: v })}
            tabs={[
              { value: 'system', label: 'System' },
              { value: 'light', label: 'Hell' },
              { value: 'dark', label: 'Dunkel' },
            ]}
          />
        </SettingRow>
        <SettingRow label="Sprache" hint="Die Oberfläche ist derzeit auf Deutsch optimiert.">
          <Select value={settings.language} onChange={(e) => set({ language: e.target.value as UserSettings['language'] })}>
            <option value="de">Deutsch</option>
            <option value="en">English</option>
          </Select>
        </SettingRow>
        <SettingRow label="Dichte">
          <Tabs
            value={settings.density}
            onChange={(v) => set({ density: v })}
            tabs={[
              { value: 'comfortable', label: 'Komfortabel' },
              { value: 'compact', label: 'Kompakt' },
            ]}
          />
        </SettingRow>
      </Card>

      <Card title="E-Mail">
        <SettingRow label="Lesebereich">
          <Select value={settings.readingPane} onChange={(e) => set({ readingPane: e.target.value as UserSettings['readingPane'] })}>
            <option value="right">Rechts</option>
            <option value="bottom">Unten</option>
            <option value="off">Aus (Vollbild)</option>
          </Select>
        </SettingRow>
        <SettingRow
          label="Nachrichteninhalt"
          hint="Hintergrund der gelesenen Mails. Über das Sonne-/Mond-Symbol einer Nachricht lässt er sich jederzeit für diese Nachricht umschalten."
        >
          <Tabs
            value={settings.mailContentTheme ?? 'auto'}
            onChange={(v) => set({ mailContentTheme: v })}
            tabs={[
              { value: 'auto', label: 'Wie Tellr' },
              { value: 'light', label: 'Hell' },
              { value: 'dark', label: 'Dunkel' },
            ]}
          />
        </SettingRow>
        <SettingRow label="Als gelesen markieren" hint={MARK_READ_HINTS[readMode]}>
          <div className="space-y-2">
            <Select
              value={readMode}
              onChange={(e) => {
                const mode = e.target.value as UserSettings['markReadMode'];
                set({ markReadMode: mode, ...(settings.markReadDelaySec < 0 ? { markReadDelaySec: 0 } : {}) });
              }}
            >
              <option value="delay">Beim Anzeigen</option>
              <option value="leave">Beim Wechsel zur nächsten Nachricht</option>
              <option value="manual">Nie automatisch</option>
            </Select>
            {readMode === 'delay' && <DelayInput value={Math.max(0, settings.markReadDelaySec)} onCommit={(v) => set({ markReadDelaySec: v })} />}
          </div>
        </SettingRow>
        <SettingRow label="Konversationsansicht" hint="Nachrichten nach Unterhaltung gruppieren">
          <Switch checked={settings.threading} onChange={(v) => set({ threading: v })} />
        </SettingRow>
        <SettingRow label="Senden rückgängig machen" hint="Verzögerung, in der der Versand noch abgebrochen werden kann">
          <Select value={String(settings.undoSendSeconds)} onChange={(e) => set({ undoSendSeconds: Number(e.target.value) })}>
            <option value="0">Aus</option>
            <option value="5">5 Sekunden</option>
            <option value="10">10 Sekunden</option>
            <option value="20">20 Sekunden</option>
            <option value="30">30 Sekunden</option>
          </Select>
        </SettingRow>
        <SettingRow label="Standardformat beim Verfassen">
          <Tabs
            value={settings.composeFormat}
            onChange={(v) => set({ composeFormat: v })}
            tabs={[
              { value: 'html', label: 'HTML' },
              { value: 'text', label: 'Nur Text' },
            ]}
          />
        </SettingRow>
        <SettingRow
          label="Verfassen-Fenster"
          hint="Neue Nachrichten und Antworten im Hauptfenster (verschiebbar) oder in einem eigenen Browserfenster öffnen"
        >
          <Tabs
            value={settings.composeWindow}
            onChange={(v) => set({ composeWindow: v })}
            tabs={[
              { value: 'inline', label: 'Im Hauptfenster' },
              { value: 'popup', label: 'Eigenes Fenster' },
            ]}
          />
        </SettingRow>
        <MailtoRow />
      </Card>

      <CalendarCard set={set} />

      <Card title="Links" description="Wie die Tellr-App Links auf fremde Webseiten öffnet – etwa aus E-Mails, Chats und Terminen.">
        <LinkModeRow value={settings.linkOpenMode} onChange={(v) => set({ linkOpenMode: v })} />
      </Card>

      <Card title="Datenschutz" description="Externe Bilder werden häufig zum Nachverfolgen des Öffnens (Tracking-Pixel) verwendet.">
        <SettingRow label="Externe Inhalte blockieren" hint="Bilder und Inhalte von fremden Servern erst nach Bestätigung laden">
          <Switch checked={settings.blockRemoteContent} onChange={(v) => set({ blockRemoteContent: v })} />
        </SettingRow>
        <div className="pt-3">
          <div className="mb-2 text-sm font-medium">Vertrauenswürdige Absender</div>
          <p className="mb-2 text-xs text-muted">Für diese Adressen oder Domains (z. B. „firma.de") werden externe Inhalte immer geladen.</p>
          <div className="mb-2 flex flex-wrap gap-1.5">
            {settings.trustedSenders.length === 0 && <span className="text-xs text-muted">Keine Einträge.</span>}
            {settings.trustedSenders.map((s) => (
              <span key={s} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">
                {s}
                <button
                  type="button"
                  aria-label="Entfernen"
                  className="rounded-full p-0.5 text-muted hover:bg-hover hover:text-fg"
                  onClick={() => set({ trustedSenders: settings.trustedSenders.filter((x) => x !== s) })}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex max-w-md gap-2">
            <Input
              value={newTrusted}
              placeholder="name@firma.de oder firma.de"
              onChange={(e) => setNewTrusted(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addTrusted();
                }
              }}
            />
            <Button icon={<Plus className="h-4 w-4" />} onClick={addTrusted}>
              Hinzufügen
            </Button>
          </div>
        </div>
      </Card>

      <Card title="Kalender">
        <SettingRow label="Mehrere Kalender" hint="Überlagert in einer Ansicht oder nebeneinander">
          <Tabs
            value={settings.calendarMode}
            onChange={(v) => set({ calendarMode: v })}
            tabs={[
              { value: 'overlay', label: 'Überlagert' },
              { value: 'split', label: 'Nebeneinander' },
            ]}
          />
        </SettingRow>
        <SettingRow label="Standardansicht">
          <Select value={settings.calendarView} onChange={(e) => set({ calendarView: e.target.value as UserSettings['calendarView'] })}>
            <option value="timeGridDay">Tag</option>
            <option value="timeGridWeek">Woche</option>
            <option value="dayGridMonth">Monat</option>
            <option value="listWeek">Liste</option>
          </Select>
        </SettingRow>
        <SettingRow label="Woche beginnt am">
          <Select value={String(settings.weekStartsOn)} onChange={(e) => set({ weekStartsOn: Number(e.target.value) as 0 | 1 })}>
            <option value="1">Montag</option>
            <option value="0">Sonntag</option>
          </Select>
        </SettingRow>
      </Card>
    </div>
  );
}
