/**
 * Admin → Module: Netze einmal anlegen (Name + Adressen) und per Klick den Modulen zuordnen. Modul ohne Häkchen =
 * überall erreichbar. Speichern verlangt einen Code aus der Authenticator-App.
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Network, Plus, Trash2 } from 'lucide-react';
import type { AccessNetwork, ModuleNetworksView } from '@tellr/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { qk } from '@/lib/queries';
import { Badge, Button, Card, Checkbox, Field, IconButton, Input, Modal, Textarea } from '@/components/ui';
import { HelpBox } from '@/features/settings/ui';

const networksKey = ['admin', 'module-networks'] as const;

/** Netz im Formular: Adressen als Text */
interface DraftNetwork {
  id: string;
  name: string;
  text: string;
}
interface Draft {
  networks: DraftNetwork[];
  modules: Record<string, string[]>;
}

const split = (text: string) => text.split(/[\s,;]+/).filter(Boolean);
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('');

const toDraft = (v: ModuleNetworksView): Draft => ({
  networks: v.networks.map((n) => ({ id: n.id, name: n.name, text: n.entries.join('\n') })),
  modules: Object.fromEntries(v.modules.map((m) => [m.id, m.networkIds])),
});
const payload = (d: Draft): { networks: AccessNetwork[]; modules: Record<string, string[]> } => ({
  networks: d.networks.map((n) => ({ id: n.id, name: n.name.trim(), entries: split(n.text) })),
  modules: Object.fromEntries(Object.entries(d.modules).map(([id, ids]) => [id, d.networks.map((n) => n.id).filter((n) => ids.includes(n))])),
});

export function ModuleNetworksCard() {
  const { data } = useQuery({ queryKey: networksKey, queryFn: () => api<ModuleNetworksView>('/admin/module-networks'), refetchOnWindowFocus: false });
  if (!data) return null;
  return <NetworksForm key={JSON.stringify([data.networks, data.modules])} data={data} />;
}

function NetworksForm({ data }: { data: ModuleNetworksView }) {
  const initial = useMemo(() => toDraft(data), [data]);
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const dirty = JSON.stringify(payload(draft)) !== JSON.stringify(payload(initial));
  const incomplete = draft.networks.some((n) => !n.name.trim() || !split(n.text).length);
  const locked = !data.twoFactorEnabled;

  const patchNetwork = (id: string, patch: Partial<DraftNetwork>) => setDraft((d) => ({ ...d, networks: d.networks.map((n) => (n.id === id ? { ...n, ...patch } : n)) }));
  const removeNetwork = (id: string) =>
    setDraft((d) => ({ networks: d.networks.filter((n) => n.id !== id), modules: Object.fromEntries(Object.entries(d.modules).map(([m, ids]) => [m, ids.filter((x) => x !== id)])) }));
  const addNetwork = (text = '') => setDraft((d) => ({ ...d, networks: [...d.networks, { id: newId(), name: '', text }] }));
  const toggle = (moduleIds: string[], networkId: string, on: boolean) =>
    setDraft((d) => {
      const modules = { ...d.modules };
      for (const m of moduleIds) modules[m] = [...(modules[m] ?? []).filter((x) => x !== networkId), ...(on ? [networkId] : [])];
      return { ...d, modules };
    });

  const all = data.modules.map((m) => m.id);

  return (
    <Card bodyClassName="space-y-5">
      <div>
        <div className="flex items-center gap-2 text-sm font-medium">
          <Network className="h-4 w-4" />
          Zugriff nur aus bestimmten Netzen
        </div>
        <p className="mt-1 text-xs text-muted">
          Netze einmal anlegen und unten den Modulen zuordnen. Ein Modul ohne Häkchen ist überall erreichbar, sonst nur aus den angehakten Netzen – von anderswo wirkt es
          wie abgeschaltet. Änderungen wirken sofort. Hintergrundarbeit (z. B. Automationen, Push) läuft weiter; gespeicherte KI-Chats und Briefings bleiben lesbar.
        </p>
        <p className="mt-1 text-xs text-muted">
          Deine aktuelle Adresse: <code className="font-mono text-fg">{data.clientIp}</code>
        </p>
      </div>
      {data.proxyUntrusted && (
        <HelpBox tone="warning">
          Vor Tellr sitzt ein Reverse Proxy, dem Tellr nicht vertraut. Die angezeigte Adresse ist die des Proxys – eine Beschränkung träfe alle Benutzer gleich. Bitte zuerst{' '}
          <code className="font-mono">TRUST_PROXY</code> setzen.
        </HelpBox>
      )}
      {locked && (
        <HelpBox tone="warning">
          Änderungen müssen mit einem Code aus der Authenticator-App freigegeben werden. Richte dafür zuerst die Zwei-Faktor-Authentifizierung unter{' '}
          <Link to="/settings/security" className="underline">
            Einstellungen → Sicherheit
          </Link>{' '}
          ein – auch wenn du dich per SSO anmeldest.
        </HelpBox>
      )}

      <div className="space-y-3">
        {draft.networks.map((n) => (
          <div key={n.id} className="flex items-start gap-3 rounded-xl border border-border p-3 max-md:flex-col">
            <Field label="Name" className="w-56 shrink-0 max-md:w-full">
              <Input value={n.name} onChange={(e) => patchNetwork(n.id, { name: e.target.value })} placeholder="z. B. Büro Ulm" maxLength={100} disabled={locked} />
            </Field>
            <Field label="Adressen und Netze (IPv4/IPv6, eines je Zeile)" className="min-w-0 flex-1 max-md:w-full">
              <Textarea
                value={n.text}
                onChange={(e) => patchNetwork(n.id, { text: e.target.value })}
                placeholder={'192.0.2.7\n2001:db8:1::/48'}
                spellCheck={false}
                rows={2}
                disabled={locked}
                className="min-h-14 font-mono text-xs"
              />
            </Field>
            <IconButton label={`Netz ${n.name || 'ohne Namen'} entfernen`} onClick={() => removeNetwork(n.id)} disabled={locked} className="mt-6 max-md:mt-0">
              <Trash2 className="h-4 w-4" />
            </IconButton>
          </div>
        ))}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => addNetwork()} disabled={locked}>
            Netz hinzufügen
          </Button>
          {!data.proxyUntrusted && !draft.networks.some((n) => split(n.text).includes(data.clientIp)) && (
            <Button size="sm" onClick={() => addNetwork(data.clientIp)} disabled={locked}>
              Meine aktuelle Adresse
            </Button>
          )}
        </div>
      </div>

      {draft.networks.length > 0 && (
        <div className="relative max-h-[32rem] overflow-auto rounded-xl border border-border">
          <table className="w-full border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 top-0 z-20 border-b border-border bg-surface px-3 py-2 text-left text-xs font-medium text-muted">Modul</th>
                {draft.networks.map((n) => {
                  const every = all.every((m) => draft.modules[m]?.includes(n.id));
                  return (
                    <th key={n.id} className="sticky top-0 z-10 min-w-24 border-b border-border bg-surface px-3 py-2 text-center text-xs font-medium">
                      <div className="mx-auto max-w-40 truncate" title={n.name}>
                        {n.name || 'Ohne Namen'}
                      </div>
                      <button type="button" disabled={locked} className="text-[11px] font-normal text-primary hover:underline disabled:opacity-50" onClick={() => toggle(all, n.id, !every)}>
                        {every ? 'keine' : 'alle'}
                      </button>
                    </th>
                  );
                })}
                <th className="sticky top-0 z-10 border-b border-border bg-surface px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {data.modules.map((m) => {
                const ids = draft.modules[m.id] ?? [];
                return (
                  <tr key={m.id}>
                    <td className="sticky left-0 z-10 border-b border-border bg-surface px-3 py-2">
                      <div className="font-medium">{m.name}</div>
                      {m.hint && <div className="max-w-64 text-[11px] text-muted">{m.hint}</div>}
                    </td>
                    {draft.networks.map((n) => (
                      <td key={n.id} className="border-b border-border px-3 py-2 text-center">
                        <Checkbox
                          checked={ids.includes(n.id)}
                          disabled={locked}
                          onChange={(on) => toggle([m.id], n.id, on)}
                          label={
                            <span className="sr-only">
                              {m.name} aus {n.name}
                            </span>
                          }
                          className="gap-0"
                        />
                      </td>
                    ))}
                    <td className="border-b border-border px-3 py-2 text-right">{ids.length ? <Badge tone="success">eingeschränkt</Badge> : <Badge>überall</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button variant="primary" disabled={!dirty || incomplete || locked} onClick={() => setSaving(true)}>
          Speichern …
        </Button>
        {dirty && <Button onClick={() => setDraft(initial)}>Verwerfen</Button>}
        {dirty && incomplete && <span className="text-xs text-muted">Jedes Netz braucht einen Namen und mindestens eine Adresse.</span>}
      </div>
      {saving && <ConfirmModal draft={draft} data={data} onClose={() => setSaving(false)} />}
    </Card>
  );
}

function ConfirmModal({ draft, data, onClose }: { draft: Draft; data: ModuleNetworksView; onClose: () => void }) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  /** Rückfrage des Servers: diese Module wären von hier aus gesperrt */
  const [lockout, setLockout] = useState<string | null>(null);
  const opened = data.modules.filter((m) => m.networkIds.length && !draft.modules[m.id]?.length).map((m) => m.name);

  const save = useMutation({
    mutationFn: () => api<ModuleNetworksView>('/admin/module-networks', { method: 'PUT', body: { ...payload(draft), code: code.trim(), force: !!lockout } }),
    onSuccess: (res) => {
      onClose();
      toast.success('Netze gespeichert');
      qc.setQueryData(networksKey, res);
      // Bereiche und Konten in der Oberfläche richten sich danach
      void qc.invalidateQueries({ queryKey: qk.app });
      void qc.invalidateQueries({ queryKey: qk.accounts });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === 'own_ip_excluded') setLockout(err.message);
      else {
        setCode('');
        toast.error(errorMessage(err));
      }
    },
  });
  const ready = code.trim().length >= 6 && !save.isPending;

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Änderung freigeben"
      description="Netze und Zuordnungen gelten sofort für alle Benutzer."
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant={lockout ? 'danger' : 'primary'} loading={save.isPending} disabled={!ready} onClick={() => save.mutate()}>
            {lockout ? 'Trotzdem speichern' : 'Speichern'}
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          // Die Rückfrage nur per Klick bestätigen, nicht mit einem zweiten Enter
          if (ready && !lockout) save.mutate();
        }}
      >
        {opened.length > 0 && (
          <HelpBox tone="warning">
            Danach überall erreichbar: <strong>{opened.join(', ')}</strong>
          </HelpBox>
        )}
        {lockout && <HelpBox tone="danger">{lockout}. Diese Seite bleibt erreichbar.</HelpBox>}
        <Field label="Code aus der Authenticator-App" hint="Alternativ ein Wiederherstellungscode">
          <Input value={code} onChange={(e) => setCode(e.target.value)} autoFocus autoComplete="one-time-code" className="font-mono" maxLength={20} placeholder="123456" />
        </Field>
      </form>
    </Modal>
  );
}
