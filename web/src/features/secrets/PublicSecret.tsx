/**
 * Öffentliche Seite eines sicheren Links (/s/<id>#<Schlüssel>, ohne Anmeldung, außerhalb der App-Shell):
 * Angaben zeigen, erst auf Klick abrufen (zählt einen Abruf), im Browser entschlüsseln, Inhalt anzeigen/kopieren.
 * Der Schlüssel wird beim Laden aus der Adresszeile entfernt (landet so nicht im Verlauf).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Check, Copy, Eye, KeyRound, Lock, ShieldAlert } from 'lucide-react';
import type { SecretLinkPayload, SecretLinkPublicMeta } from '@tellr/shared';
import { api, ApiError, errorMessage } from '@/lib/api';
import { Button, Field, Input, Spinner } from '@/components/ui';
import { BrandMark } from '@/pages/AuthLayout';
import { decryptSecret } from './crypto';

export const secretLinkId = (pathname: string) => pathname.match(/^\/s\/([A-Za-z0-9_-]{22})\/?$/)?.[1] ?? null;

let takenKey: string | null = null;

/** Schlüssel einmal aus dem Fragment lesen und aus der Adresszeile entfernen (wiederholte Aufrufe liefern denselben) */
function takeKey(): string {
  if (takenKey === null) {
    takenKey = window.location.hash.replace(/^#/, '');
    if (takenKey) window.history.replaceState(null, '', window.location.pathname);
  }
  return takenKey;
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="auth-backdrop flex min-h-full items-start justify-center overflow-auto p-4 sm:items-center">
      <div className="w-full max-w-[520px] py-6">
        <div className="rounded-2xl border border-border/80 bg-surface/95 p-5 shadow-pop backdrop-blur-xl sm:p-7">{children}</div>
        <div className="mt-4 flex items-center justify-center gap-1.5 text-xs text-muted">
          <BrandMark className="h-4 w-4" /> Sicher übermittelt mit Tellr
        </div>
      </div>
    </div>
  );
}

function Gone() {
  return (
    <Shell>
      <div className="flex items-center gap-2">
        <ShieldAlert className="h-5 w-5 text-muted" />
        <h1 className="text-lg font-semibold">Link nicht mehr verfügbar</h1>
      </div>
      <p className="mt-2 text-sm text-muted">Der Link wurde bereits abgerufen, ist abgelaufen oder wurde widerrufen. Bitte frage beim Absender nach einem neuen Link.</p>
    </Shell>
  );
}

export default function PublicSecretRoute({ pathname }: { pathname: string }) {
  const id = secretLinkId(pathname);
  const [key] = useState(takeKey);
  if (!id) return <Gone />;
  return <SecretPage id={id} keyB64={key} />;
}

function SecretPage({ id, keyB64 }: { id: string; keyB64: string }) {
  const meta = useQuery({
    queryKey: ['secret-public', id],
    queryFn: () => api<SecretLinkPublicMeta>(`/secrets/public/${id}`),
    retry: false,
    staleTime: Infinity,
  });
  const [payload, setPayload] = useState<SecretLinkPayload | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    document.title = 'Sicherer Link · Tellr';
  }, []);

  if (meta.isLoading) {
    return (
      <Shell>
        <Spinner className="mx-auto h-6 w-6" />
      </Shell>
    );
  }
  if (meta.error instanceof ApiError && meta.error.status === 404 && !payload) return <Gone />;
  if (meta.error && !payload) {
    return (
      <Shell>
        <h1 className="text-lg font-semibold">Link nicht verfügbar</h1>
        <p className="mt-2 text-sm text-muted">{errorMessage(meta.error)}</p>
      </Shell>
    );
  }
  if (!keyB64) {
    return (
      <Shell>
        <h1 className="text-lg font-semibold">Link unvollständig</h1>
        <p className="mt-2 text-sm text-muted">Dem Link fehlt der Schlüssel (der Teil nach dem „#“). Bitte kopiere den Link vollständig aus der Nachricht.</p>
      </Shell>
    );
  }

  const m = meta.data;
  const needsPass = !!(payload?.salt ?? m?.hasPassphrase);

  /** Abrufen (einmalig) und entschlüsseln; bei falscher Passphrase bleibt das Chiffrat im Speicher für weitere Versuche */
  const reveal = async () => {
    setBusy(true);
    setError(null);
    try {
      const p = payload ?? (await api<SecretLinkPayload>(`/secrets/public/${id}/open`, { method: 'POST' }));
      setPayload(p);
      try {
        setText(await decryptSecret(p, keyB64, p.salt ? passphrase : null));
      } catch {
        setError(p.salt ? 'Passphrase falsch – bitte erneut versuchen.' : 'Entschlüsseln fehlgeschlagen – ist der Link vollständig?');
      }
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? 'Der Link ist nicht mehr verfügbar.' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  if (text !== null) {
    return (
      <Shell>
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-primary" />
          <h1 className="text-lg font-semibold">Geheimer Inhalt</h1>
        </div>
        <pre className="mt-4 max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-border bg-surface-2 p-3 font-mono text-sm">{text}</pre>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            icon={copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
            onClick={() =>
              void navigator.clipboard.writeText(text).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? 'Kopiert' : 'Kopieren'}
          </Button>
        </div>
        <p className="mt-4 text-xs text-muted">
          {payload && payload.remainingViews > 0
            ? `Der Link kann noch ${payload.remainingViews}-mal abgerufen werden.`
            : 'Der Inhalt wurde auf dem Server gelöscht – nach dem Schließen dieser Seite ist er nicht mehr abrufbar. Speichere ihn bei Bedarf sicher, z. B. in einem Passwortmanager.'}
        </p>
      </Shell>
    );
  }

  return (
    <Shell>
      <div className="flex items-center gap-2">
        <Lock className="h-5 w-5 text-primary" />
        <h1 className="text-lg font-semibold">Sicherer Link</h1>
      </div>
      <p className="mt-2 text-sm text-muted">
        {m ? (
          <>
            <strong className="text-fg">{m.senderName}</strong> hat dir vertrauliche Informationen geschickt. Sie werden erst in deinem Browser entschlüsselt.
            {m.remainingViews === 1 ? ' Der Link funktioniert nur ein einziges Mal.' : ` Der Link kann noch ${m.remainingViews}-mal abgerufen werden.`}
          </>
        ) : (
          'Vertrauliche Informationen, die erst in deinem Browser entschlüsselt werden.'
        )}
      </p>
      {m && <p className="mt-1 text-xs text-muted">Gültig bis {new Date(m.expiresAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' })}</p>}
      {needsPass && (
        <Field label="Passphrase" hint="Die Passphrase hast du vom Absender auf einem anderen Weg bekommen." className="mt-4">
          <Input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} autoFocus onKeyDown={(e) => e.key === 'Enter' && passphrase && void reveal()} />
        </Field>
      )}
      {error && <p className="mt-3 text-sm text-danger">{error}</p>}
      <Button variant="primary" className="mt-4 w-full justify-center" disabled={busy || (needsPass && !passphrase)} onClick={() => void reveal()} icon={busy ? <Spinner className="h-4 w-4" /> : <Eye className="h-4 w-4" />}>
        Anzeigen
      </Button>
    </Shell>
  );
}
