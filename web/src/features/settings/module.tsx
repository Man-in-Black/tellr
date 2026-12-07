import { CalendarClock, DatabaseBackup, Info, Plane, Plug, Settings, SlidersHorizontal, FileSignature, FileText } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { SettingsPage } from './SettingsPage';
import { AccountsSection } from './accounts/AccountsSection';
import { GeneralSection } from './sections/GeneralSection';
import { SignaturesSection } from './sections/SignaturesSection';
import { TemplatesSection } from './sections/TemplatesSection';
import { OutOfOfficeSection } from './sections/OutOfOfficeSection';
import { ScheduledSection } from './sections/ScheduledSection';
import { InfoSection } from './sections/InfoSection';
import { TransferSection } from './sections/TransferSection';
import { DesktopLinkService } from './link-mode';
import { useAccounts, useSignatures, qk } from '@/lib/queries';
import { useQuery } from '@tanstack/react-query';
import type { Template } from '@tellr/shared';
import { api } from '@/lib/api';

/* Erkennung „schon eingerichtet“ für den Einrichtungsassistenten */
const useHasAccount = () => (useAccounts().data?.length ?? 0) > 0;
const useHasTemplates = () => (useQuery({ queryKey: qk.templates, queryFn: () => api<Template[]>('/templates') }).data?.length ?? 0) > 0;

/**
 * Einstellungen. Weitere Module steuern eigene Abschnitte über `settings` bei
 * (z. B. Profil/Sicherheit, S/MIME, Benachrichtigungen, KI) – sie erscheinen automatisch hier.
 * Benutzerverwaltung liegt im Admin-Bereich (features/admin).
 */
const mod: WebModule = {
  id: 'settings',
  nav: [{ path: 'settings', label: 'Einstellungen', icon: Settings, order: 100 }],
  routes: [{ path: 'settings/*', element: <SettingsPage /> }],
  services: [DesktopLinkService],
  settings: [
    {
      id: 'accounts',
      label: 'Konten',
      icon: Plug,
      order: 10,
      component: AccountsSection,
      onboarding: {
        group: 'basics',
        order: 2,
        intro:
          'Hier verbindest du Tellr mit deinen Postfächern und Kalendern – erst dann erscheinen Mails, Termine, Kontakte, Aufgaben und Dateien. Ohne mindestens ein Konto bleibt Tellr leer.',
        points: [
          '„Konto hinzufügen“ wählen: Microsoft 365 und Google meldest du direkt beim Anbieter an, IMAP, CalDAV/CardDAV (z. B. Nextcloud) oder mailcow per Serveradresse und Zugangsdaten.',
          'Ein Konto kann mehreres liefern (Mail, Kalender, Kontakte, Aufgaben, Dateien) – was genau, siehst du in der Kontoliste.',
          'Die Reihenfolge der Konten bestimmt die Anzeige in der Mail-Seitenleiste; mit den Pfeilen änderst du sie.',
        ],
        useConfigured: useHasAccount,
      },
    },
    {
      id: 'general',
      label: 'Allgemein',
      icon: SlidersHorizontal,
      order: 20,
      component: GeneralSection,
      onboarding: {
        group: 'basics',
        order: 3,
        intro:
          'Wie Tellr aussieht und sich verhält. Alles hat sinnvolle Vorgaben – ein kurzer Blick lohnt sich trotzdem. Änderungen gelten sofort.',
        points: [
          'Startseite: Mail oder „Mein Tag“ mit Terminen, Aufgaben und wichtigen Mails auf einen Blick.',
          'Darstellung: hell, dunkel oder wie das System; luftige oder kompakte Listen.',
          'E-Mail: Lesebereich rechts oder unten, wann Mails als gelesen gelten, „Senden rückgängig“ und ob Tellr mailto-Links öffnet.',
          'Kalender: Standardansicht, Wochenbeginn und ob nur deine Arbeitszeit angezeigt wird.',
          'Datenschutz: externe Bilder in Mails blockieren (Schutz vor Tracking) und vertrauenswürdige Absender festlegen.',
        ],
      },
    },
    {
      id: 'signatures',
      label: 'Signaturen',
      icon: FileSignature,
      order: 30,
      component: SignaturesSection,
      onboarding: {
        group: 'mail',
        order: 2,
        intro:
          'Deine Signatur setzt Tellr beim Schreiben automatisch unter neue Mails und Antworten.',
        points: [
          '„Neue Signatur“: Namen vergeben und den Text gestalten – oder fertigen HTML-Quelltext einfügen.',
          'Festlegen, ob sie für alle Konten gilt oder nur für ein bestimmtes Konto bzw. eine Absenderadresse.',
          'Haken bei „Standard für neue Nachrichten“ bzw. „für Antworten“ – für Antworten nimmt man gern eine kürzere Signatur.',
        ],
        useConfigured: () => (useSignatures().data?.length ?? 0) > 0,
      },
    },
    {
      id: 'templates',
      label: 'Vorlagen',
      icon: FileText,
      order: 40,
      component: TemplatesSection,
      onboarding: {
        group: 'mail',
        order: 3,
        optional: true,
        intro:
          'Vorlagen sparen Tipparbeit bei Mails, die du immer wieder ähnlich schreibst – Angebote, Terminbestätigungen, Standardantworten.',
        points: [
          'Name, optional einen Betreff und den Text anlegen.',
          'Beim Verfassen fügst du die Vorlage mit einem Klick ein und passt nur noch das Nötige an.',
        ],
        useConfigured: useHasTemplates,
      },
    },
    {
      id: 'out-of-office',
      label: 'Abwesenheit',
      icon: Plane,
      order: 50,
      component: OutOfOfficeSection,
      onboarding: {
        group: 'mail',
        order: 5,
        optional: true,
        intro:
          'Die Abwesenheitsnotiz beantwortet Mails automatisch, während du im Urlaub oder krank bist. Sie liegt direkt beim Mail-Anbieter und wirkt deshalb auch, wenn Tellr geschlossen ist.',
        points: [
          'Jetzt musst du nichts einschalten – merk dir nur, dass du sie hier findest.',
          'Mit Beginn und Ende schaltet sie sich von selbst ein und aus; für externe Absender ist ein eigener Text möglich.',
        ],
      },
    },
    { id: 'scheduled', label: 'Geplanter Versand', icon: CalendarClock, order: 60, component: ScheduledSection },
    {
      id: 'transfer',
      label: 'Sichern & Übertragen',
      icon: DatabaseBackup,
      order: 95,
      component: TransferSection,
      onboarding: {
        group: 'more',
        order: 90,
        optional: true,
        intro:
          'Sichere deine Einstellungen als Datei oder übernimm sie aus einer anderen Tellr-Installation – praktisch beim Umzug oder als Rückversicherung.',
        points: [
          'Hast du schon eine Sicherung, spielst du sie hier ein und sparst dir viele Schritte.',
          'Zugangsdaten (Passwörter, Tokens) werden nur mitgesichert, wenn du eine Passphrase vergibst.',
        ],
      },
    },
    { id: 'info', label: 'Info', icon: Info, order: 99, component: InfoSection },
  ],
};

export default mod;
