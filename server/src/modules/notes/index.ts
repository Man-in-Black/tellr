/**
 * Notizen: formatierte Notizen direkt in der Tellr-Datenbank (Titel, HTML aus dem Editor,
 * Anheften, Farbe, Verweis auf die Ursprungs-Mail bzw. den Ursprungs-Chat). Volltextsuche über Titel und Klartext.
 *
 * Der Inhalt wird nur im TipTap-Editor dargestellt (festes Schema, keine Skripte/Handler) –
 * er wird deshalb hier nicht bereinigt, aber in der Größe begrenzt.
 *
 * Abschalten: TELLR_DISABLED_MODULES=notes
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { NOTE_COLORS, type Note, type NoteChatRef, type NoteColor, type NoteInput, type NoteSummary, type TaskMailRef } from '@tellr/shared';
import type { DB } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import type { TimelineQuery } from '../../core/hooks.js';
import { addressTerms, likeTerm as timelineLike } from '../../core/timeline.js';
import { replaceTags } from '../../core/text.js';
import { parse } from '../../routes/util.js';
import { notesKnowledgeSource } from './knowledge.js';

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
/** Höchstgröße des HTML-Inhalts (eingefügte Bilder liegen als data:-URL darin) */
const MAX_CONTENT = 8 * 1024 * 1024;
const MAX_NOTES = 5000;
/** Gesamtgröße aller Notizen eines Benutzers (sonst ließen sich 5000 × 8 MB in die Datenbank schreiben) */
const MAX_TOTAL_BYTES = 512 * 1024 * 1024;
const EXCERPT = 180;
/** Länge des gespeicherten Klartexts (nur für Suche und Vorschau) */
const MAX_TEXT = 200_000;

const migrations = [
  {
    id: 'notes-001',
    sql: `
      CREATE TABLE notes (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        content TEXT NOT NULL DEFAULT '',
        text TEXT NOT NULL DEFAULT '',
        pinned INTEGER NOT NULL DEFAULT 0,
        color TEXT,
        mail_ref_json TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        updated_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX notes_user ON notes(user_id, pinned, updated_at);
    `,
  },
  {
    id: 'notes-002-chat',
    sql: `ALTER TABLE notes ADD COLUMN chat_ref_json TEXT;`,
  },
];

interface NoteRow {
  id: string;
  title: string;
  content?: string;
  text: string;
  pinned: number;
  color: string | null;
  mail_ref_json: string | null;
  chat_ref_json: string | null;
  created_at: string;
  updated_at: string;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** Grober Klartext aus Editor-HTML – reicht für Suche und Vorschau */
export function htmlToText(html: string): string {
  let text = replaceTags(html, /<img\b[^>]*>/gi, ' ');
  text = replaceTags(text, /<(br|\/p|\/li|\/h[1-6]|\/blockquote|\/pre|\/tr|\/div)\b[^>]*>/gi, '\n');
  text = replaceTags(text, /<[^>]+>/g, '');
  return text
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_TEXT);
}

function parseRef<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

function toSummary(r: NoteRow): NoteSummary {
  const flat = r.text.replace(/\s+/g, ' ').trim();
  return {
    id: r.id,
    title: r.title,
    excerpt: flat.length > EXCERPT ? `${flat.slice(0, EXCERPT).trimEnd()} …` : flat,
    pinned: !!r.pinned,
    color: NOTE_COLORS.includes(r.color as NoteColor) ? (r.color as NoteColor) : null,
    mailRef: parseRef<TaskMailRef>(r.mail_ref_json),
    chatRef: parseRef<NoteChatRef>(r.chat_ref_json),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function toNote(r: NoteRow): Note {
  return { ...toSummary(r), content: r.content ?? '' };
}

/** LIKE-Muster mit maskierten Platzhaltern */
const likeTerm = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

class NotesStore {
  constructor(
    private db: DB,
    private userId: string,
  ) {}

  list(q?: string): NoteSummary[] {
    const terms = (q ?? '')
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 10);
    const where = terms.map(() => `AND (lower(title) LIKE ? ESCAPE '\\' OR lower(text) LIKE ? ESCAPE '\\')`).join(' ');
    const rows = this.db
      .prepare(
        `SELECT id, title, text, pinned, color, mail_ref_json, chat_ref_json, created_at, updated_at FROM notes
         WHERE user_id = ? ${where} ORDER BY pinned DESC, updated_at DESC LIMIT ${terms.length ? 200 : MAX_NOTES}`,
      )
      .all(this.userId, ...terms.flatMap((t) => [likeTerm(t), likeTerm(t)])) as NoteRow[];
    return rows.map(toSummary);
  }

  get(id: string): Note {
    const row = this.db.prepare('SELECT * FROM notes WHERE id = ? AND user_id = ?').get(id, this.userId) as NoteRow | undefined;
    if (!row) throw new NotFoundError('Notiz');
    return toNote(row);
  }

  /** Wirft, wenn der Inhalt (ohne die Notiz `exceptId`) zusammen mit `addBytes` das Budget überschreitet */
  private assertBudget(addBytes: number, exceptId?: string) {
    const used = (
      this.db
        .prepare('SELECT COALESCE(SUM(octet_length(content)), 0) AS n FROM notes WHERE user_id = ? AND id IS NOT ?')
        .get(this.userId, exceptId ?? null) as { n: number }
    ).n;
    if (used + addBytes > MAX_TOTAL_BYTES) {
      throw new AppError(413, 'notes_quota', `Speicher für Notizen erschöpft (höchstens ${MAX_TOTAL_BYTES / 1024 / 1024} MB) – bitte große Bilder entfernen`);
    }
  }

  create(input: NoteInput): Note {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM notes WHERE user_id = ?').get(this.userId) as { n: number }).n;
    if (count >= MAX_NOTES) throw new BadRequestError(`Höchstens ${MAX_NOTES} Notizen möglich`);
    this.assertBudget(Buffer.byteLength(input.content ?? ''));
    const id = randomUUID();
    const content = input.content ?? '';
    this.db
      .prepare('INSERT INTO notes (id, user_id, title, content, text, pinned, color, mail_ref_json, chat_ref_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(
        id,
        this.userId,
        (input.title ?? '').trim(),
        content,
        htmlToText(content),
        input.pinned ? 1 : 0,
        input.color ?? null,
        input.mailRef ? JSON.stringify(input.mailRef) : null,
        input.chatRef ? JSON.stringify(input.chatRef) : null,
      );
    return this.get(id);
  }

  update(id: string, input: NoteInput): Note {
    this.get(id);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      vals.push(v);
    };
    if (input.title !== undefined) set('title', input.title.trim());
    if (input.content !== undefined) {
      // Verkleinern geht immer (auch wer schon über dem Budget liegt, kann aufräumen)
      const newBytes = Buffer.byteLength(input.content);
      const oldBytes = (this.db.prepare('SELECT octet_length(content) AS n FROM notes WHERE id = ?').get(id) as { n: number | null }).n ?? 0;
      if (newBytes > oldBytes) this.assertBudget(newBytes, id);
      set('content', input.content);
      set('text', htmlToText(input.content));
    }
    if (input.pinned !== undefined) set('pinned', input.pinned ? 1 : 0);
    if (input.color !== undefined) set('color', input.color);
    if (input.mailRef !== undefined) set('mail_ref_json', input.mailRef ? JSON.stringify(input.mailRef) : null);
    if (input.chatRef !== undefined) set('chat_ref_json', input.chatRef ? JSON.stringify(input.chatRef) : null);
    if (sets.length) {
      // Anheften/Farbe ändern die Reihenfolge „zuletzt bearbeitet“ nicht
      if (input.title !== undefined || input.content !== undefined) sets.push(`updated_at = ${NOW}`);
      this.db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...vals, id, this.userId);
    }
    return this.get(id);
  }

  remove(id: string): void {
    this.get(id);
    this.db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(id, this.userId);
  }
}

/**
 * Notizen zu einer Person bzw. Firma (Kontakt-Zeitstrahl): Verweis auf eine Mail von/an die Adresse
 * bzw. Domain oder die Adresse im Text; bei Personen auch der volle Name im Titel.
 */
function notesFor(db: DB, userId: string, q: TimelineQuery): NoteSummary[] {
  const terms = addressTerms(q, 10).map((t) => (t.includes('@') ? t : `@${t}`));
  const conds: string[] = [];
  const args: string[] = [];
  for (const t of terms) {
    conds.push(`lower(mail_ref_json) LIKE ? ESCAPE '\\' OR lower(text) LIKE ? ESCAPE '\\'`);
    args.push(timelineLike(t), timelineLike(t));
  }
  const name = q.mode === 'person' ? (q.name ?? '').trim().toLowerCase() : '';
  if (name.length >= 5 && name.includes(' ')) {
    conds.push(`lower(title) LIKE ? ESCAPE '\\'`);
    args.push(timelineLike(name));
  }
  if (!conds.length) return [];
  const rows = db
    .prepare(
      `SELECT id, title, text, pinned, color, mail_ref_json, chat_ref_json, created_at, updated_at FROM notes
       WHERE user_id = ? AND (${conds.join(' OR ')}) ORDER BY updated_at DESC LIMIT ?`,
    )
    .all(userId, ...args, Math.min(q.limit, 200)) as NoteRow[];
  return rows.map(toSummary);
}

const mailRef = z
  .object({
    accountId: z.string().min(1).max(500),
    folderId: z.string().min(1).max(2000),
    messageId: z.string().min(1).max(2000),
    subject: z.string().max(1000).optional(),
    from: z.string().max(1000).optional(),
  })
  .nullable();

const chatRef = z
  .object({
    conversationId: z.string().min(1).max(2000),
    messageId: z.string().min(1).max(2000).optional(),
    seq: z.number().int().nonnegative().optional(),
    threadId: z.string().min(1).max(2000).optional(),
    title: z.string().max(500).optional(),
    from: z.string().max(500).optional(),
  })
  .nullable();

const noteInput = z.object({
  title: z.string().max(500).optional(),
  content: z.string().max(MAX_CONTENT, 'Notiz ist zu groß (Bilder verkleinern)').optional(),
  pinned: z.boolean().optional(),
  color: z.enum(NOTE_COLORS).nullable().optional(),
  mailRef: mailRef.optional(),
  chatRef: chatRef.optional(),
  /** Browser-Tab, der die Änderung auslöst – bekommt das Ereignis nicht als fremde Änderung */
  clientId: z.string().max(100).optional(),
});

/** Bodies mit eingebetteten Bildern sind größer als das Standard-Limit */
const BODY_LIMIT = MAX_CONTENT * 1.5 + 64 * 1024;

export default defineModule({
  id: 'notes',
  name: 'Notizen',
  description: 'Formatierte Notizen in Tellr, anheften, farbig markieren, durchsuchen; Notizen aus E-Mails und Chats',
  features: ['notes'],
  migrations,

  init(ctx) {
    ctx.hooks.timelineSources.push({
      id: 'notes',
      label: 'Notizen',
      type: 'note',
      async fetch(userId, q) {
        return notesFor(ctx.db, userId, q).map((n) => ({
          id: n.id,
          type: 'note' as const,
          at: n.createdAt,
          title: n.title || n.excerpt.slice(0, 80) || '(Ohne Titel)',
          subtitle: n.mailRef?.subject ? `zur E-Mail „${n.mailRef.subject}“` : n.chatRef?.title ? `aus dem Chat „${n.chatRef.title}“` : n.title ? n.excerpt.slice(0, 120) || null : null,
          link: `/notes?id=${encodeURIComponent(n.id)}`,
        }));
      },
    });
    // Notizen als Wissensquelle im KI-Chat
    ctx.hooks.knowledgeSources.push(notesKnowledgeSource(ctx.db));
  },

  routes(app, ctx) {
    const store = (userId: string) => new NotesStore(ctx.db, userId);
    const changed = (userId: string, id: string, clientId?: string, removed?: boolean) =>
      ctx.bus.publish(userId, { type: 'notes.changed', id, clientId, ...(removed ? { removed } : {}) });

    app.get<{ Querystring: { q?: string } }>('/', async (req) => store(req.user.id).list(typeof req.query.q === 'string' ? req.query.q.slice(0, 200) : undefined));

    app.get<{ Params: { id: string } }>('/:id', async (req) => store(req.user.id).get(req.params.id));

    app.post('/', { bodyLimit: BODY_LIMIT }, async (req) => {
      const { clientId, ...input } = parse(noteInput, req.body);
      const note = store(req.user.id).create(input);
      changed(req.user.id, note.id, clientId);
      return note;
    });

    app.patch<{ Params: { id: string } }>('/:id', { bodyLimit: BODY_LIMIT }, async (req) => {
      const { clientId, ...input } = parse(noteInput, req.body);
      const note = store(req.user.id).update(req.params.id, input);
      changed(req.user.id, note.id, clientId);
      return note;
    });

    app.delete<{ Params: { id: string }; Querystring: { clientId?: string } }>('/:id', async (req) => {
      store(req.user.id).remove(req.params.id);
      changed(req.user.id, req.params.id, typeof req.query.clientId === 'string' ? req.query.clientId.slice(0, 100) : undefined, true);
      return { ok: true };
    });
  },
});
