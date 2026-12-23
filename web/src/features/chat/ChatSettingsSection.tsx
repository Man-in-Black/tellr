import { useState } from 'react';
import { toast } from 'sonner';
import type { ChatSettings } from '@tellr/shared';
import { Select, Switch } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { Card, HelpBox, SavedIndicator, SectionHeader, SettingRow } from '@/features/settings/ui';
import { useAppInfo, useFeature } from '@/lib/queries';
import { useChatSettings, useIsGuest } from './api';
import { ChatConnections } from './ChatConnections';

const MAIL_DELAYS = [10, 15, 30, 60, 120, 240, 480];

const formatDelay = (min: number) => (min < 60 ? `${min} Minuten` : min === 60 ? '1 Stunde' : min % 60 === 0 ? `${min / 60} Stunden` : `${min} Minuten`);

export function ChatSettingsSection() {
  const { settings, update } = useChatSettings();
  const bridges = useFeature('chatBridges');
  const phone = useFeature('threecx');
  const guest = useIsGuest();
  const app = useAppInfo().data;
  const chatMail = app?.policies.chatMail;
  const me = app?.user;
  const [saved, setSaved] = useState(0);

  const set = (patch: Partial<ChatSettings>) =>
    update(patch)
      .then(() => setSaved((n) => n + 1))
      .catch((err) => toast.error(errorMessage(err)));

  return (
    <div className="max-w-3xl">
      <SectionHeader title="Chat" description="Benachrichtigungen, Bedienung und verbundene Dienste des Team-Chats." actions={<SavedIndicator trigger={saved} />} />
      <div className="space-y-5">
        <Card title="Benachrichtigungen">
          <SettingRow label="Bei neuen Nachrichten benachrichtigen" hint="Hinweis im offenen Tab, Desktop-Benachrichtigung bei verborgenem oder nicht aktivem Fenster und Web Push bei geschlossenem Tab">
            <Switch checked={settings.notify} onChange={(v) => set({ notify: v })} />
          </SettingRow>
          <SettingRow label="Ton abspielen" hint="Kurzer Signalton bei neuen Nachrichten">
            <Switch checked={settings.sound} disabled={!settings.notify} onChange={(v) => set({ sound: v })} />
          </SettingRow>
          {chatMail?.enabled && (
            <>
              <SettingRow
                label="E-Mail, wenn ich offline bin"
                hint={
                  guest
                    ? `Liest du Nachrichten nicht innerhalb der Wartezeit und bist nicht in Tellr angemeldet, bekommst du eine E-Mail an ${me?.email ?? 'deine Adresse'} mit Link in den Chat – ohne Nachrichtentexte. Nach einer Änderung deiner Adresse erst wieder, wenn die Administration sie bestätigt hat. Stummgeschaltete Unterhaltungen und reine Thread-Antworten zählen nicht.`
                    : 'Liest du Nachrichten nicht innerhalb der Wartezeit und bist nicht in Tellr angemeldet, schickt Tellr dir über dein eigenes Postfach eine E-Mail mit Link in den Chat. Stummgeschaltete Unterhaltungen und reine Thread-Antworten zählen nicht.'
                }
              >
                <Switch checked={settings.mailNotify !== false} onChange={(v) => set({ mailNotify: v })} />
              </SettingRow>
              <SettingRow label="Wartezeit bis zur E-Mail">
                <Select
                  value={settings.mailDelayMin == null ? '' : String(settings.mailDelayMin)}
                  disabled={settings.mailNotify === false}
                  onChange={(e) => set({ mailDelayMin: e.target.value ? Number(e.target.value) : null })}
                >
                  <option value="">Vorgabe ({formatDelay(chatMail.delayMin)})</option>
                  {MAIL_DELAYS.map((m) => (
                    <option key={m} value={m}>
                      {formatDelay(m)}
                    </option>
                  ))}
                  {settings.mailDelayMin != null && !MAIL_DELAYS.includes(settings.mailDelayMin) && <option value={settings.mailDelayMin}>{formatDelay(settings.mailDelayMin)}</option>}
                </Select>
              </SettingRow>
            </>
          )}
          <div className="mt-3">
            <HelpBox>
              Einzelne Unterhaltungen lassen sich über das Glockensymbol im Chat stummschalten. Desktop- und Push-Benachrichtigungen
              müssen unter <strong>Einstellungen → Benachrichtigungen</strong> im Browser erlaubt sein.
            </HelpBox>
          </div>
        </Card>
        {!guest && (
          <Card title="Automatischer Status">
            <SettingRow label="„Im Termin bis …“ aus meinem Kalender" hint="Während eines Termins (nicht ganztägig, nicht als „frei“ eingetragen) sehen andere „Im Termin bis HH:MM“ – nie Betreff oder Ort. Dein eigener Status kommt danach zurück.">
              <Switch checked={settings.autoStatusCalendar} onChange={(v) => set({ autoStatusCalendar: v })} />
            </SettingRow>
            {phone && (
              <SettingRow label="„Im Gespräch“ bei Telefonaten (3CX)" hint="Solange ein angenommener Anruf an deiner Nebenstelle läuft">
                <Switch checked={settings.autoStatusPhone} onChange={(v) => set({ autoStatusPhone: v })} />
              </SettingRow>
            )}
          </Card>
        )}
        <Card title="Eingabe">
          <SettingRow label="Enter sendet die Nachricht" hint={settings.enterToSend ? 'Umschalt+Enter fügt eine neue Zeile ein' : 'Senden mit Strg/⌘+Enter, Enter fügt eine neue Zeile ein'}>
            <Switch checked={settings.enterToSend} onChange={(v) => set({ enterToSend: v })} />
          </SettingRow>
        </Card>
        {bridges && <ChatConnections />}
      </div>
    </div>
  );
}
