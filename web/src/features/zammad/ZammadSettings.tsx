/**
 * Einstellungen für Zammad: persönliche Zugriffstokens je Instanz und eigene Instanzen (Benutzer),
 * Instanzen anlegen und Benutzern/Gruppen zuweisen (Admin) – Bausteine aus features/service-instances.
 */
import { LifeBuoy, UserCheck } from 'lucide-react';
import { Card, PageHeader, Skeleton, StatCard } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { ServiceInstancesAdmin } from '@/features/service-instances/admin';
import { ServiceInstancesSettings, ServiceSetup } from '@/features/service-instances/components';
import { zammadTexts } from './texts';
import { useZammadStatus } from './api';

/** Einstieg (Bereich, Mail-Dialog), solange keine Instanz eingerichtet ist */
export function ZammadSetup() {
  return (
    <ServiceSetup
      texts={zammadTexts}
      title="Zammad verbinden"
      intro="Bearbeite Zammad-Tickets direkt in Tellr und mache aus Mails mit einem Klick Tickets. Dein persönlicher Token sorgt dafür, dass deine Rechte aus Zammad gelten."
    />
  );
}

function Stats({ instanceId }: { instanceId: string }) {
  const status = useZammadStatus(instanceId, true);
  if (status.error) return <p className="text-sm text-danger">{errorMessage(status.error)}</p>;
  const first = status.data?.overviews.slice(0, 2) ?? [];
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <StatCard label="Angemeldet als" value={status.data ? status.data.me.name : <Skeleton className="h-7 w-24" />} icon={<UserCheck />} />
      {first.map((o) => (
        <StatCard key={o.link} label={o.name} value={o.count.toLocaleString('de-DE')} tone="info" icon={<LifeBuoy />} />
      ))}
    </div>
  );
}

/* ───────────────────────────── Benutzer-Einstellungen ───────────────────────────── */

export function ZammadSettingsSection() {
  return (
    <div className="space-y-6">
      <PageHeader icon={<LifeBuoy />} title="Zammad" description="Tickets aus dem Helpdesk Zammad bearbeiten und Mails als Ticket übernehmen." />
      <ServiceInstancesSettings texts={zammadTexts} stats={(id) => <Stats instanceId={id} />} />
      <Card title="So funktioniert's" icon={<LifeBuoy />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>
            Im Bereich <strong className="text-fg">Zammad</strong> findest du deine Ansichten aus Zammad, kannst Tickets durchsuchen, per E-Mail antworten,
            Notizen schreiben und Status, Priorität, Gruppe oder Zuständigkeit ändern.
          </li>
          <li>
            In einer geöffneten Mail legt das <strong className="text-fg">Rettungsring-Symbol</strong> ein Ticket an oder hängt die Mail an ein offenes
            Ticket des Absenders – mit Anhängen.
          </li>
          <li>Tickets eines Kontakts erscheinen im Kontakt-Verlauf, offene Tickets auf der Anrufkarte, Treffer in der Suche und als Wissensquelle der KI.</li>
          <li>Bei mehreren Instanzen wählst du oben im Bereich Zammad bzw. im Dialog, mit welcher du arbeitest.</li>
        </ul>
      </Card>
    </div>
  );
}

/* ───────────────────────────── Admin ───────────────────────────── */

export function ZammadAdminSection() {
  return (
    <ServiceInstancesAdmin
      texts={zammadTexts}
      title="Zammad"
      description="Zammad-Instanzen anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen. Jeder Benutzer hinterlegt je Instanz seinen eigenen Zugriffstoken – so gelten die Berechtigungen aus Zammad."
      enableLabel="Zammad anbieten"
      urlHint="Adresse der Zammad-Oberfläche, ohne /api"
    />
  );
}
