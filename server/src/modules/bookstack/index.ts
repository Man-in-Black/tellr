/**
 * BookStack-Integration (https://www.bookstackapp.com):
 *  - Wiki durchsuchen, Bücher/Kapitel/Seiten durchblättern und Seiten lesen
 *  - Seitenlinks im Editor einfügen
 *  - Wissensquelle für den KI-Chat („Wiki durchsuchen“)
 *
 * Die Administration legt Instanzen an und weist sie Benutzern bzw. Gruppen zu; jeder Benutzer hinterlegt je
 * Instanz seinen persönlichen API-Token (ID + Secret), damit die Berechtigungen aus BookStack gelten
 * (core/service-instances.ts). Routen nehmen die Instanz als ?instance=…, ohne Angabe gilt die erste eingerichtete;
 * die KI-Wissensquelle durchsucht alle. BOOKSTACK_URL wird nur bei der Übernahme des Bestands als „Standard“ angelegt.
 */
import { z } from 'zod';
import type {
  BookStackBook,
  BookStackBookContents,
  BookStackItem,
  BookStackItemType,
  BookStackPage,
  BookStackPageRef,
  BookStackSearchResult,
} from '@tellr/shared';
import { audit } from '../../core/audit.js';
import { AppError, BadRequestError } from '../../core/errors.js';
import type { KnowledgeHit } from '../../core/hooks.js';
import { defineModule } from '../../core/module.js';
import { parse } from '../../routes/util.js';
import type { BookStackClient } from './client.js';
import { bookstack, migrations } from './store.js';

type IdParams = { Params: { id: string } };

/* ───────────────────────────── Rohdaten der API ───────────────────────────── */

interface RawTag {
  name: string;
  value?: string | null;
}

interface RawSearchItem {
  id: number;
  name: string;
  type: BookStackItemType;
  url: string;
  book_id?: number | null;
  chapter_id?: number | null;
  updated_at?: string | null;
  preview_html?: { name?: string; content?: string } | null;
  tags?: RawTag[];
  book?: { id: number; name: string } | null;
}

interface RawBook {
  id: number;
  name: string;
  slug: string;
  description?: string | null;
  updated_at?: string | null;
}

interface RawChapter {
  id: number;
  book_id: number;
  name: string;
  slug: string;
  priority?: number;
  book_slug?: string;
}

interface RawPageListItem {
  id: number;
  book_id: number;
  chapter_id: number | null;
  name: string;
  slug: string;
  priority?: number;
  draft?: boolean;
  updated_at?: string | null;
  book_slug?: string;
}

interface RawPage extends RawPageListItem {
  html?: string | null;
  tags?: RawTag[];
  updated_by?: { name?: string } | number | null;
}

const decodeEntities = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');

const plain = (html: string | null | undefined) => (html ? decodeEntities(html.replace(/<[^<>]*>/g, '')).replace(/\s+/g, ' ').trim() || null : null);

const mapTags = (t: RawTag[] | undefined) => (t ?? []).map((x) => ({ name: x.name, value: x.value ?? '' }));

const byPriority = <T extends { priority?: number; name: string }>(a: T, b: T) => (a.priority ?? 0) - (b.priority ?? 0) || a.name.localeCompare(b.name, 'de');

/** Dauerhafte Adresse einer Seite (BookStack leitet /link/{id} auf die aktuelle Adresse um) */
const pageUrl = (base: string, p: { id: number; slug?: string; book_slug?: string }) =>
  p.book_slug && p.slug ? `${base}/books/${encodeURIComponent(p.book_slug)}/page/${encodeURIComponent(p.slug)}` : `${base}/link/${p.id}`;

const bookUrl = (base: string, b: { slug: string }) => `${base}/books/${encodeURIComponent(b.slug)}`;

function mapSearchItem(r: RawSearchItem): BookStackItem {
  return {
    id: r.id,
    type: r.type,
    name: r.name,
    url: r.url,
    snippet: plain(r.preview_html?.content),
    bookId: r.book_id ?? r.book?.id ?? null,
    bookName: r.book?.name ?? null,
    chapterId: r.chapter_id ?? null,
    tags: mapTags(r.tags),
    updatedAt: r.updated_at ?? null,
  };
}

function mapBook(base: string, b: RawBook): BookStackBook {
  return { id: b.id, name: b.name, slug: b.slug, description: b.description?.trim() || null, url: bookUrl(base, b), updatedAt: b.updated_at ?? null };
}

const mapPageRef = (base: string, p: RawPageListItem): BookStackPageRef => ({
  id: p.id,
  name: p.name,
  url: pageUrl(base, p),
  draft: p.draft || undefined,
  updatedAt: p.updated_at ?? null,
});

const numericId = (v: string) => {
  if (!/^\d{1,12}$/.test(v)) throw new BadRequestError('Ungültige ID');
  return Number(v);
};

const searchSchema = z.object({
  q: z.string().max(500).optional(),
  type: z.enum(['page', 'chapter', 'book', 'bookshelf']).optional(),
  page: z.coerce.number().int().min(1).max(500).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/** Suchbegriff um Filter ergänzen; geschweifte Klammern im Freitext entfernen (sonst eigene Filter) */
function searchQuery(q: string, type?: BookStackItemType) {
  const text = q.replace(/[{}]/g, ' ').trim();
  return [text, type ? `{type:${type}}` : ''].filter(Boolean).join(' ');
}

/* ───────────────────────────── KI-Quelle ───────────────────────────── */

const KNOWLEDGE_FULLTEXT = 4;
const KNOWLEDGE_CHARS = 2_500;

/** Alle eingerichteten BookStack-Instanzen des Benutzers durchsuchen (mehrere: Treffer abwechselnd, Ort mit Instanz) */
async function knowledgeSearch(userId: string, query: string, limit: number): Promise<KnowledgeHit[]> {
  const list = bookstack.clients(userId);
  const multi = list.length > 1;
  const per = await Promise.allSettled(list.map(({ instance, client }) => searchInstance(client, query, limit, multi ? instance.name : null)));
  const ok = per.filter((r): r is PromiseFulfilledResult<KnowledgeHit[]> => r.status === 'fulfilled').map((r) => r.value);
  if (!ok.length && per.length) throw (per[0] as PromiseRejectedResult).reason;
  const out: KnowledgeHit[] = [];
  for (let i = 0; out.length < limit && ok.some((l) => l.length > i); i++) for (const l of ok) if (l[i] && out.length < limit) out.push(l[i]!);
  return out;
}

async function searchInstance(c: BookStackClient, query: string, limit: number, instanceName: string | null): Promise<KnowledgeHit[]> {
  const r = await c.json<{ data: RawSearchItem[] }>('search', { query: searchQuery(query, 'page'), count: limit, page: 1 });
  const items = r.data.filter((i) => i.type === 'page').slice(0, limit);
  const texts = await Promise.all(
    items.slice(0, KNOWLEDGE_FULLTEXT).map((i) =>
      c
        .text(`pages/${i.id}/export/plaintext`)
        .then((t) => t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim())
        .catch(() => null),
    ),
  );
  return items.map((i, idx) => {
    const full = texts[idx];
    const text = full ? (full.length > KNOWLEDGE_CHARS ? `${full.slice(0, KNOWLEDGE_CHARS)} …` : full) : (plain(i.preview_html?.content) ?? '');
    const location = [instanceName, i.book?.name].filter(Boolean).join(' · ') || undefined;
    return { title: i.name, url: i.url, location, text };
  });
}

export default defineModule({
  id: 'bookstack',
  name: 'BookStack',
  permissions: [{ kind: 'config', description: 'BookStack-Instanzen anlegen und Benutzern/Gruppen zuweisen, Modul ein-/ausschalten, Verbindung testen' }],
  description: 'Wiki durchsuchen, Seitenlinks einfügen und das Wiki im KI-Chat nutzen',
  migrations,
  configSections: bookstack.configSections,
  /** Feature-Flag nur, wenn der Admin die Anbindung aktiviert hat */
  get features() {
    try {
      return bookstack.enabled() ? ['bookstack'] : [];
    } catch {
      return [];
    }
  },

  /** Bestand einmalig in Instanzen übernehmen, Wiki als Wissensquelle des KI-Chats */
  init(ctx) {
    bookstack.migrateLegacy();
    ctx.hooks.knowledgeSources.push({
      id: 'bookstack',
      name: 'Wiki',
      icon: 'book-open',
      description: 'internes Wiki (BookStack): Dokumentation, Anleitungen, Prozesse, Kundeninfos',
      order: 10,
      available: (userId) => bookstack.ready(userId),
      search: (userId, query, opts) => knowledgeSearch(userId, query, opts.limit),
    });
  },

  routes(app, ctx) {
    // Instanzen (Administration), persönliche Zugangsdaten je Instanz, eigene Instanzen
    bookstack.routes(app);

    /* ═════════════════════════════ Lesen ═════════════════════════════ */

    app.get('/search', async (req): Promise<BookStackSearchResult> => {
      const q = parse(searchSchema, req.query);
      const text = q.q?.trim();
      if (!text) return { total: 0, page: q.page, pageSize: q.pageSize, results: [] };
      const r = await bookstack
        .client(req.user.id, bookstack.instanceParam(req))
        .json<{ data: RawSearchItem[]; total: number }>('search', { query: searchQuery(text, q.type), page: q.page, count: q.pageSize });
      return { total: r.total, page: q.page, pageSize: q.pageSize, results: r.data.map(mapSearchItem) };
    });

    app.get('/books', async (req): Promise<BookStackBook[]> => {
      const c = bookstack.client(req.user.id, bookstack.instanceParam(req));
      const books = await c.all<RawBook>('books', { sort: '+name' });
      return books.map((b) => mapBook(c.baseUrl, b)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    });

    app.get<IdParams>('/books/:id', async (req): Promise<BookStackBookContents> => {
      const id = numericId(req.params.id);
      const c = bookstack.client(req.user.id, bookstack.instanceParam(req));
      const [book, chapters, pages] = await Promise.all([
        c.json<RawBook>(`books/${id}`),
        c.all<RawChapter>('chapters', { 'filter[book_id]': id }),
        c.all<RawPageListItem>('pages', { 'filter[book_id]': id }),
      ]);
      // Die Listen enthalten book_slug nicht in jeder Version → aus dem Buch ergänzen
      const withSlug = (p: RawPageListItem) => ({ ...p, book_slug: p.book_slug ?? book.slug });
      const sortedPages = pages.filter((p) => !p.draft).sort(byPriority);
      const byChapter = new Map<number, RawPageListItem[]>();
      for (const p of sortedPages) {
        if (!p.chapter_id) continue;
        const list = byChapter.get(p.chapter_id);
        if (list) list.push(p);
        else byChapter.set(p.chapter_id, [p]);
      }
      const pagesOf = (chapterId: number) => {
        const list = byChapter.get(chapterId) ?? [];
        byChapter.delete(chapterId); // jede Seite nur einmal, auch bei doppelten Kapiteln in der Antwort
        return list;
      };
      return {
        book: mapBook(c.baseUrl, book),
        chapters: chapters.sort(byPriority).map((ch) => ({
          id: ch.id,
          name: ch.name,
          url: `${bookUrl(c.baseUrl, book)}/chapter/${encodeURIComponent(ch.slug)}`,
          pages: pagesOf(ch.id).map((p) => mapPageRef(c.baseUrl, withSlug(p))),
        })),
        pages: sortedPages.filter((p) => !p.chapter_id).map((p) => mapPageRef(c.baseUrl, withSlug(p))),
      };
    });

    app.get<IdParams>('/pages/:id', async (req): Promise<BookStackPage> => {
      const id = numericId(req.params.id);
      const c = bookstack.client(req.user.id, bookstack.instanceParam(req));
      const p = await c.json<RawPage>(`pages/${id}`);
      const [book, chapter] = await Promise.all([
        c.json<RawBook>(`books/${p.book_id}`).catch(() => null),
        p.chapter_id ? c.json<RawChapter>(`chapters/${p.chapter_id}`).catch(() => null) : null,
      ]);
      return {
        id: p.id,
        name: p.name,
        url: pageUrl(c.baseUrl, { ...p, book_slug: p.book_slug ?? book?.slug }),
        bookId: p.book_id,
        bookName: book?.name ?? null,
        chapterId: p.chapter_id ?? null,
        chapterName: chapter?.name ?? null,
        html: p.html ?? '',
        tags: mapTags(p.tags),
        updatedAt: p.updated_at ?? null,
        updatedBy: typeof p.updated_by === 'object' && p.updated_by ? (p.updated_by.name ?? null) : null,
      };
    });
  },
});
