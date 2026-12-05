/**
 * Tellr-eigene Aufgaben: Aufgabenlisten direkt in der Tellr-Datenbank, unabhängig von
 * Microsoft To Do / Google Tasks. Erscheinen auf der Aufgabenseite als Quelle „Tellr“
 * (Pseudo-Konto-ID `tellr`) und merken sich auf Wunsch die Ursprungs-Mail.
 *
 * Abschalten: TELLR_DISABLED_MODULES=localtasks
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Task, TaskChatRef, TaskInput, TaskList, TaskMailRef, TaskStage } from '@tellr/shared';
import type { DB } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';
import { defineModule } from '../../core/module.js';
import type { TasksProvider } from '../../core/providers.js';
import type { TimelineQuery } from '../../core/hooks.js';
import { addressTerms, likeTerm } from '../../core/timeline.js';
import { parse } from '../../routes/util.js';

/** Pseudo-Konto-ID der Quelle (echte Konto-IDs sind UUIDs) */
export const LOCAL_TASKS_SOURCE_ID = 'tellr';
const DEFAULT_LIST_NAME = 'Aufgaben';
const MAX_LISTS = 100;
/** Aufgaben je Benutzer (Datenbank nicht beliebig füllbar) */
const MAX_TASKS = 20_000;
/** Notizen aller Aufgaben zusammen */
const MAX_NOTES_BYTES = 100 * 1024 * 1024;

const NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

const migrations = [
  {
    id: 'localtasks-001',
    sql: `
      CREATE TABLE local_task_lists (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        color TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX local_task_lists_user ON local_task_lists(user_id, sort);

      CREATE TABLE local_tasks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        list_id TEXT NOT NULL REFERENCES local_task_lists(id) ON DELETE CASCADE,
        title TEXT NOT NULL DEFAULT '',
        notes TEXT,
        due TEXT,
        completed INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT,
        importance TEXT NOT NULL DEFAULT 'normal',
        mail_ref_json TEXT,
        created_at TEXT NOT NULL DEFAULT (${NOW}),
        updated_at TEXT NOT NULL DEFAULT (${NOW})
      );
      CREATE INDEX local_tasks_list ON local_tasks(user_id, list_id, completed);
    `,
  },
  {
    // Aufgaben aus dem Chat (Rückruf, Antworten …) merken sich Unterhaltung und Nachricht
    id: 'localtasks-002-chat-ref',
    sql: `ALTER TABLE local_tasks ADD COLUMN chat_ref_json TEXT;`,
  },
  {
    // Eigene Listen „Chat“ bzw. „E-Mail“ für Aufgaben aus Chat und Mails (kind = 'chat' | 'mail', Name frei änderbar)
    id: 'localtasks-003-list-kind',
    sql: `ALTER TABLE local_task_lists ADD COLUMN kind TEXT;`,
  },
  {
    // Board-Ansicht: Spalte (open | doing | done) und Reihenfolge innerhalb der Spalte
    id: 'localtasks-004-stage',
    sql: `
      ALTER TABLE local_tasks ADD COLUMN stage TEXT;
      ALTER TABLE local_tasks ADD COLUMN sort REAL;
    `,
  },
];

/** Eigene Listen für verknüpfte Aufgaben: Art → Name beim Anlegen und Spalte des Verweises */
const SPECIAL_LISTS = {
  chat: { name: 'Chat', refColumn: 'chat_ref_json' },
  mail: { name: 'E-Mail', refColumn: 'mail_ref_json' },
} as const;
type SpecialKind = keyof typeof SPECIAL_LISTS;
const specialKind = z.enum(['chat', 'mail']);

interface ListRow {
  id: string;
  name: string;
  color: string | null;
  is_default: number;
}

interface TaskRow {
  id: string;
  list_id: string;
  title: string;
  notes: string | null;
  due: string | null;
  completed: number;
  completed_at: string | null;
  importance: string;
  mail_ref_json: string | null;
  chat_ref_json: string | null;
  stage: string | null;
  sort: number | null;
  created_at: string;
  updated_at: string;
}

function toList(r: ListRow): TaskList {
  return { id: r.id, accountId: LOCAL_TASKS_SOURCE_ID, name: r.name, color: r.color ?? undefined, isDefault: !!r.is_default };
}

function parseJson<T>(json: string | null): T | null {
  if (!json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** Spalte passend zu „erledigt“: erledigt = done, sonst gespeicherte Spalte (done zählt dann als offen) */
function stageOf(completed: boolean, stage: string | null | undefined): TaskStage {
  if (completed) return 'done';
  return stage === 'doing' ? 'doing' : 'open';
}

function toTask(r: TaskRow): Task {
  const mailRef = parseJson<TaskMailRef>(r.mail_ref_json);
  const chatRef = parseJson<TaskChatRef>(r.chat_ref_json);
  return {
    id: r.id,
    accountId: LOCAL_TASKS_SOURCE_ID,
    listId: r.list_id,
    title: r.title,
    notes: r.notes ?? undefined,
    due: r.due,
    completed: !!r.completed,
    completedAt: r.completed_at,
    importance: (r.importance as Task['importance']) ?? 'normal',
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    mailRef,
    chatRef,
    stage: stageOf(!!r.completed, r.stage),
    sort: r.sort,
  };
}

/**
 * Aufgaben zu einer Person bzw. Firma (Kontakt-Zeitstrahl): Ursprungs-Mail von/an die Adresse bzw. Domain
 * oder die Adresse in den Notizen; bei Personen auch der volle Name im Titel (z. B. „Rückruf: Max Muster“).
 */
function tasksFor(db: DB, userId: string, q: TimelineQuery): TaskRow[] {
  const terms = addressTerms(q, 10).map((t) => (t.includes('@') ? t : `@${t}`));
  const conds: string[] = [];
  const args: string[] = [];
  for (const t of terms) {
    conds.push(`lower(mail_ref_json) LIKE ? ESCAPE '\\' OR lower(notes) LIKE ? ESCAPE '\\'`);
    args.push(likeTerm(t), likeTerm(t));
  }
  const name = q.mode === 'person' ? (q.name ?? '').trim().toLowerCase() : '';
  if (name.length >= 5 && name.includes(' ')) {
    conds.push(`lower(title) LIKE ? ESCAPE '\\'`);
    args.push(likeTerm(name));
  }
  if (!conds.length) return [];
  return db
    .prepare(`SELECT * FROM local_tasks WHERE user_id = ? AND (${conds.join(' OR ')}) ORDER BY completed, created_at DESC LIMIT ?`)
    .all(userId, ...args, Math.min(q.limit, 200)) as TaskRow[];
}

/** Datenzugriff für einen Benutzer */
class LocalTasks implements TasksProvider {
  constructor(
    private db: DB,
    private userId: string,
  ) {}

  private lists(): ListRow[] {
    return this.db
      .prepare('SELECT id, name, color, is_default FROM local_task_lists WHERE user_id = ? ORDER BY is_default DESC, sort, created_at')
      .all(this.userId) as ListRow[];
  }

  /** Jeder Benutzer hat mindestens eine Liste */
  private ensureDefault(): ListRow[] {
    const rows = this.lists();
    if (rows.length) {
      if (!rows.some((r) => r.is_default)) {
        this.db.prepare('UPDATE local_task_lists SET is_default = 1 WHERE id = ?').run(rows[0]!.id);
        rows[0]!.is_default = 1;
      }
      return rows;
    }
    const id = randomUUID();
    this.db.prepare('INSERT INTO local_task_lists (id, user_id, name, is_default) VALUES (?, ?, ?, 1)').run(id, this.userId, DEFAULT_LIST_NAME);
    return this.lists();
  }

  private requireList(listId: string): ListRow {
    const row = this.db
      .prepare('SELECT id, name, color, is_default FROM local_task_lists WHERE id = ? AND user_id = ?')
      .get(listId, this.userId) as ListRow | undefined;
    if (!row) throw new NotFoundError('Aufgabenliste');
    return row;
  }

  private getTask(listId: string, taskId: string): TaskRow {
    const row = this.db.prepare('SELECT * FROM local_tasks WHERE id = ? AND list_id = ? AND user_id = ?').get(taskId, listId, this.userId) as
      | TaskRow
      | undefined;
    if (!row) throw new NotFoundError('Aufgabe');
    return row;
  }

  async listTaskLists(): Promise<TaskList[]> {
    return this.ensureDefault().map(toList);
  }

  async listTasks(listId: string, opts: { showCompleted?: boolean }): Promise<Task[]> {
    this.requireList(listId);
    const rows = this.db
      .prepare(`SELECT * FROM local_tasks WHERE user_id = ? AND list_id = ? ${opts.showCompleted ? '' : 'AND completed = 0'} ORDER BY created_at`)
      .all(this.userId, listId) as TaskRow[];
    return rows.map(toTask);
  }

  /** Liste für Aufgaben aus Chat bzw. Mails – wird beim ersten Gebrauch angelegt (auch nach dem Löschen wieder) */
  specialList(kind: SpecialKind): TaskList {
    this.ensureDefault();
    const row = this.db.prepare('SELECT id FROM local_task_lists WHERE user_id = ? AND kind = ? ORDER BY created_at LIMIT 1').get(this.userId, kind) as
      | { id: string }
      | undefined;
    if (row) return toList(this.requireList(row.id));
    const list = this.createList(SPECIAL_LISTS[kind].name);
    this.db.prepare('UPDATE local_task_lists SET kind = ? WHERE id = ? AND user_id = ?').run(kind, list.id, this.userId);
    return list;
  }

  /** Offene Aufgaben, die an einer Chat-Nachricht bzw. Mail hängen (Anzeige dort) */
  linkedTasks(kind: SpecialKind): Task[] {
    const col = SPECIAL_LISTS[kind].refColumn;
    const rows = this.db
      .prepare(`SELECT * FROM local_tasks WHERE user_id = ? AND completed = 0 AND ${col} IS NOT NULL ORDER BY COALESCE(due, '9999'), created_at`)
      .all(this.userId) as TaskRow[];
    return rows.map(toTask).filter((t) => (kind === 'chat' ? !!t.chatRef?.conversationId : !!t.mailRef?.messageId));
  }

  async createTask(listId: string, input: TaskInput): Promise<Task> {
    this.requireList(listId);
    const { n: count, bytes } = this.db
      .prepare('SELECT COUNT(*) AS n, COALESCE(SUM(octet_length(notes)), 0) AS bytes FROM local_tasks WHERE user_id = ?')
      .get(this.userId) as { n: number; bytes: number };
    if (count >= MAX_TASKS) throw new BadRequestError(`Höchstens ${MAX_TASKS} Aufgaben möglich – bitte erledigte löschen`);
    if (bytes + Buffer.byteLength(input.notes ?? '') > MAX_NOTES_BYTES) {
      throw new AppError(413, 'tasks_quota', 'Speicher für Aufgabennotizen erschöpft – bitte alte Aufgaben löschen');
    }
    const id = randomUUID();
    const completed = input.stage ? input.stage === 'done' : !!input.completed;
    this.db
      .prepare(
        `INSERT INTO local_tasks (id, user_id, list_id, title, notes, due, completed, completed_at, importance, mail_ref_json, chat_ref_json, stage, sort)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        this.userId,
        listId,
        (input.title ?? '').trim(),
        input.notes || null,
        input.due ?? null,
        completed ? 1 : 0,
        completed ? new Date().toISOString() : null,
        input.importance ?? 'normal',
        input.mailRef ? JSON.stringify(input.mailRef) : null,
        input.chatRef ? JSON.stringify(input.chatRef) : null,
        stageOf(completed, input.stage),
        input.sort ?? null,
      );
    return toTask(this.getTask(listId, id));
  }

  async updateTask(listId: string, taskId: string, input: TaskInput): Promise<Task> {
    const cur = this.getTask(listId, taskId);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const set = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      vals.push(v);
    };
    if (input.title !== undefined) set('title', input.title.trim());
    if (input.notes !== undefined) {
      const grow = Buffer.byteLength(input.notes ?? '') - Buffer.byteLength(cur.notes ?? '');
      if (grow > 0) {
        const { bytes } = this.db.prepare('SELECT COALESCE(SUM(octet_length(notes)), 0) AS bytes FROM local_tasks WHERE user_id = ?').get(this.userId) as { bytes: number };
        if (bytes + grow > MAX_NOTES_BYTES) throw new AppError(413, 'tasks_quota', 'Speicher für Aufgabennotizen erschöpft – bitte alte Aufgaben löschen');
      }
      set('notes', input.notes || null);
    }
    if (input.due !== undefined) set('due', input.due);
    if (input.importance !== undefined) set('importance', input.importance);
    if (input.mailRef !== undefined) set('mail_ref_json', input.mailRef ? JSON.stringify(input.mailRef) : null);
    if (input.chatRef !== undefined) set('chat_ref_json', input.chatRef ? JSON.stringify(input.chatRef) : null);
    // Spalte und „erledigt“ gehören zusammen: done ⇔ erledigt; Haken weg → zurück nach „Offen“
    const completed = input.stage !== undefined ? input.stage === 'done' : input.completed;
    if (completed !== undefined && completed !== !!cur.completed) {
      set('completed', completed ? 1 : 0);
      set('completed_at', completed ? new Date().toISOString() : null);
    }
    if (input.stage !== undefined) set('stage', input.stage);
    else if (completed !== undefined && completed !== !!cur.completed) set('stage', completed ? 'done' : 'open');
    if (input.sort !== undefined) set('sort', input.sort);
    if (sets.length) {
      sets.push(`updated_at = ${NOW}`);
      this.db.prepare(`UPDATE local_tasks SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...vals, taskId, this.userId);
    }
    return toTask(this.getTask(listId, taskId));
  }

  async deleteTask(listId: string, taskId: string): Promise<void> {
    this.getTask(listId, taskId);
    this.db.prepare('DELETE FROM local_tasks WHERE id = ? AND user_id = ?').run(taskId, this.userId);
  }

  /* ───────────── Listen verwalten ───────────── */

  createList(name: string): TaskList {
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM local_task_lists WHERE user_id = ?').get(this.userId) as { n: number }).n;
    if (count >= MAX_LISTS) throw new BadRequestError(`Höchstens ${MAX_LISTS} Listen möglich`);
    const id = randomUUID();
    this.db.prepare('INSERT INTO local_task_lists (id, user_id, name, sort, is_default) VALUES (?, ?, ?, ?, ?)').run(id, this.userId, name, count, count ? 0 : 1);
    return toList(this.requireList(id));
  }

  renameList(listId: string, name: string): TaskList {
    this.requireList(listId);
    this.db.prepare('UPDATE local_task_lists SET name = ? WHERE id = ? AND user_id = ?').run(name, listId, this.userId);
    return toList(this.requireList(listId));
  }

  /** Löscht die Liste samt Aufgaben; war es die Standardliste, wird die nächste Standard */
  deleteList(listId: string): void {
    this.requireList(listId);
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM local_tasks WHERE list_id = ? AND user_id = ?').run(listId, this.userId);
      this.db.prepare('DELETE FROM local_task_lists WHERE id = ? AND user_id = ?').run(listId, this.userId);
    })();
    this.ensureDefault();
  }
}

const listName = z.object({ name: z.string().trim().min(1, 'Name fehlt').max(200) });

export default defineModule({
  id: 'localtasks',
  name: 'Tellr-Aufgaben',
  description: 'Eigene Aufgabenlisten in Tellr, auch ohne Microsoft To Do oder Google Tasks; Aufgaben aus E-Mails',
  features: ['localTasks'],
  migrations,

  routes(app, ctx) {
    const store = (userId: string) => new LocalTasks(ctx.db, userId);

    /** Offene Aufgaben aus Chat bzw. Mails (Rückruf, Antworten …) für die Anzeige dort */
    app.get<{ Querystring: { kind?: string } }>('/linked-tasks', async (req) => store(req.user.id).linkedTasks(parse(specialKind, req.query.kind)));
    /** Eigene Liste „Chat“ bzw. „E-Mail“ (wird bei Bedarf angelegt) */
    app.post<{ Params: { kind: string } }>('/special-lists/:kind', async (req) => store(req.user.id).specialList(parse(specialKind, req.params.kind)));
    // Bis 1.5.6 vom Chat benutzt
    app.get('/chat-tasks', async (req) => store(req.user.id).linkedTasks('chat'));
    app.post('/chat-list', async (req) => store(req.user.id).specialList('chat'));

    app.post('/lists', async (req) => store(req.user.id).createList(parse(listName, req.body).name));

    app.patch<{ Params: { id: string } }>('/lists/:id', async (req) => store(req.user.id).renameList(req.params.id, parse(listName, req.body).name));

    app.delete<{ Params: { id: string } }>('/lists/:id', async (req) => {
      store(req.user.id).deleteList(req.params.id);
      return { ok: true };
    });
  },

  init(ctx) {
    ctx.hooks.taskSources.push({
      id: LOCAL_TASKS_SOURCE_ID,
      name: 'Tellr',
      manageable: true,
      available: () => true,
      provider: (userId) => new LocalTasks(ctx.db, userId),
    });
    // Kontakt-Zeitstrahl: Tellr-Aufgaben mit Mail-Verweis bzw. Adresse
    ctx.hooks.timelineSources.push({
      id: 'localtasks',
      label: 'Aufgaben',
      type: 'task',
      async fetch(userId, q) {
        return tasksFor(ctx.db, userId, q).map((r) => {
          const t = toTask(r);
          const due = t.due ? `fällig ${t.due.slice(8, 10)}.${t.due.slice(5, 7)}.${t.due.slice(0, 4)}` : null;
          return {
            id: t.id,
            type: 'task' as const,
            at: t.createdAt ?? r.created_at,
            title: t.title || '(Ohne Titel)',
            subtitle: [t.completed ? 'erledigt' : 'offen', due, t.mailRef?.subject ? `E-Mail „${t.mailRef.subject}“` : null].filter(Boolean).join(' · '),
            open: !t.completed,
            badge: t.importance === 'high' ? 'wichtig' : null,
            link: `/tasks?${new URLSearchParams({ acc: LOCAL_TASKS_SOURCE_ID, list: t.listId, task: t.id }).toString()}`,
          };
        });
      },
    });
  },
});
