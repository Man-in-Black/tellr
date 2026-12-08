/**
 * Einstellungen für Paperless-ngx: persönliche API-Tokens je Instanz und eigene Instanzen (Benutzer),
 * Instanzen anlegen und Benutzern/Gruppen zuweisen (Admin) – Bausteine aus features/service-instances.
 */
import { FileText, Inbox, Leaf, Tags } from 'lucide-react';
import { Card, PageHeader, Skeleton, StatCard } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { ServiceInstancesAdmin } from '@/features/service-instances/admin';
import { ServiceInstancesSettings, ServiceSetup } from '@/features/service-instances/components';
import { paperlessTexts } from './texts';
import { usePaperlessStatus } from './api';

/** Einstieg (z. B. im Auswahldialog des Editors), solange keine Instanz eingerichtet ist */
export function PaperlessSetup() {
  return (
    <ServiceSetup
      texts={paperlessTexts}
      title="Paperless verbinden"
      intro="Hänge Dokumente aus Paperless-ngx direkt an Mails an. Dein persönlicher Token sorgt dafür, dass du nur siehst, was du in Paperless sehen darfst."
    />
  );
}

function Stats({ instanceId }: { instanceId: string }) {
  const status = usePaperlessStatus(instanceId, true);
  const fmt = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('de-DE'));
  if (status.error) return <p className="text-sm text-danger">{errorMessage(status.error)}</p>;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <StatCard label="Dokumente" value={status.data ? fmt(status.data.documents) : <Skeleton className="h-7 w-16" />} icon={<FileText />} />
      <StatCard label="Im Posteingang" value={fmt(status.data?.inbox)} tone="info" icon={<Inbox />} />
      <StatCard label="Tags" value={fmt(status.data?.tags)} tone="neutral" icon={<Tags />} />
    </div>
  );
}

/* ───────────────────────────── Benutzer-Einstellungen ───────────────────────────── */

export function PaperlessSettingsSection() {
  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Leaf />}
        title="Paperless"
        description="Dokumente aus Paperless-ngx im Editor anhängen oder verlinken und Mail-Anhänge an Paperless übergeben."
      />
      <ServiceInstancesSettings texts={paperlessTexts} stats={(id) => <Stats instanceId={id} />} />
      <Card title="So funktioniert's" icon={<Leaf />}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>
            Im Editor unter <strong className="text-fg">Anhängen → Aus Paperless …</strong> Dokumente suchen und anhängen – als durchsuchbares Archiv-PDF oder im
            Original – oder einen Freigabelink mit Ablaufdatum einfügen.
          </li>
          <li>
            In einer Mail am Anhang auf das Blatt-Symbol klicken, um ihn an Paperless zu übergeben. Titel, Korrespondent, Dokumenttyp und Tags sind optional – ohne
            Angaben ordnet Paperless selbst zu.
          </li>
          <li>Bei mehreren Instanzen wählst du oben im Bereich Paperless bzw. im Dialog, mit welcher du arbeitest.</li>
        </ul>
      </Card>
    </div>
  );
}

/* ───────────────────────────── Admin ───────────────────────────── */

export function PaperlessAdminSection() {
  return (
    <ServiceInstancesAdmin
      texts={paperlessTexts}
      title="Paperless-ngx"
      description="Paperless-Instanzen anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen. Jeder Benutzer hinterlegt je Instanz seinen eigenen API-Token – so gelten die Berechtigungen aus Paperless."
      enableLabel="Paperless anbieten"
      urlHint="Adresse der Paperless-Oberfläche, ohne /api"
    />
  );
}
