/**
 * Einstellungen für Checkmk: persönlicher Zugang (Benutzer + Automation-Secret) je Site und eigene Sites (Benutzer),
 * Sites anlegen und Benutzern/Gruppen zuweisen (Admin) – Bausteine aus features/service-instances.
 */
import { Activity } from 'lucide-react';
import { Card, PageHeader } from '@/components/ui';
import { ServiceInstancesAdmin } from '@/features/service-instances/admin';
import { ServiceInstancesSettings, ServiceSetup } from '@/features/service-instances/components';
import { checkmkTexts } from './texts';

/** Einstieg (Bereich), solange keine Site eingerichtet ist */
export function CheckmkSetup() {
  return (
    <ServiceSetup
      texts={checkmkTexts}
      title="Checkmk verbinden"
      intro="Sieh Probleme aus dem Monitoring direkt in Tellr – im Bereich Monitoring, auf der Firmenseite und auf der Anrufkarte. Es gelten die Rechte deines Checkmk-Benutzers."
    />
  );
}

export function CheckmkSettingsSection() {
  return (
    <div className="space-y-6">
      <PageHeader icon={<Activity />} title="Checkmk" description="Monitoring aus Checkmk: Probleme sehen, quittieren und Wartungen einplanen." />
      <ServiceInstancesSettings texts={checkmkTexts} />
      <Card title="So funktioniert's" icon={<Activity />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>
            Im Bereich <strong className="text-fg">Monitoring</strong> stehen alle aktuellen Probleme deiner Sites – unbehandelte zuerst. Mit einem Klick
            quittierst du ein Problem, planst eine Wartung oder legst ein Zammad-Ticket an.
          </li>
          <li>
            Auf der <strong className="text-fg">Firmenseite</strong> ordnest du einer Firma Hosts zu – über Ordner, Host-Labels, Host-Gruppen oder Namen.
            Danach erscheinen ihre Probleme dort, im Verlauf und auf der Anrufkarte, wenn jemand von der Firma anruft.
          </li>
          <li>Die Zuordnung gilt für alle, die dieselbe Site nutzen; in Checkmk selbst ändert Tellr nichts außer Quittierungen und Wartungen.</li>
        </ul>
      </Card>
    </div>
  );
}

export function CheckmkAdminSection() {
  return (
    <ServiceInstancesAdmin
      texts={checkmkTexts}
      title="Checkmk"
      description="Checkmk-Sites anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen. Jeder Benutzer hinterlegt je Site seinen Benutzer mit Automation-Secret – so gelten die Berechtigungen aus Checkmk."
      enableLabel="Checkmk anbieten"
      urlHint="Adresse der Site, z. B. https://monitoring.example.com/meinesite"
    />
  );
}
