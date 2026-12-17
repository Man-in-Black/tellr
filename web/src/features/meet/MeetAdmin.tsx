/**
 * Admin-Seite „Anrufe“: Anbindung an den LiveKit-Server und erlaubte Funktionen.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, Disc, PlugZap, Settings2, Video } from 'lucide-react';
import type { MeetAdminConfig, MeetTestResult } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Button, Card, Field, Input, PageHeader, Skeleton, Switch } from '@/components/ui';

const key = ['meet', 'admin', 'config'] as const;

const SETUP_HINT = (
  <>
    Tellr stellt nur die Zugangs-Tokens aus; Audio, Video und Bildschirmfreigabe laufen über einen selbst gehosteten{' '}
    <a href="https://docs.livekit.io/home/self-hosting/deployment/" target="_blank" rel="noopener noreferrer" className="underline">
      LiveKit-Server
    </a>{' '}
    (z. B. <code>docker compose --profile meet up -d</code>). Der Server braucht von außen erreichbar UDP 7882 und TCP 7881.
  </>
);

export function MeetAdminSection() {
  const { data, isLoading } = useQuery({ queryKey: key, queryFn: () => api<MeetAdminConfig>('/meet/admin/config') });
  return (
    <div className="space-y-6">
      <PageHeader
        icon={<Video />}
        title="Anrufe"
        description="Audio- und Videoanrufe mit Bildschirmfreigabe und Whiteboard im Team-Chat – über einen eigenen LiveKit-Server."
      />
      {isLoading || !data ? <Skeleton className="h-40 w-full rounded-2xl" /> : <ConnectionCard data={data} />}
    </div>
  );
}

function ConnectionCard({ data }: { data: MeetAdminConfig }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(data.enabled);
  const [url, setUrl] = useState(data.url);
  const [publicUrl, setPublicUrl] = useState(data.publicUrl);
  const [apiKey, setApiKey] = useState(data.apiKey);
  const [apiSecret, setApiSecret] = useState('');
  const [screenShare, setScreenShare] = useState(data.screenShare);
  const [whiteboard, setWhiteboard] = useState(data.whiteboard);
  const [guests, setGuests] = useState(data.guests);
  const [remoteControl, setRemoteControl] = useState(data.remoteControl);
  const [remoteControlGuests, setRemoteControlGuests] = useState(data.remoteControlGuests);
  const [recordings, setRecordings] = useState(data.recordings);
  const [retention, setRetention] = useState(String(data.recordingRetentionDays));
  const [testResult, setTestResult] = useState<MeetTestResult | null>(null);

  useEffect(() => {
    setEnabled(data.enabled);
    setUrl(data.url);
    setPublicUrl(data.publicUrl);
    setApiKey(data.apiKey);
    setScreenShare(data.screenShare);
    setWhiteboard(data.whiteboard);
    setGuests(data.guests);
    setRemoteControl(data.remoteControl);
    setRemoteControlGuests(data.remoteControlGuests);
    setRecordings(data.recordings);
    setRetention(String(data.recordingRetentionDays));
  }, [data]);

  const retentionDays = Math.max(0, Math.min(3650, Math.floor(Number(retention) || 0)));

  const save = useMutation({
    mutationFn: () =>
      api<MeetAdminConfig>('/meet/admin/config', {
        method: 'PUT',
        body: {
          enabled,
          url,
          publicUrl,
          apiKey,
          screenShare,
          whiteboard,
          guests,
          remoteControl,
          remoteControlGuests,
          recordings,
          recordingRetentionDays: retentionDays,
          ...(apiSecret ? { apiSecret } : {}),
        },
      }),
    onSuccess: (cfg) => {
      qc.setQueryData(key, cfg);
      qc.invalidateQueries({ queryKey: qk.app }); // Feature-Flags aktualisieren
      setApiSecret('');
      toast.success('Gespeichert');
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const test = useMutation({
    mutationFn: () => api<MeetTestResult>('/meet/admin/test', { method: 'POST', body: { url, apiKey, ...(apiSecret ? { apiSecret } : {}) } }),
    onSuccess: setTestResult,
    onError: (err) => setTestResult({ ok: false, message: errorMessage(err) }),
  });

  return (
    <>
      <Card title="LiveKit-Server" icon={<PlugZap />} description={SETUP_HINT}>
        <div className="space-y-4">
          <Switch checked={enabled} onChange={setEnabled} label="Anrufe im Team-Chat anbieten" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Adresse für Tellr" hint="Unter dieser Adresse erreicht der Tellr-Server LiveKit, z. B. http://livekit:7880 im selben Docker-Netz">
              <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://livekit:7880" />
            </Field>
            <Field
              label="Adresse für Browser (optional)"
              hint="Leer = über Tellr selbst (wss://…/api/meet/lk) – dann braucht LiveKit keine eigene Domain. Ein vorgeschalteter Proxy muss WebSockets weiterleiten."
            >
              <Input value={publicUrl} onChange={(e) => setPublicUrl(e.target.value)} placeholder="(über Tellr)" />
            </Field>
            <Field label="API-Schlüssel" hint="keys: in der LiveKit-Konfiguration (Schlüssel: Geheimnis)">
              <Input value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" className="font-mono" />
            </Field>
            <Field label="API-Geheimnis" hint={data.secretConfigured ? 'Hinterlegt – leer lassen, um es zu behalten.' : 'Mindestens 32 Zeichen. Verschlüsselt gespeichert.'}>
              <Input
                type="password"
                value={apiSecret}
                onChange={(e) => setApiSecret(e.target.value)}
                autoComplete="off"
                className="font-mono"
                placeholder={data.secretConfigured ? '••••••••' : ''}
              />
            </Field>
          </div>
          <p className="text-xs text-muted">
            Empfohlen: LiveKit meldet Beitritte per Webhook an Tellr – dann fliegen Personen ohne Berechtigung (aus der Gruppe
            entfernt, entfernte Gäste) sofort wieder hinaus statt erst beim nächsten Abgleich. In der LiveKit-Konfiguration:{' '}
            <code className="break-all">
              webhook: {'{'} api_key: {apiKey || '<API-Schlüssel>'}, urls: [{typeof location !== 'undefined' ? location.origin : 'https://<tellr>'}
              /api/meet/livekit/webhook] {'}'}
            </code>{' '}
            (im selben Docker-Netz z. B. <code>http://tellr:8080/api/meet/livekit/webhook</code>).
          </p>
          {testResult && (
            <div
              className={`flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm ${testResult.ok ? 'border-success/30 bg-success/5' : 'border-danger/30 bg-danger/5 text-danger'}`}
            >
              {testResult.ok && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" />}
              <span>
                {testResult.message}
                {testResult.ok && (
                  <span className="mt-0.5 block text-xs text-muted">
                    Geprüft ist die Server-API. Ton und Bild gehen direkt zum LiveKit-Server – dafür müssen UDP 7882 und TCP 7881 von
                    außen erreichbar sein (nicht über einen Cloudflare-Tunnel oder Reverse Proxy).
                  </span>
                )}
              </span>
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
              Speichern
            </Button>
            <Button loading={test.isPending} disabled={!url || !apiKey || (!apiSecret && !data.secretConfigured)} onClick={() => test.mutate()}>
              Verbindung testen
            </Button>
          </div>
        </div>
      </Card>

      <Card title="Funktionen" icon={<Settings2 />} description="Gilt für alle Anrufe. Änderungen wirken beim nächsten Beitritt.">
        <div className="space-y-3">
          <Switch checked={screenShare} onChange={setScreenShare} label="Bildschirmfreigabe erlauben" />
          <Switch
            checked={screenShare && remoteControl}
            onChange={setRemoteControl}
            disabled={!screenShare}
            label="Fernsteuerung geteilter Bildschirme erlauben"
          />
          <Switch
            checked={screenShare && remoteControl && remoteControlGuests}
            onChange={setRemoteControlGuests}
            disabled={!screenShare || !remoteControl}
            label="Fernsteuerung auch durch Gäste erlauben"
          />
          <p className="text-xs text-muted">
            Wer zusieht, kann die Steuerung anfragen; die teilende Person muss jede Anfrage bestätigen und kann jederzeit beenden.
            Gesteuert werden kann nur ein ganzer Bildschirm, den jemand aus der Tellr-Desktop-App (ab 1.4.0) teilt – im Browser
            geht das nicht. Gäste sind Personen ohne Tellr-Konto bzw. mit Gastkonto; ihr Name ist nicht überprüft.
          </p>
          <Switch checked={whiteboard} onChange={setWhiteboard} label="Gemeinsames Whiteboard (Excalidraw) erlauben" />
          <Switch checked={guests} onChange={setGuests} label="Gäste ohne Tellr-Konto per Link erlauben" />
          <p className="text-xs text-muted">
            Gäste klopfen über einen Link an und kommen erst herein, wenn jemand aus Tellr im Anruf sie zulässt. Links für
            Kalendertermine (Meetings) bleiben gültig, bis das Meeting gelöscht wird.
          </p>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </div>
      </Card>

      <Card
        title="Aufzeichnung"
        icon={<Disc />}
        description="Anrufe in Unterhaltungen aufnehmen (Bild und Ton oder nur Ton) – über LiveKit Egress. Aufnehmen können, wer den Anruf gestartet hat, und Admins der Gruppe; alle im Anruf sehen „Aufnahme läuft“. Die Aufnahme erscheint danach als Karte in der Unterhaltung, nur für deren Mitglieder."
      >
        <div className="space-y-3">
          {!data.egressConfigured && (
            <p className="rounded-xl border border-warning/30 bg-warning/5 px-3 py-2.5 text-sm">
              LiveKit Egress ist nicht eingerichtet: <code>docker-compose.egress.yml</code> dazunehmen und in der <code>.env</code>{' '}
              <code>LIVEKIT_EGRESS_ENABLED=true</code> sowie <code>LIVEKIT_REDIS_ADDRESS=redis:6379</code> setzen (siehe README). Bis dahin ist die
              Aufzeichnung ausgeblendet.
            </p>
          )}
          <Switch checked={recordings} onChange={setRecordings} disabled={!data.egressConfigured} label="Aufzeichnung von Anrufen erlauben" />
          <Field label="Aufnahmen automatisch löschen nach (Tagen)" hint="0 = nie automatisch löschen. Gilt für neue Aufnahmen; Transkripte werden mit der Aufnahme gelöscht.">
            <Input type="number" min={0} max={3650} value={retention} onChange={(e) => setRetention(e.target.value)} className="w-32" />
          </Field>
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>
            Speichern
          </Button>
        </div>
      </Card>
    </>
  );
}
