/**
 * Hintergrund für „Antwort vorschlagen“: frühere eigene Antworten auf ähnliche Mails (Gesendet-Ordner,
 * über den Suchindex bzw. die Suche des Anbieters) und Treffer aus Wissensquellen (Wiki, Notizen …).
 * Ergebnis ist ein begrenzter Textblock für den Prompt plus die Liste der verwendeten Quellen.
 */
import type { AiReplyContextRequest, AiReplyContextResult, AiUsedSource, MessageSummary } from '@tellr/shared';
import { clip, formatDay, messagePath, searchTerms, withTimeout } from '../../core/knowledge.js';
import type { AccountRecord, ModuleContext } from '../../core/module.js';
import { settleByAccount } from '../../routes/util.js';
import { chatComplete, type AiTarget } from './backends.js';
import { loadTexts, stripQuoted } from './chat.js';
import { parseJsonObject, pickSources, searchSources } from './knowledge.js';

/** Frühere Antworten im Prompt */
const PAST_REPLIES = 3;
const PAST_REPLY_CHARS = 1_400;
/** Wissenstreffer im Prompt */
const KNOWLEDGE_ITEMS = 5;
const KNOWLEDGE_CHARS = 1_200;
/** Obergrenze des gesamten Hintergrunds (passt zur Grenze von AiRequest.background) */
export const BACKGROUND_MAX = 12_000;
const LIVE_TIMEOUT = 8_000;

/** Betreff ohne „Re:“, „AW:“, „Fwd:“ … */
function baseSubject(subject: string): string {
  let s = subject.trim();
  for (let i = 0; i < 5; i++) {
    const next = s.replace(/^\s*(re|aw|wg|fw|fwd|antw|sv|vs)(\[\d+\])?\s*:\s*/i, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Suchbefehl-Wert mit Anführungszeichen, falls nötig */
const quoteValue = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, '')}"` : v);

/** Gesendete Mails an den Absender bzw. mit ähnlichem Betreff (Index + Live-Suche, ohne Fehler zu werfen) */
async function sentCandidates(ctx: ModuleContext, userId: string, from: string | undefined, subjectTerms: string[]): Promise<MessageSummary[]> {
  const accs = ctx.accounts.withCapability(userId, 'mail');
  const idx = ctx.hooks.searchIndex;
  const ready = idx ? await idx.readyAccounts(userId).catch(() => new Set<string>()) : new Set<string>();
  const indexedIds = accs.filter((a) => ready.has(a.id)).map((a) => a.id);
  const live = accs.filter((a) => !ready.has(a.id));
  const queries = [from ? `in:sent to:${quoteValue(from)}` : '', subjectTerms.length ? `in:sent ${subjectTerms.slice(0, 5).join(' ')}` : ''].filter(Boolean);

  const indexed =
    idx && indexedIds.length
      ? Promise.all(queries.map((q) => idx.search(userId, { q, accountIds: indexedIds, limit: 10, offset: 0 }).then((r) => r.items).catch(() => [] as MessageSummary[]))).then((l) => l.flat())
      : Promise.resolve([] as MessageSummary[]);

  // Ohne Index: Gesendet-Ordner beim Anbieter nach der Adresse durchsuchen
  const liveSearch =
    live.length && from
      ? withTimeout(
          settleByAccount(live, async (a) => {
            const m = ctx.accounts.providersFor(a as AccountRecord).mail!;
            const sent = await m.getSpecialFolderId('sent');
            if (!sent) return [] as MessageSummary[];
            const page = await m.listMessages({ folderId: sent, search: from, limit: 10 });
            return page.items.map((i) => ({ ...i, accountId: i.accountId || a.id, folderId: i.folderId || sent }));
          }).then((r) => r.results.flatMap((x) => x.value)),
          LIVE_TIMEOUT,
          [] as MessageSummary[],
        )
      : Promise.resolve([] as MessageSummary[]);

  const [a, b] = await Promise.all([indexed, liveSearch]);
  const seen = new Set<string>();
  return [...a, ...b].filter((m) => {
    const key = `${m.accountId}|${m.folderId}|${m.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Ähnlichkeit: gleicher Empfänger, gleiche Domain, gemeinsame Betreff-Stichwörter, etwas Aktualität */
function similarity(m: MessageSummary, from: string | undefined, subjectTerms: string[]): number {
  const addr = from?.toLowerCase();
  const domain = addr?.split('@')[1];
  const to = [...(m.to ?? []), ...(m.cc ?? [])].map((t) => t.address.toLowerCase());
  let score = 0;
  if (addr && to.includes(addr)) score += 4;
  else if (domain && to.some((t) => t.endsWith(`@${domain}`))) score += 1.5;
  const subj = (m.subject ?? '').toLocaleLowerCase('de');
  score += subjectTerms.filter((t) => subj.includes(t)).length * 1.2;
  const ageDays = (Date.now() - Date.parse(m.date)) / 86_400_000;
  if (Number.isFinite(ageDays)) score += Math.max(0, 1 - ageDays / 365);
  return score;
}

async function pastReplies(ctx: ModuleContext, userId: string, req: AiReplyContextRequest, allowed?: ReadonlySet<string>): Promise<{ text: string; sources: AiUsedSource[] }> {
  const subjectTerms = searchTerms(baseSubject(req.subject ?? ''));
  // Nur gesendete Mails aus Postfächern desselben KI-Servers
  const candidates = (await sentCandidates(ctx, userId, req.from, subjectTerms)).filter((m) => !allowed || allowed.has(m.accountId));
  const ranked = candidates
    .map((m) => ({ m, score: similarity(m, req.from, subjectTerms) }))
    // Nur wirklich ähnliche: gleicher Empfänger oder mindestens zwei gemeinsame Stichwörter
    .filter((x) => x.score >= 2.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, PAST_REPLIES)
    .map((x) => x.m);
  if (!ranked.length) return { text: '', sources: [] };
  const texts = await loadTexts(ctx, userId, ranked);
  const blocks: string[] = [];
  const sources: AiUsedSource[] = [];
  for (const m of ranked) {
    const full = texts.get(`${m.accountId}|${m.folderId}|${m.id}`);
    const body = full ? stripQuoted(full) : (m.preview ?? '');
    if (!body.trim()) continue;
    blocks.push(
      [`Gesendet am ${m.date.slice(0, 10)} an ${(m.to ?? []).map((t) => t.name || t.address).join(', ') || '?'}`, `Betreff: ${m.subject || '(ohne Betreff)'}`, clip(body, PAST_REPLY_CHARS)].join('\n'),
    );
    sources.push({ kind: 'reply', title: m.subject || '(ohne Betreff)', source: 'Gesendet', url: messagePath(m), ref: { accountId: m.accountId, folderId: m.folderId, id: m.id }, date: m.date, icon: 'send' });
  }
  return { text: blocks.join('\n\n---\n\n'), sources };
}

/** Stichwörter für die Wissenssuche aus der Mail – per Modell, sonst aus dem Betreff */
async function replySearchQuery(target: AiTarget, req: AiReplyContextRequest, names: string, signal: AbortSignal): Promise<string> {
  const fallback = searchTerms(baseSubject(req.subject ?? '')).slice(0, 4).join(' ');
  try {
    const raw = await chatComplete(
      target,
      [
        {
          role: 'system',
          content: [
            `Du formulierst eine Suchanfrage, um Hintergrundwissen für die Antwort auf eine E-Mail zu finden. Durchsucht werden: ${names}.`,
            'query: 1 bis 4 aussagekräftige Stichwörter (Fachbegriffe, Produkt-, Kunden- oder Projektnamen, Fehlermeldungen), keine Füllwörter, keine Personennamen der Anrede, keine ganzen Sätze.',
            'Antworte ausschließlich mit JSON: {"query": "…"}.',
          ].join('\n'),
        },
        { role: 'user', content: `E-Mail:\n"""\n${req.text.slice(0, 6000)}\n"""` },
      ],
      { task: 'reply-search', temperature: 0, signal, json: true },
    );
    const parsed = parseJsonObject(raw);
    const q = typeof parsed?.query === 'string' ? parsed.query.trim().slice(0, 200) : '';
    return q || fallback;
  } catch {
    return fallback;
  }
}

export async function buildReplyContext(
  ctx: ModuleContext,
  userId: string,
  req: AiReplyContextRequest,
  target: AiTarget,
  timeZone: string,
  signal: AbortSignal,
  allowed?: ReadonlySet<string>,
): Promise<AiReplyContextResult> {
  const sources = pickSources(ctx, userId, req.sources);
  const failed: string[] = [];

  const pastTask = req.pastReplies ? pastReplies(ctx, userId, req, allowed).catch(() => ({ text: '', sources: [] as AiUsedSource[] })) : Promise.resolve({ text: '', sources: [] as AiUsedSource[] });
  const knowledgeTask = (async () => {
    if (!sources.length) return { text: '', sources: [] as AiUsedSource[] };
    const query = await replySearchQuery(target, req, sources.map((s) => s.name).join(', '), signal);
    if (!query) return { text: '', sources: [] as AiUsedSource[] };
    // Kalender/Aufgaben: die nächsten Wochen (z. B. für Terminvorschläge)
    const found = await searchSources(userId, sources, { query }, timeZone, signal, allowed);
    failed.push(...found.failed);
    const hits = found.hits.slice(0, KNOWLEDGE_ITEMS);
    const internal = new Set(sources.filter((s) => s.internal).map((s) => s.id));
    return {
      text: hits
        .map((h) => [internal.has(h.sourceId) ? `${h.source} (INTERN – nur sinngemäß und nur soweit nötig, nie wörtlich): ${h.title}` : `${h.source}: ${h.title}`, h.date ? `Datum: ${formatDay(h.date, timeZone)}` : '', h.location ? `Angaben: ${h.location}` : '', clip(h.text, KNOWLEDGE_CHARS)].filter(Boolean).join('\n'))
        .join('\n\n---\n\n'),
      sources: hits.map((h): AiUsedSource => ({ kind: 'knowledge', title: h.title.slice(0, 500), source: h.source, url: h.url, date: h.date, icon: h.icon })),
    };
  })();

  const [past, knowledge] = await Promise.all([pastTask, knowledgeTask]);
  const parts: string[] = [];
  if (past.text) parts.push(`Frühere eigene Antworten auf ähnliche Mails:\n"""\n${past.text}\n"""`);
  if (knowledge.text) parts.push(`Hintergrundwissen aus den Quellen des Benutzers:\n"""\n${knowledge.text}\n"""`);
  let background = parts.join('\n\n');
  if (background.length > BACKGROUND_MAX) background = `${background.slice(0, BACKGROUND_MAX - 4)}\n"""`;
  return { background, sources: [...past.sources, ...knowledge.sources], ...(failed.length ? { failed } : {}) };
}
