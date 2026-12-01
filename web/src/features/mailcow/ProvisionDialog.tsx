/**
 * Provisionierung in einem Schritt: mailcow-Postfach anlegen, optional Tellr-Benutzer
 * anlegen bzw. auswählen und direkt ein mailcow-Konto (Mail + SOGo) einrichten.
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { CheckCircle2, KeyRound, Sparkles } from 'lucide-react';
import type { MailcowInstanceInfo, MailcowMailboxTemplate, MailcowProvisionRequest, MailcowProvisionResult, UserBrief } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Badge, Button, Checkbox, CodeBox, Field, Input, Modal, Select, Switch, Tabs } from '@/components/ui';
import { formatBytes, generatePassword, mk, useDomains, useMailboxTemplates } from './api';

type UserMode = 'none' | 'existing' | 'new';

const MB = 1048576;
const PROTOCOL_NAMES: Record<string, string> = { imap: 'IMAP', pop3: 'POP3', smtp: 'SMTP', sieve: 'Sieve', eas: 'ActiveSync', dav: 'DAV' };

export function ProvisionDialog({ instance, onClose }: { instance: MailcowInstanceInfo; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: domains } = useDomains(instance.id);
  const templatesQuery = useMailboxTemplates(instance.id);
  const templates = templatesQuery.data ?? [];
  const noTemplates = templatesQuery.isError || (templatesQuery.isSuccess && !templates.length);
  const { data: users } = useQuery({ queryKey: ['mailcow', 'users'], queryFn: () => api<UserBrief[]>('/mailcow/users') });

  const [localPart, setLocalPart] = useState('');
  const [domain, setDomain] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState(() => generatePassword());
  const [quotaMb, setQuotaMb] = useState(3072);
  const [active, setActive] = useState(true);
  const [mode, setMode] = useState<UserMode>('new');
  const [userId, setUserId] = useState('');
  const [kEmail, setKEmail] = useState('');
  const [kPassword, setKPassword] = useState(() => generatePassword(14));
  const [mustChange, setMustChange] = useState(true);
  const [addAccount, setAddAccount] = useState(true);
  const [templateId, setTemplateId] = useState('');
  const [result, setResult] = useState<MailcowProvisionResult | null>(null);

  const template = templates.find((t) => t.id === templateId);
  const dom = domains?.find((d) => d.domain === domain);

  /** Vorlage wählen und deren Kontingent und Aktiv-Status ins Formular übernehmen (wie in mailcow) */
  const applyTemplate = (t: MailcowMailboxTemplate | undefined) => {
    setTemplateId(t?.id ?? '');
    if (!t) return;
    setQuotaMb(Math.round(t.quota / MB));
    setActive(t.active);
  };

  useEffect(() => {
    if (!domain && domains?.length) setDomain(domains[0]!.domain);
  }, [domains, domain]);

  // Vorbelegung mit der mailcow-Vorlage „Default“ (die Liste kommt sortiert, Default zuerst)
  useEffect(() => {
    if (!templateId && templates.length) applyTemplate(templates[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [templates]);

  // Ohne Vorlagen (ältere mailcow-Versionen): Standard-Kontingent der Domain übernehmen
  const domDefaultMb =
    dom?.defMailboxQuota !== undefined ? Math.round(Math.min(dom.defMailboxQuota, Math.max(0, dom.maxNewMailboxQuota ?? Infinity)) / MB) : undefined;
  useEffect(() => {
    if (noTemplates && domDefaultMb !== undefined) setQuotaMb(domDefaultMb);
  }, [noTemplates, domain, domDefaultMb]);

  // Grenzen der Domain: Höchstwert je Postfach und noch freier Domain-Speicher
  const maxNewMb = dom?.maxNewMailboxQuota !== undefined ? Math.max(0, Math.floor(dom.maxNewMailboxQuota / MB)) : undefined;
  const quotaError =
    maxNewMb !== undefined && quotaMb > maxNewMb
      ? maxNewMb === 0
        ? 'Das Kontingent der Domain ist ausgeschöpft'
        : `Höchstens ${maxNewMb.toLocaleString('de-DE')} MB möglich`
      : quotaMb < 0
        ? 'Ungültiges Kontingent'
        : undefined;
  const quotaHint = [
    dom?.maxMailboxQuota ? `max. ${formatBytes(dom.maxMailboxQuota)} je Postfach` : null,
    dom?.maxQuota ? `${formatBytes(Math.max(0, dom.maxQuota - (dom.quotaUsed ?? 0)))} in der Domain frei` : null,
    '0 = unbegrenzt',
  ]
    .filter(Boolean)
    .join(' · ');

  const address = localPart && domain ? `${localPart}@${domain}`.toLowerCase() : '';
  useEffect(() => {
    // Tellr-Login standardmäßig = Postfachadresse
    if (mode === 'new') setKEmail(address);
  }, [address, mode]);

  const run = useMutation({
    mutationFn: () => {
      const tellrUser: MailcowProvisionRequest['tellrUser'] =
        mode === 'none'
          ? { mode: 'none' }
          : mode === 'existing'
            ? { mode: 'existing', userId }
            : { mode: 'new', email: kEmail, name: name || localPart, password: kPassword, mustChangePassword: mustChange };
      const body: MailcowProvisionRequest = {
        instanceId: instance.id,
        localPart,
        domain,
        name,
        password,
        quotaMb,
        active,
        templateId: templateId || undefined,
        tellrUser,
        addAccount: mode !== 'none' && addAccount,
      };
      return api<MailcowProvisionResult>('/mailcow/provision', { method: 'POST', body });
    },
    onSuccess: (r) => {
      setResult(r);
      qc.invalidateQueries({ queryKey: mk.all });
      qc.invalidateQueries({ queryKey: ['admin'] });
      if (r.warnings.length) r.warnings.forEach((w) => toast.warning(w));
      else toast.success(`Postfach ${r.mailbox} angelegt`);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const valid =
    localPart.trim() &&
    domain &&
    password.length >= 8 &&
    !quotaError &&
    (mode !== 'existing' || userId) &&
    (mode !== 'new' || (kEmail.includes('@') && kPassword.length >= 8));

  if (result) {
    return (
      <Modal
        open
        onClose={onClose}
        title="Fertig eingerichtet"
        footer={
          <Button variant="primary" onClick={onClose}>
            Schließen
          </Button>
        }
      >
        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl border border-success/30 bg-success/5 p-3">
            <CheckCircle2 className="h-5 w-5 shrink-0 text-success" />
            <div className="text-sm">
              Postfach <strong>{result.mailbox}</strong> wurde angelegt
              {result.userId ? ' und mit dem Tellr-Benutzer verknüpft' : ''}
              {result.accountId ? ' – das Konto ist direkt einsatzbereit.' : '.'}
            </div>
          </div>
          <Field label="Postfach-Passwort (nur jetzt sichtbar)">
            <CodeBox value={password} />
          </Field>
          {mode === 'new' && result.userId && (
            <Field label="Tellr-Anmeldung" hint={mustChange ? 'Muss beim ersten Login geändert werden.' : undefined}>
              <CodeBox value={`${kEmail} / ${kPassword}`} />
            </Field>
          )}
        </div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      size="lg"
      onClose={onClose}
      title="Neues Postfach"
      description={`Auf ${instance.name} (${instance.hostname})`}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" icon={<Sparkles className="h-4 w-4" />} loading={run.isPending} disabled={!valid} onClick={() => run.mutate()}>
            Anlegen
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        <section className="space-y-4">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Postfach</h3>
          {templates.length > 0 && (
            <Field label="Vorlage" hint="Übernimmt Kontingent, Protokolle, Tags, Rechte, TLS- und Quarantäne-Einstellungen aus mailcow.">
              <Select value={templateId} onChange={(e) => applyTemplate(templates.find((t) => t.id === e.target.value))}>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.quota ? formatBytes(t.quota) : 'unbegrenzt'})
                  </option>
                ))}
              </Select>
              {template && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {template.protocols.map((p) => (
                    <Badge key={p}>{PROTOCOL_NAMES[p] ?? p}</Badge>
                  ))}
                  {template.sogoAccess && <Badge>SOGo</Badge>}
                  {template.tags.map((t) => (
                    <Badge key={`tag-${t}`} tone="info">
                      #{t}
                    </Badge>
                  ))}
                  {template.forcePwUpdate && <Badge tone="warning">Passwortwechsel erzwingen</Badge>}
                </div>
              )}
            </Field>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Adresse">
              <div className="flex items-center gap-1.5">
                <Input value={localPart} onChange={(e) => setLocalPart(e.target.value.replace(/\s/g, ''))} placeholder="vorname.nachname" />
                <span className="text-muted">@</span>
                <Select value={domain} onChange={(e) => setDomain(e.target.value)} className="min-w-36">
                  {(domains ?? []).map((d) => (
                    <option key={d.domain} value={d.domain}>
                      {d.domain}
                    </option>
                  ))}
                </Select>
              </div>
            </Field>
            <Field label="Anzeigename">
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Max Mustermann" />
            </Field>
            <Field label="Passwort">
              <div className="flex gap-2">
                <Input value={password} onChange={(e) => setPassword(e.target.value)} className="font-mono" autoComplete="new-password" />
                <Button icon={<KeyRound className="h-4 w-4" />} onClick={() => setPassword(generatePassword())} title="Neues Passwort erzeugen" />
              </div>
            </Field>
            <Field label="Kontingent (MB)" hint={quotaHint} error={quotaError}>
              <Input type="number" min={0} max={maxNewMb} value={quotaMb} onChange={(e) => setQuotaMb(Number(e.target.value))} />
            </Field>
          </div>
          <Switch checked={active} onChange={setActive} label="Postfach sofort aktiv" />
        </section>

        <section className="space-y-4 border-t border-border pt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Tellr-Benutzer</h3>
          <Tabs<UserMode>
            value={mode}
            onChange={setMode}
            tabs={[
              { value: 'new', label: 'Neu anlegen' },
              { value: 'existing', label: 'Vorhandenen wählen' },
              { value: 'none', label: 'Nur Postfach' },
            ]}
          />
          {mode === 'existing' && (
            <Field label="Benutzer">
              <Select value={userId} onChange={(e) => setUserId(e.target.value)}>
                <option value="">Bitte wählen …</option>
                {(users ?? []).map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.name} ({u.email})
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {mode === 'new' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Login-E-Mail">
                <Input type="email" value={kEmail} onChange={(e) => setKEmail(e.target.value)} />
              </Field>
              <Field label="Start-Passwort für Tellr">
                <Input value={kPassword} onChange={(e) => setKPassword(e.target.value)} className="font-mono" />
              </Field>
              <Checkbox checked={mustChange} onChange={setMustChange} label="Passwort beim ersten Login ändern" />
            </div>
          )}
          {mode !== 'none' && (
            <Checkbox
              checked={addAccount}
              onChange={setAddAccount}
              label="Konto direkt einrichten (E-Mail, Kalender, Kontakte und Aufgaben über SOGo)"
            />
          )}
          {template?.forcePwUpdate && mode !== 'none' && addAccount && (
            <p className="text-xs text-muted">
              Der erzwungene Passwortwechsel der Vorlage entfällt, weil Tellr das Konto direkt mit diesem Passwort einrichtet.
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}
