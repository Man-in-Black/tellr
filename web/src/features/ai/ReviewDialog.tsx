/**
 * Auswahl vor dem Wochenrückblick: Zeitraum, Quellen und – bei kontobezogenen Quellen wie Mails und Terminen –
 * die einzubeziehenden Konten (z. B. Postfächer). Die Auswahl wird im Browser gemerkt.
 */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { AiReviewSourceInfo } from '@tellr/shared';
import { api } from '@/lib/api';
import { Button, Checkbox, Field, Modal, Select, Spinner } from '@/components/ui';
import { REVIEW_PERIOD_LABELS, type ReviewPeriod } from './chat-store';
import { SourceIcon } from './sources';

const STORE_KEY = 'tellr.ai.review';

interface Stored {
  period: ReviewPeriod;
  /** Abgewählte Quellen (neue Quellen sind dadurch automatisch dabei) */
  off: string[];
  /** Je Quelle die gewählten Konten; fehlt/leer = alle */
  accounts: Record<string, string[]>;
}

function load(): Stored {
  const fallback: Stored = { period: 'week', off: [], accounts: {} };
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null') as Partial<Stored> | null;
    if (!v || typeof v !== 'object') return fallback;
    return {
      period: v.period && v.period in REVIEW_PERIOD_LABELS ? v.period : 'week',
      off: Array.isArray(v.off) ? v.off.filter((x) => typeof x === 'string') : [],
      accounts: v.accounts && typeof v.accounts === 'object' ? v.accounts : {},
    };
  } catch {
    return fallback;
  }
}

function save(s: Stored) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* egal */
  }
}

export function ReviewDialog({
  open,
  onClose,
  onStart,
}: {
  open: boolean;
  onClose: () => void;
  onStart: (opts: { period: ReviewPeriod; sources?: string[]; sourceAccounts?: Record<string, string[]> }) => void;
}) {
  const { data: sources, isLoading } = useQuery({
    queryKey: ['ai', 'review-sources'],
    queryFn: () => api<AiReviewSourceInfo[]>('/ai/review-sources'),
    staleTime: 60_000,
    enabled: open,
  });
  const [state, setState] = useState<Stored>(load);
  useEffect(() => {
    if (open) setState(load());
  }, [open]);

  const list = sources ?? [];
  const isOn = (id: string) => !state.off.includes(id);
  /** Gewählte Konten einer Quelle (nur noch vorhandene); leer = alle */
  const chosenAccounts = (s: AiReviewSourceInfo) => (state.accounts[s.id] ?? []).filter((id) => s.accounts?.some((a) => a.id === id));
  const accountOn = (s: AiReviewSourceInfo, id: string) => {
    const chosen = chosenAccounts(s);
    return !chosen.length || chosen.includes(id);
  };

  const toggleSource = (id: string, on: boolean) => setState((st) => ({ ...st, off: on ? st.off.filter((x) => x !== id) : [...st.off, id] }));
  const toggleAccount = (s: AiReviewSourceInfo, id: string, on: boolean) => {
    const all = (s.accounts ?? []).map((a) => a.id);
    const base = chosenAccounts(s).length ? chosenAccounts(s) : all;
    const next = on ? [...new Set([...base, id])] : base.filter((x) => x !== id);
    setState((st) => {
      const accounts = { ...st.accounts };
      if (next.length === all.length) delete accounts[s.id];
      else accounts[s.id] = next;
      // Kein Konto mehr gewählt → Quelle abwählen (und Kontoauswahl zurücksetzen)
      if (!next.length) {
        delete accounts[s.id];
        return { ...st, accounts, off: [...st.off, s.id] };
      }
      return { ...st, accounts };
    });
  };

  const active = list.filter((s) => isOn(s.id));

  const start = () => {
    save(state);
    const sourceAccounts: Record<string, string[]> = {};
    for (const s of active) {
      const chosen = chosenAccounts(s);
      if (chosen.length && chosen.length < (s.accounts?.length ?? 0)) sourceAccounts[s.id] = chosen;
    }
    onStart({
      period: state.period,
      // Alle Quellen gewählt → keine Einschränkung schicken (so kommen neue Quellen automatisch dazu)
      ...(active.length < list.length ? { sources: active.map((s) => s.id) } : {}),
      ...(Object.keys(sourceAccounts).length ? { sourceAccounts } : {}),
    });
    onClose();
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Wochenrückblick"
      description="Die KI fasst den Zeitraum aus den gewählten Quellen zusammen."
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button variant="primary" disabled={isLoading || !active.length} onClick={start}>
            Rückblick erstellen
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <Field label="Zeitraum">
          <Select value={state.period} onChange={(e) => setState((st) => ({ ...st, period: e.target.value as ReviewPeriod }))}>
            {(Object.keys(REVIEW_PERIOD_LABELS) as ReviewPeriod[]).map((p) => (
              <option key={p} value={p}>
                {REVIEW_PERIOD_LABELS[p]}
              </option>
            ))}
          </Select>
        </Field>
        <div>
          <div className="mb-2 text-sm font-medium">Quellen</div>
          {isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted">
              <Spinner className="h-4 w-4" /> Quellen werden geladen …
            </div>
          ) : !list.length ? (
            <p className="text-sm text-muted">Keine Quellen verfügbar – richte zuerst ein Mail-, Kalender- oder Aufgabenkonto ein.</p>
          ) : (
            <div className="space-y-2.5">
              {list.map((s) => (
                <div key={s.id}>
                  <Checkbox
                    checked={isOn(s.id)}
                    onChange={(v) => toggleSource(s.id, v)}
                    label={
                      <span className="inline-flex items-center gap-1.5">
                        <SourceIcon icon={s.icon} className="h-4 w-4 text-muted" />
                        {s.name}
                      </span>
                    }
                  />
                  {isOn(s.id) && (s.accounts?.length ?? 0) > 1 && (
                    <div className="ml-7 mt-1.5 space-y-1.5 border-l border-border pl-3">
                      {s.accounts!.map((a) => (
                        <div key={a.id}>
                          <Checkbox
                            checked={accountOn(s, a.id)}
                            onChange={(v) => toggleAccount(s, a.id, v)}
                            className="min-w-0"
                            label={
                              <span className="min-w-0 truncate">
                                {a.name}
                                {a.email && a.email !== a.name && <span className="text-muted"> · {a.email}</span>}
                              </span>
                            }
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
