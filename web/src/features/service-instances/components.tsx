/**
 * Gemeinsame Oberfläche für Dienste mit mehreren Instanzen (Paperless, Mail-Archiver, BookStack):
 * Instanzwahl, persönliche Zugangsdaten je Instanz, eigene Instanzen und Einrichtung in Auswahldialogen.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { KeyRound, Pencil, PlugZap, Plus, Server, Trash2, User } from 'lucide-react';
import type { InstanceService, ServiceUserConfig, ServiceUserInstance } from '@tellr/shared';
import { api, errorMessage } from '@/lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Skeleton, useConfirm } from '@/components/ui';
import { cn } from '@/lib/utils';
import { SERVICE_PATH, serviceKeys, setInstance, useServiceConfig, type InstanceKey } from './api';

/** Texte und Eigenheiten eines Dienstes */
export interface ServiceTexts {
  service: InstanceService;
  /** z. B. „Paperless“ */
  label: string;
  icon: ReactNode;
  /** z. B. „API-Token“ */
  secretLabel: string;
  /** Wo der Benutzer seine Zugangsdaten im Dienst erzeugt */
  secretHelp: string;
  secretPlaceholder?: string;
  /** BookStack: Token-ID + Secret */
  needsTokenId?: boolean;
  /** Beschriftung des Felds Token-ID (z. B. „Benutzername“ bei Checkmk) */
  tokenIdLabel?: string;
  urlPlaceholder: string;
}

/* ───────────────────────────── Instanzwahl ───────────────────────────── */

/** Auswahl der Instanz – nur sichtbar, wenn mehrere eingerichtet sind; onChange z. B. zum Zurücksetzen der Auswahl */
export function InstanceSwitcher({ texts, className, onChange }: { texts: ServiceTexts; className?: string; onChange?: () => void }) {
  const { data } = useServiceConfig(texts.service);
  if (!data || data.ready.length < 2) return null;
  return (
    <Select
      aria-label={`${texts.label}-Instanz`}
      title={`${texts.label}-Instanz`}
      value={data.active?.id ?? ''}
      onChange={(e) => {
        setInstance(texts.service, e.target.value);
        onChange?.();
      }}
      className={cn('h-8 py-0 text-sm', className)}
    >
      {data.ready.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name}
        </option>
      ))}
    </Select>
  );
}

/** Links mit ?instance=… (Zeitstrahl, Suche) wählen diese Instanz und entfernen den Parameter wieder */
export function useInstanceFromUrl(service: InstanceKey) {
  const [params, setParams] = useSearchParams();
  const wanted = params.get('instance');
  useEffect(() => {
    if (!wanted) return;
    setInstance(service, wanted);
    const next = new URLSearchParams(params);
    next.delete('instance');
    setParams(next, { replace: true });
  }, [wanted, service, params, setParams]);
}

/* ───────────────────────────── Zugangsdaten ───────────────────────────── */

function useAfterChange(texts: ServiceTexts) {
  const qc = useQueryClient();
  return (cfg: ServiceUserConfig) => {
    qc.setQueryData(serviceKeys.config(texts.service), cfg);
    void qc.invalidateQueries({ queryKey: [texts.service] });
  };
}

function SecretFields({
  texts,
  instance,
  secret,
  setSecret,
  tokenId,
  setTokenId,
}: {
  texts: ServiceTexts;
  instance?: ServiceUserInstance;
  secret: string;
  setSecret: (v: string) => void;
  tokenId: string;
  setTokenId: (v: string) => void;
}) {
  const configured = !!instance?.configured;
  return (
    <>
      {texts.needsTokenId && (
        <Field label={texts.tokenIdLabel ?? 'Token-ID'} hint={configured ? undefined : texts.secretHelp}>
          <Input value={tokenId} onChange={(e) => setTokenId(e.target.value)} placeholder={instance?.tokenId ?? texts.tokenIdLabel ?? 'Token-ID'} autoComplete="off" className="font-mono" />
        </Field>
      )}
      <Field
        label={texts.needsTokenId ? 'Token-Secret' : `Persönlicher ${texts.secretLabel}`}
        hint={
          configured
            ? `Hinterlegt${instance?.tokenHint && !texts.needsTokenId ? `: ${instance.tokenHint}` : ''} – leer lassen, um ihn zu behalten.`
            : texts.needsTokenId
              ? 'Wird nur einmal beim Erstellen angezeigt.'
              : texts.secretHelp
        }
      >
        <Input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          placeholder={texts.secretPlaceholder ?? texts.secretLabel}
          autoComplete="off"
          className="font-mono"
        />
      </Field>
    </>
  );
}

/** Zugangsdaten für eine (zugewiesene oder eigene) Instanz hinterlegen */
function CredentialForm({ texts, instance, compact, onSaved }: { texts: ServiceTexts; instance: ServiceUserInstance; compact?: boolean; onSaved?: () => void }) {
  const after = useAfterChange(texts);
  const [secret, setSecret] = useState('');
  const [tokenId, setTokenId] = useState('');
  const save = useMutation({
    mutationFn: () =>
      api<ServiceUserConfig>(`${SERVICE_PATH[texts.service]}/me/instances/${encodeURIComponent(instance.id)}/credentials`, {
        method: 'PUT',
        body: { ...(secret.trim() ? { secret: secret.trim() } : {}), ...(tokenId.trim() ? { tokenId: tokenId.trim() } : {}) },
      }),
    onSuccess: (cfg) => {
      after(cfg);
      setSecret('');
      setTokenId('');
      toast.success(`Verbindung zu „${instance.name}“ hergestellt`);
      onSaved?.();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const missing = !instance.configured && (!secret.trim() || (texts.needsTokenId && !tokenId.trim()));
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <SecretFields texts={texts} instance={instance} secret={secret} setSecret={setSecret} tokenId={tokenId} setTokenId={setTokenId} />
      <Button type="submit" variant="primary" icon={<PlugZap className="h-4 w-4" />} loading={save.isPending} disabled={missing} className={compact ? 'w-full justify-center' : undefined}>
        {instance.configured ? 'Speichern & prüfen' : 'Verbinden'}
      </Button>
    </form>
  );
}

/** Eigene Instanz anlegen bzw. bearbeiten */
function PersonalForm({ texts, instance, onDone }: { texts: ServiceTexts; instance?: ServiceUserInstance; onDone: () => void }) {
  const after = useAfterChange(texts);
  const [name, setName] = useState(instance?.name ?? '');
  const [url, setUrl] = useState(instance?.baseUrl ?? '');
  const [secret, setSecret] = useState('');
  const [tokenId, setTokenId] = useState('');
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: name.trim() || undefined,
        baseUrl: url.trim(),
        ...(secret.trim() ? { secret: secret.trim() } : {}),
        ...(tokenId.trim() ? { tokenId: tokenId.trim() } : {}),
      };
      const base = `${SERVICE_PATH[texts.service]}/me/instances`;
      return instance
        ? api<ServiceUserConfig>(`${base}/${encodeURIComponent(instance.id)}`, { method: 'PUT', body: { ...body, name: name.trim() || instance.name } })
        : api<ServiceUserConfig>(base, { method: 'POST', body });
    },
    onSuccess: (cfg) => {
      after(cfg);
      toast.success(instance ? 'Gespeichert' : 'Eigene Instanz verbunden');
      onDone();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" hint="Leer = Hostname">
          <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} placeholder="z. B. Privat" />
        </Field>
        <Field label="Adresse">
          <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder={texts.urlPlaceholder} />
        </Field>
      </div>
      <SecretFields texts={texts} instance={instance} secret={secret} setSecret={setSecret} tokenId={tokenId} setTokenId={setTokenId} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" icon={<PlugZap className="h-4 w-4" />} loading={save.isPending} disabled={!url.trim() || (!instance && !secret.trim())}>
          {instance ? 'Speichern & prüfen' : 'Verbinden'}
        </Button>
        <Button type="button" onClick={onDone}>
          Abbrechen
        </Button>
      </div>
    </form>
  );
}

/* ───────────────────────────── Benutzer-Einstellungen ───────────────────────────── */

function InstanceCard({ texts, instance, stats }: { texts: ServiceTexts; instance: ServiceUserInstance; stats?: (instanceId: string) => ReactNode }) {
  const after = useAfterChange(texts);
  const { confirm, dialog } = useConfirm();
  const [editing, setEditing] = useState(false);
  const base = `${SERVICE_PATH[texts.service]}/me/instances/${encodeURIComponent(instance.id)}`;

  const disconnect = async () => {
    const text = instance.personal
      ? `Eigene Instanz „${instance.name}“ entfernen? Der gespeicherte ${texts.secretLabel} wird gelöscht.`
      : `Verbindung zu „${instance.name}“ trennen? Der gespeicherte ${texts.secretLabel} wird gelöscht.`;
    if (!(await confirm(text, { danger: true }))) return;
    try {
      after(await api<ServiceUserConfig>(instance.personal ? base : `${base}/credentials`, { method: 'DELETE' }));
      toast.success(instance.personal ? 'Instanz entfernt' : 'Verbindung getrennt');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  return (
    <Card
      title={instance.name}
      icon={instance.personal ? <User /> : <Server />}
      description={instance.baseUrl}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          {instance.personal && <Badge tone="neutral">Eigene</Badge>}
          {instance.configured ? <Badge tone="success">Verbunden</Badge> : <Badge tone="warning">Nicht eingerichtet</Badge>}
          {instance.personal && !editing && (
            <Button size="sm" variant="ghost" icon={<Pencil className="h-3.5 w-3.5" />} onClick={() => setEditing(true)}>
              Bearbeiten
            </Button>
          )}
          {(instance.configured || instance.personal) && (
            <Button size="sm" variant="ghost" className="text-danger" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={disconnect}>
              {instance.personal ? 'Entfernen' : 'Trennen'}
            </Button>
          )}
        </div>
      }
    >
      <div className="space-y-4">
        {instance.configured && stats?.(instance.id)}
        {editing ? <PersonalForm texts={texts} instance={instance} onDone={() => setEditing(false)} /> : <CredentialForm texts={texts} instance={instance} />}
      </div>
      {dialog}
    </Card>
  );
}

/**
 * Einstellungsseite eines Dienstes: je zugewiesener bzw. eigener Instanz eine Karte mit den persönlichen
 * Zugangsdaten, darunter „Eigene Instanz hinzufügen“.
 */
export function ServiceInstancesSettings({ texts, stats }: { texts: ServiceTexts; stats?: (instanceId: string) => ReactNode }) {
  const { data: config, isLoading } = useServiceConfig(texts.service);
  const [adding, setAdding] = useState(false);

  if (isLoading || !config) return <Skeleton className="h-40 w-full rounded-2xl" />;
  if (!config.enabled) {
    return (
      <Card>
        <p className="text-sm text-muted">Die {texts.label}-Anbindung ist vom Administrator deaktiviert.</p>
      </Card>
    );
  }
  return (
    <div className="space-y-4">
      {!config.instances.length && !adding && (
        <Card>
          <EmptyState icon={texts.icon} title={`Keine ${texts.label}-Instanz zugewiesen`}>
            Die Administration hat dir noch keine Instanz zugewiesen. Du kannst unten eine eigene verbinden.
          </EmptyState>
        </Card>
      )}
      {config.instances.map((i) => (
        <InstanceCard key={i.id} texts={texts} instance={i} stats={stats} />
      ))}
      {adding ? (
        <Card title="Eigene Instanz" icon={<Plus />} description={`Nur für dich sichtbar – z. B. ein eigener ${texts.label}-Server.`}>
          <PersonalForm texts={texts} onDone={() => setAdding(false)} />
        </Card>
      ) : (
        <Button icon={<Plus className="h-4 w-4" />} onClick={() => setAdding(true)}>
          Eigene Instanz hinzufügen
        </Button>
      )}
    </div>
  );
}

/* ───────────────────────────── Einrichtung in Dialogen/Seiten ───────────────────────────── */

/** Einstieg, solange keine Instanz eingerichtet ist (Auswahldialog, Bereichsseite) */
export function ServiceSetup({ texts, title, intro }: { texts: ServiceTexts; title: string; intro: ReactNode }) {
  const { data: config } = useServiceConfig(texts.service);
  const [adding, setAdding] = useState(false);
  if (!config) return <Skeleton className="h-56 w-full rounded-2xl" />;
  const open = config.instances.filter((i) => !i.configured);
  return (
    <div className="mx-auto max-w-md py-4">
      <div className="mb-6 flex flex-col items-center text-center">
        <span className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-primary-soft text-primary ring-1 ring-primary/10 [&>svg]:h-7 [&>svg]:w-7">
          {texts.icon}
        </span>
        <h2 className="text-lg font-semibold tracking-tight">{title}</h2>
        <p className="mt-2 max-w-sm text-sm leading-relaxed text-muted">{intro}</p>
      </div>
      {!config.enabled ? (
        <p className="text-center text-sm text-muted">Die {texts.label}-Anbindung ist vom Administrator deaktiviert.</p>
      ) : adding || !open.length ? (
        <div className="space-y-3">
          {!open.length && !adding && <p className="text-center text-sm text-muted">Dir ist keine {texts.label}-Instanz zugewiesen. Du kannst eine eigene verbinden:</p>}
          <PersonalForm texts={texts} onDone={() => setAdding(false)} />
        </div>
      ) : (
        <div className="space-y-5">
          {open.map((i) => (
            <div key={i.id} className="space-y-3">
              {open.length > 1 && (
                <div className="flex items-center gap-2 text-sm font-medium">
                  <KeyRound className="h-4 w-4 text-muted" /> {i.name}
                  <span className="truncate text-xs font-normal text-muted">{i.baseUrl}</span>
                </div>
              )}
              <CredentialForm texts={texts} instance={i} compact />
            </div>
          ))}
          <button type="button" className="mx-auto block text-xs text-muted hover:text-fg" onClick={() => setAdding(true)}>
            Anderen Server verwenden …
          </button>
        </div>
      )}
    </div>
  );
}
