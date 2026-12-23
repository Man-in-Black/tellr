/**
 * Einstellungen → PGP: eigene Schlüssel (erzeugen, importieren, öffentlichen Schlüssel herunterladen) und Schlüssel
 * von Empfängern (einfügen, suchen per Web Key Directory bzw. keys.openpgp.org).
 */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { de } from 'date-fns/locale';
import { Download, KeyRound, Plus, Search, Trash2, Upload } from 'lucide-react';
import type { PgpContactKey, PgpKeyInfo, PgpLookupResult } from '@tellr/shared';
import { Badge, Button, Card, Checkbox, EmptyState, Field, IconButton, Input, Modal, PageHeader, Select, Skeleton, Spinner, Textarea, useConfirm } from '@/components/ui';
import { api, apiUrl, errorMessage } from '@/lib/api';
import { useAccountsWith, useAppInfo } from '@/lib/queries';
import { fp, saveKeyWithConfirm } from './replace';

const pk = { keys: ['pgp', 'keys'] as const, contacts: ['pgp', 'contacts'] as const };

const SOURCE: Record<PgpContactKey['source'], string> = { import: 'importiert', wkd: 'WKD', keyserver: 'Schlüsselserver', mail: 'aus Mail' };

export function PgpSection() {
  const qc = useQueryClient();
  const { confirm, dialog } = useConfirm();
  const keys = useQuery({ queryKey: pk.keys, queryFn: () => api<PgpKeyInfo[]>('/pgp/keys') });
  const contacts = useQuery({ queryKey: pk.contacts, queryFn: () => api<PgpContactKey[]>('/pgp/contacts') });
  const [generating, setGenerating] = useState(false);
  const [importing, setImporting] = useState<'own' | 'contact' | null>(null);
  const [lookup, setLookup] = useState('');
  const [keyserver, setKeyserver] = useState(false);
  const [searching, setSearching] = useState(false);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['pgp'] });

  const removeKey = async (k: PgpKeyInfo) => {
    if (!(await confirm(<>Eigenen Schlüssel {k.keyId} löschen? Mails, die an ihn verschlüsselt wurden, lassen sich danach in Tellr nicht mehr lesen.</>, { danger: true }))) return;
    await api(`/pgp/keys/${k.id}`, { method: 'DELETE' }).catch((e) => toast.error(errorMessage(e)));
    refresh();
  };
  const removeContact = async (c: PgpContactKey) => {
    await api(`/pgp/contacts/${encodeURIComponent(c.email)}`, { method: 'DELETE' }).catch((e) => toast.error(errorMessage(e)));
    refresh();
  };
  const search = async () => {
    const email = lookup.trim();
    if (!email) return;
    setSearching(true);
    try {
      const r = await saveKeyWithConfirm((confirmed) => api<PgpLookupResult>('/pgp/lookup', { method: 'POST', body: { email, keyserver, confirmed } }), confirm);
      if (!r) return;
      if (r.found.length) toast.success(`Schlüssel für ${email} gefunden und gespeichert`);
      else toast.info(`Kein Schlüssel gefunden (gesucht: ${r.searched.join(', ')})`);
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        icon={<KeyRound />}
        title="PGP"
        description="Mails mit OpenPGP signieren und verschlüsseln – kompatibel mit Thunderbird, Outlook (GpgOL), Proton Mail und anderen PGP-Programmen."
      />

      <Card
        title="Eigene Schlüssel"
        icon={<KeyRound />}
        actions={
          <div className="flex gap-1.5">
            <Button size="sm" variant="ghost" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => setImporting('own')}>
              Importieren
            </Button>
            <Button size="sm" variant="primary" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => setGenerating(true)}>
              Neuer Schlüssel
            </Button>
          </div>
        }
      >
        {keys.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : !keys.data?.length ? (
          <EmptyState icon={<KeyRound />} title="Noch kein eigener Schlüssel">
            Erzeuge einen Schlüssel für deine Adresse oder importiere einen vorhandenen (z. B. aus Thunderbird oder GnuPG).
          </EmptyState>
        ) : (
          <ul className="-mx-2 divide-y divide-border">
            {keys.data.map((k) => (
              <li key={k.id} className="flex items-start gap-3 px-2 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">{k.userIds[0] ?? k.emails.join(', ')}</div>
                  <div className="break-all font-mono text-xs text-muted">{fp(k.fingerprint)}</div>
                  <div className="text-xs text-muted">
                    {k.algorithm} · erstellt {format(new Date(k.createdAt), 'd. MMM yyyy', { locale: de })}
                    {k.expiresAt ? ` · läuft ab ${format(new Date(k.expiresAt), 'd. MMM yyyy', { locale: de })}` : ''}
                  </div>
                </div>
                <a href={apiUrl(`/pgp/keys/${k.id}/public`)} download className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-muted hover:bg-hover hover:text-fg" title="Öffentlichen Schlüssel herunterladen (zum Weitergeben)">
                  <Download className="h-3.5 w-3.5" /> Öffentlich
                </a>
                <IconButton label="Löschen" size="icon-sm" onClick={() => void removeKey(k)}>
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">
          Der private Schlüssel liegt verschlüsselt auf dem Tellr-Server (wie S/MIME-Zertifikate). Gib anderen deinen <strong>öffentlichen</strong> Schlüssel – als
          Anhang oder über das Web Key Directory deiner Domain.
        </p>
      </Card>

      <Card
        title="Schlüssel von Empfängern"
        icon={<KeyRound />}
        actions={
          <Button size="sm" variant="ghost" icon={<Upload className="h-3.5 w-3.5" />} onClick={() => setImporting('contact')}>
            Einfügen
          </Button>
        }
      >
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <Field label="Schlüssel suchen" className="min-w-56 flex-1">
            <Input value={lookup} onChange={(e) => setLookup(e.target.value)} placeholder="name@firma.de" type="email" onKeyDown={(e) => e.key === 'Enter' && void search()} />
          </Field>
          <Button onClick={() => void search()} disabled={searching || !lookup.trim()} icon={searching ? <Spinner className="h-3.5 w-3.5" /> : <Search className="h-4 w-4" />}>
            Suchen
          </Button>
          <Checkbox checked={keyserver} onChange={setKeyserver} label="auch bei keys.openpgp.org" />
        </div>
        {contacts.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : !contacts.data?.length ? (
          <p className="text-sm text-muted">Noch keine Schlüssel. Beim verschlüsselten Senden sucht Tellr fehlende Schlüssel automatisch im Web Key Directory der Empfänger.</p>
        ) : (
          <ul className="-mx-2 divide-y divide-border">
            {contacts.data.map((c) => (
              <li key={c.email} className="flex items-start gap-3 px-2 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{c.email}</span>
                    <Badge tone="neutral" className="px-1.5 py-0 text-[10px]">
                      {SOURCE[c.source]}
                    </Badge>
                  </div>
                  <div className="break-all font-mono text-xs text-muted">{fp(c.fingerprint)}</div>
                </div>
                <IconButton label="Entfernen" size="icon-sm" onClick={() => void removeContact(c)}>
                  <Trash2 className="h-4 w-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 text-xs text-muted">Vergleiche den Fingerabdruck bei Gelegenheit mit dem Empfänger (z. B. am Telefon) – erst dann ist sicher, dass der Schlüssel echt ist.</p>
      </Card>

      <GenerateDialog open={generating} onClose={() => setGenerating(false)} onDone={refresh} />
      <ImportDialog mode={importing} onClose={() => setImporting(null)} onDone={refresh} />
      {dialog}
    </div>
  );
}

function GenerateDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const app = useAppInfo().data;
  const accounts = useAccountsWith('mail');
  const addresses = [...new Set([app?.user?.email, ...accounts.map((a) => a.email)].filter((e): e is string => !!e).map((e) => e.toLowerCase()))];
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const chosen = email || addresses[0] || '';
  const run = async () => {
    setBusy(true);
    try {
      await api('/pgp/keys/generate', { method: 'POST', body: { email: chosen } });
      toast.success('Schlüssel erzeugt');
      onDone();
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Neuer PGP-Schlüssel"
      description="Moderner Curve25519-Schlüssel für eine deiner Adressen."
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void run()} disabled={busy || !chosen} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
            Erzeugen
          </Button>
        </>
      }
    >
      <Field label="Adresse">
        <Select value={chosen} onChange={(e) => setEmail(e.target.value)}>
          {addresses.map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </Select>
      </Field>
    </Modal>
  );
}

function ImportDialog({ mode, onClose, onDone }: { mode: 'own' | 'contact' | null; onClose: () => void; onDone: () => void }) {
  const [armored, setArmored] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const own = mode === 'own';
  const { confirm, dialog } = useConfirm();
  const close = () => {
    setArmored('');
    setPassphrase('');
    onClose();
  };
  const run = async () => {
    setBusy(true);
    try {
      if (own) await api('/pgp/keys/import', { method: 'POST', body: { armored, passphrase: passphrase || undefined } });
      else if (!(await saveKeyWithConfirm((confirmed) => api<PgpContactKey[]>('/pgp/contacts', { method: 'POST', body: { armored, confirmed } }), confirm))) return;
      toast.success('Schlüssel importiert');
      onDone();
      close();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const readFile = async (f: File | undefined) => {
    if (f) setArmored(await f.text());
  };
  return (
    <Modal
      open={!!mode}
      onClose={close}
      size="lg"
      title={own ? 'Eigenen Schlüssel importieren' : 'Schlüssel eines Empfängers einfügen'}
      description={own ? 'Privaten Schlüssel als Text einfügen („-----BEGIN PGP PRIVATE KEY BLOCK-----“) oder .asc-Datei wählen.' : 'Öffentlichen Schlüssel als Text einfügen („-----BEGIN PGP PUBLIC KEY BLOCK-----“) oder .asc-Datei wählen.'}
      footer={
        <>
          <Button onClick={close}>Abbrechen</Button>
          <Button variant="primary" onClick={() => void run()} disabled={busy || armored.length < 50} icon={busy ? <Spinner className="h-3.5 w-3.5" /> : undefined}>
            Importieren
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        {dialog}
        <input type="file" accept=".asc,.gpg,.pgp,.key,text/plain,application/pgp-keys" onChange={(e) => void readFile(e.target.files?.[0])} className="text-sm" />
        <Textarea value={armored} onChange={(e) => setArmored(e.target.value)} className="min-h-48 font-mono text-xs" spellCheck={false} />
        {own && (
          <Field label="Passphrase des Schlüssels" hint="Tellr entsperrt den Schlüssel einmalig und speichert ihn verschlüsselt auf dem Server.">
            <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoComplete="off" />
          </Field>
        )}
      </div>
    </Modal>
  );
}
