/**
 * Einstellungen für das Mail-Archiv (Mail-Archiver): persönliche API-Schlüssel je Instanz und eigene Instanzen
 * (Benutzer), Instanzen anlegen und Benutzern/Gruppen zuweisen (Admin) – Bausteine aus features/service-instances.
 */
import { Archive, KeyRound, Link2 } from 'lucide-react';
import { Card, PageHeader, Skeleton, StatCard } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { ServiceInstancesAdmin } from '@/features/service-instances/admin';
import { ServiceInstancesSettings, ServiceSetup } from '@/features/service-instances/components';
import { archiveTexts } from './texts';
import { useArchiverStatus } from './api';

/** Einstieg im Bereich Archiv, solange keine Instanz eingerichtet ist */
export function ArchiveSetupCard() {
  return (
    <Card bodyClassName="p-7">
      <ServiceSetup
        texts={archiveTexts}
        title="Mail-Archiv verbinden"
        intro="Durchsuche archivierte E-Mails direkt in Tellr. Dein persönlicher Schlüssel sorgt dafür, dass du nur siehst, was du im Archiv sehen darfst."
      />
    </Card>
  );
}

function Stats({ instanceId }: { instanceId: string }) {
  const status = useArchiverStatus(instanceId, true);
  if (status.error) return <p className="text-sm text-danger">{errorMessage(status.error)}</p>;
  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <StatCard label="Nachrichten" value={status.data ? status.data.emails.toLocaleString('de-DE') : <Skeleton className="h-7 w-16" />} icon={<Archive />} />
      <StatCard label="Konten" value={status.data ? status.data.accounts : '–'} tone="info" icon={<Link2 />} />
      <StatCard label="Anhänge" value={status.data ? status.data.attachments.toLocaleString('de-DE') : '–'} tone="neutral" icon={<KeyRound />} />
    </div>
  );
}

/* ───────────────────────────── Benutzer-Einstellungen ───────────────────────────── */

export function ArchiveSettingsSection() {
  return (
    <div className="space-y-6">
      <PageHeader icon={<Archive />} title="Mail-Archiv" description="Verbindung zu Mail-Archiver für die Archiv-Suche in Tellr." />
      <ServiceInstancesSettings texts={archiveTexts} stats={(id) => <Stats instanceId={id} />} />
    </div>
  );
}

/* ───────────────────────────── Admin ───────────────────────────── */

export function ArchiveAdminSection() {
  return (
    <ServiceInstancesAdmin
      texts={archiveTexts}
      title="Mail-Archiver"
      description="Mail-Archiver-Instanzen (github.com/s1t5/mail-archiver) anlegen und allen, einzelnen Benutzern oder Gruppen zuweisen. Jeder Benutzer hinterlegt je Instanz seinen eigenen API-Schlüssel – so gelten die Berechtigungen des Archivs."
      enableLabel="Archiv-Suche anbieten"
      urlHint="Die REST-API muss im Mail-Archiver aktiviert sein: Api__Enabled=true"
    />
  );
}
