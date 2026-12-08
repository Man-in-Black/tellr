/**
 * Einstellungen für BookStack: persönliche API-Tokens (ID + Secret) je Instanz und eigene Instanzen (Benutzer),
 * Instanzen anlegen und Benutzern/Gruppen zuweisen (Admin) – Bausteine aus features/service-instances.
 */
import { BookOpen } from 'lucide-react';
import { Card, PageHeader } from '@/components/ui';
import { ServiceInstancesAdmin } from '@/features/service-instances/admin';
import { ServiceInstancesSettings, ServiceSetup } from '@/features/service-instances/components';
import { bookstackTexts } from './texts';

/** Einstieg (Bereich Wiki, Auswahldialog), solange keine Instanz eingerichtet ist */
export function BookStackSetup() {
  return (
    <ServiceSetup
      texts={bookstackTexts}
      title="BookStack verbinden"
      intro="Durchsuche das Wiki, füge Seitenlinks in Mails und Chats ein und nutze das Wiki im KI-Chat. Dein persönlicher Token sorgt dafür, dass du nur siehst, was du in BookStack sehen darfst."
    />
  );
}

/* ───────────────────────────── Benutzer-Einstellungen ───────────────────────────── */

export function BookStackSettingsSection() {
  return (
    <div className="space-y-6">
      <PageHeader icon={<BookOpen />} title="BookStack" description="Wiki durchsuchen, Seitenlinks in Mails einfügen und das Wiki im KI-Chat nutzen." />
      <ServiceInstancesSettings texts={bookstackTexts} />
      <Card title="So funktioniert's" icon={<BookOpen />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>
            Im Bereich <strong className="text-fg">Wiki</strong> Bücher durchblättern, suchen und Seiten lesen – oder direkt in der Befehlspalette (Strg/⌘+K) suchen.
          </li>
          <li>
            Im Editor unter <strong className="text-fg">Anhängen → Aus BookStack …</strong> und im Chat unter{' '}
            <strong className="text-fg">Anhängen → Wiki-Seite verlinken …</strong> Links auf Wiki-Seiten einfügen.
          </li>
          <li>
            Eine Wiki-Seite per Mail versenden oder mit <strong className="text-fg">In Chat senden</strong> in eine Unterhaltung stellen.
          </li>
          <li>
            Im KI-Chat <strong className="text-fg">Wiki durchsuchen</strong> einschalten: Die KI beantwortet Fragen dann mit Seiten aus allen verbundenen
            BookStack-Instanzen als Quellen.
          </li>
          <li>Für den API-Zugriff braucht deine Rolle in BookStack die Berechtigung „Auf System-API zugreifen“.</li>
        </ul>
      </Card>
    </div>
  );
}

/* ───────────────────────────── Admin ───────────────────────────── */

export function BookStackAdminSection() {
  return (
    <ServiceInstancesAdmin
      texts={bookstackTexts}
      title="BookStack"
      description="BookStack-Instanzen (bookstackapp.com) anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen. Jeder Benutzer hinterlegt je Instanz seinen eigenen API-Token – so gelten die Berechtigungen aus BookStack."
      enableLabel="BookStack anbieten"
      urlHint="Adresse der BookStack-Oberfläche, ohne /api"
    />
  );
}
