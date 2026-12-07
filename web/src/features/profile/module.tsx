import { Code2, LockKeyhole, UserRound } from 'lucide-react';
import type { WebModule } from '@/modules/types';
import { ProfileSection } from './ProfileSection';
import { SecuritySection } from './SecuritySection';
import { ApiSection } from './ApiSection';
import { useAppInfo, useProfile } from '@/lib/queries';

/** Zwei-Faktor aktiv – reine SSO-Konten (ohne Admin) melden sich beim Anbieter an und richten hier nichts ein */
const useSecured = () => {
  const u = useAppInfo().data?.user;
  return !!u && (u.twoFactorEnabled || (!!u.ssoLinked && !u.isAdmin));
};

/**
 * Persönliches Profil: Stammdaten & Avatar, Sicherheit (Passwort, 2FA, Geräte)
 * sowie API-Tokens und Webhooks – als Abschnitte in den Einstellungen.
 */
const mod: WebModule = {
  id: 'profile',
  settings: [
    {
      id: 'profile',
      label: 'Profil',
      icon: UserRound,
      order: 5,
      component: ProfileSection,
      onboarding: {
        group: 'basics',
        order: 1,
        intro:
          'Dein Profil ist deine Visitenkarte in Tellr: Name, Bild und Kontaktdaten sehen Kolleginnen und Kollegen im Chat, in den Kontakten und bei Anrufen.',
        points: [
          'Profilbild hochladen und Telefon, Mobilnummer, Firma, Abteilung und Position ergänzen.',
          'Zeitzone prüfen – Termine und Erinnerungen richten sich danach.',
          'Arbeitszeiten festlegen: Sie steuern die Terminsuche, Buchungsseiten und die Kalenderansicht „nur Arbeitszeit“.',
        ],
        useConfigured: () => (useProfile().data?.profile.workingHours?.length ?? 0) > 0,
      },
    },
    {
      id: 'security',
      label: 'Sicherheit',
      icon: LockKeyhole,
      order: 85,
      component: SecuritySection,
      onboarding: {
        group: 'basics',
        order: 5,
        intro:
          'Schütze dein Konto: Mit der Zwei-Faktor-Anmeldung reicht ein erbeutetes Passwort allein nicht mehr aus.',
        points: [
          'Zwei-Faktor-Authentifizierung einrichten: QR-Code mit einer Authenticator-App scannen (z. B. Microsoft oder Google Authenticator) und die Wiederherstellungscodes sicher aufbewahren.',
          'Passwort ändern, falls du ein vorläufiges bekommen hast.',
          'Unter „Sitzungen“ siehst du alle angemeldeten Geräte und meldest fremde ab.',
        ],
        useConfigured: useSecured,
      },
    },
    {
      id: 'api',
      label: 'API & Webhooks',
      icon: Code2,
      order: 88,
      component: ApiSection,
      onboarding: {
        group: 'more',
        order: 95,
        optional: true,
        intro:
          'Für Fortgeschrittene: Persönliche API-Tokens geben Skripten und anderen Programmen Zugriff auf deine Tellr-Daten; Webhooks melden Ereignisse (z. B. eine neue Mail) an eine Adresse deiner Wahl.',
        points: [
          'Brauchst du das nicht, überspringe den Punkt einfach.',
          'Gib jedem Token nur die Bereiche, die es wirklich braucht, und eine Ablaufzeit.',
        ],
      },
    },
  ],
};

export default mod;
