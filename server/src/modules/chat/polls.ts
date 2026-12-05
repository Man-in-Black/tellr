/**
 * Umfragen und Terminabstimmungen im Tellr-Chat. Eine Umfrage hängt an einer gewöhnlichen
 * Textnachricht (Text = Frage, für Vorschau, Suche und Benachrichtigungen); Optionen und
 * Stimmen liegen in eigenen Tabellen. Abstimmen dürfen nur Mitglieder der Unterhaltung –
 * die Prüfung übernimmt der Aufrufer (chatStore).
 */
import type { ChatPoll, ChatPollInput } from '@tellr/shared';
import { CHAT_POLL_MAX_OPTIONS, CHAT_POLL_MIN_OPTIONS, pollClosed } from '@tellr/shared';
import { uuid } from '../../core/crypto.js';
import { getDb } from '../../core/db.js';
import { AppError, BadRequestError, NotFoundError } from '../../core/errors.js';

const ISO_NOW = `strftime('%Y-%m-%dT%H:%M:%fZ','now')`;

export const pollMigrations = [
  {
    id: 'chat-006-polls',
    sql: `
      CREATE TABLE chat_polls (
        message_id TEXT PRIMARY KEY REFERENCES chat_messages(id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES chat_conversations(id) ON DELETE CASCADE,
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        kind TEXT NOT NULL DEFAULT 'poll',
        question TEXT NOT NULL,
        multiple INTEGER NOT NULL DEFAULT 0,
        anonymous INTEGER NOT NULL DEFAULT 0,
        duration_min INTEGER,
        ends_at TEXT,
        closed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW})
      );
      CREATE INDEX chat_polls_conv ON chat_polls(conversation_id);
      CREATE TABLE chat_poll_options (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES chat_polls(message_id) ON DELETE CASCADE,
        position INTEGER NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        start TEXT
      );
      CREATE INDEX chat_poll_options_poll ON chat_poll_options(message_id, position);
      CREATE TABLE chat_poll_votes (
        message_id TEXT NOT NULL REFERENCES chat_polls(message_id) ON DELETE CASCADE,
        option_id TEXT NOT NULL REFERENCES chat_poll_options(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL DEFAULT (${ISO_NOW}),
        PRIMARY KEY (message_id, option_id, user_id)
      );
      CREATE INDEX chat_poll_votes_user ON chat_poll_votes(user_id, message_id);
    `,
  },
];

interface PollRow {
  message_id: string;
  conversation_id: string;
  created_by: string | null;
  kind: 'poll' | 'schedule';
  question: string;
  multiple: number;
  anonymous: number;
  duration_min: number | null;
  ends_at: string | null;
  closed_at: string | null;
}

const db = () => getDb();
const placeholders = (n: number) => Array.from({ length: n }, () => '?').join(',');

export const MAX_QUESTION = 300;
export const MAX_OPTION_LABEL = 200;

/** Eingaben prüfen und vereinheitlichen (wirft 400) */
export function normalizePollInput(input: ChatPollInput): { question: string; options: { label: string; start: string | null }[]; endsAt: string | null; durationMin: number | null } {
  const question = input.question.replace(/\s+/g, ' ').trim();
  if (!question) throw new BadRequestError('Bitte eine Frage angeben');
  if (question.length > MAX_QUESTION) throw new BadRequestError(`Frage zu lang (max. ${MAX_QUESTION} Zeichen)`);
  let options: { label: string; start: string | null }[];
  let durationMin: number | null = null;
  if (input.kind === 'schedule') {
    durationMin = Math.round(Number(input.durationMin ?? 60));
    if (!Number.isFinite(durationMin) || durationMin < 5 || durationMin > 24 * 60) throw new BadRequestError('Ungültige Dauer');
    const seen = new Set<string>();
    options = [];
    for (const o of input.options) {
      const t = Date.parse(o.start ?? '');
      if (!Number.isFinite(t)) throw new BadRequestError('Ungültiger Terminvorschlag');
      const iso = new Date(t).toISOString();
      if (seen.has(iso)) continue;
      seen.add(iso);
      options.push({ label: '', start: iso });
    }
    options.sort((a, b) => a.start!.localeCompare(b.start!));
  } else {
    const seen = new Set<string>();
    options = [];
    for (const o of input.options) {
      const label = (o.label ?? '').replace(/\s+/g, ' ').trim();
      if (!label) continue;
      if (label.length > MAX_OPTION_LABEL) throw new BadRequestError(`Option zu lang (max. ${MAX_OPTION_LABEL} Zeichen)`);
      const key = label.toLocaleLowerCase('de');
      if (seen.has(key)) continue;
      seen.add(key);
      options.push({ label, start: null });
    }
  }
  if (options.length < CHAT_POLL_MIN_OPTIONS) throw new BadRequestError(`Bitte mindestens ${CHAT_POLL_MIN_OPTIONS} verschiedene Optionen angeben`);
  if (options.length > CHAT_POLL_MAX_OPTIONS) throw new BadRequestError(`Höchstens ${CHAT_POLL_MAX_OPTIONS} Optionen`);
  let endsAt: string | null = null;
  if (input.endsAt) {
    const t = Date.parse(input.endsAt);
    if (!Number.isFinite(t) || t <= Date.now()) throw new BadRequestError('Das Enddatum muss in der Zukunft liegen');
    if (t > Date.now() + 366 * 86_400_000) throw new BadRequestError('Das Enddatum liegt zu weit in der Zukunft');
    endsAt = new Date(t).toISOString();
  }
  return { question, options, endsAt, durationMin };
}

export const chatPolls = {
  /** Umfrage zu einer (gerade angelegten) Nachricht speichern – innerhalb der Transaktion des Aufrufers */
  insert(messageId: string, conversationId: string, userId: string, input: ChatPollInput, n: ReturnType<typeof normalizePollInput>) {
    db()
      .prepare(
        'INSERT INTO chat_polls (message_id, conversation_id, created_by, kind, question, multiple, anonymous, duration_min, ends_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(messageId, conversationId, userId, input.kind, n.question, input.multiple ? 1 : 0, input.anonymous ? 1 : 0, n.durationMin, n.endsAt);
    const ins = db().prepare('INSERT INTO chat_poll_options (id, message_id, position, label, start) VALUES (?, ?, ?, ?, ?)');
    n.options.forEach((o, i) => ins.run(uuid(), messageId, i, o.label, o.start));
  },

  row(messageId: string): PollRow | undefined {
    return db().prepare('SELECT * FROM chat_polls WHERE message_id = ?').get(messageId) as PollRow | undefined;
  },

  isPoll(messageId: string): boolean {
    return !!db().prepare('SELECT 1 FROM chat_polls WHERE message_id = ?').get(messageId);
  },

  /** Umfragen zu Nachrichten (ohne persönliche Stimmen – die ergänzt myVotesFor je Person) */
  forMessages(ids: string[]): Map<string, ChatPoll> {
    const out = new Map<string, ChatPoll>();
    if (!ids.length) return out;
    const ph = placeholders(ids.length);
    const polls = db().prepare(`SELECT * FROM chat_polls WHERE message_id IN (${ph})`).all(...ids) as PollRow[];
    if (!polls.length) return out;
    const pids = polls.map((p) => p.message_id);
    const pph = placeholders(pids.length);
    const options = db()
      .prepare(`SELECT id, message_id, label, start FROM chat_poll_options WHERE message_id IN (${pph}) ORDER BY message_id, position`)
      .all(...pids) as { id: string; message_id: string; label: string; start: string | null }[];
    const votes = db()
      .prepare(`SELECT message_id, option_id, user_id FROM chat_poll_votes WHERE message_id IN (${pph}) ORDER BY created_at`)
      .all(...pids) as { message_id: string; option_id: string; user_id: string }[];
    for (const p of polls) {
      const pv = votes.filter((v) => v.message_id === p.message_id);
      out.set(p.message_id, {
        kind: p.kind,
        question: p.question,
        multiple: !!p.multiple,
        anonymous: !!p.anonymous,
        durationMin: p.duration_min,
        endsAt: p.ends_at,
        closedAt: p.closed_at,
        createdBy: p.created_by,
        options: options
          .filter((o) => o.message_id === p.message_id)
          .map((o) => {
            const voters = pv.filter((v) => v.option_id === o.id).map((v) => v.user_id);
            return { id: o.id, label: o.label, start: o.start, votes: voters.length, ...(p.anonymous ? {} : { voterIds: voters }) };
          }),
        voterCount: new Set(pv.map((v) => v.user_id)).size,
        myVotes: [],
      });
    }
    return out;
  },

  /** Stimmen einer Person je Umfrage */
  myVotesFor(messageIds: string[], userId: string): Map<string, string[]> {
    const out = new Map<string, string[]>();
    if (!messageIds.length) return out;
    for (const r of db()
      .prepare(`SELECT message_id, option_id FROM chat_poll_votes WHERE user_id = ? AND message_id IN (${placeholders(messageIds.length)})`)
      .all(userId, ...messageIds) as { message_id: string; option_id: string }[]) {
      const list = out.get(r.message_id) ?? [];
      list.push(r.option_id);
      out.set(r.message_id, list);
    }
    return out;
  },

  /** Stimmen setzen (ersetzt die bisherigen; leere Liste = zurückziehen). Mitgliedschaft prüft der Aufrufer. */
  vote(messageId: string, userId: string, optionIds: string[]) {
    const p = this.row(messageId);
    if (!p) throw new NotFoundError('Umfrage');
    if (pollClosed({ closedAt: p.closed_at, endsAt: p.ends_at })) throw new BadRequestError('Die Umfrage ist beendet');
    const ids = [...new Set(optionIds)];
    if (!p.multiple && ids.length > 1) throw new BadRequestError('Bei dieser Umfrage ist nur eine Antwort möglich');
    if (ids.length) {
      const valid = (db()
        .prepare(`SELECT id FROM chat_poll_options WHERE message_id = ? AND id IN (${placeholders(ids.length)})`)
        .all(messageId, ...ids) as { id: string }[]).length;
      if (valid !== ids.length) throw new BadRequestError('Unbekannte Option');
    }
    db().transaction(() => {
      db().prepare('DELETE FROM chat_poll_votes WHERE message_id = ? AND user_id = ?').run(messageId, userId);
      const ins = db().prepare('INSERT INTO chat_poll_votes (message_id, option_id, user_id) VALUES (?, ?, ?)');
      for (const id of ids) ins.run(messageId, id, userId);
    })();
  },

  /** Beenden – nur wer die Umfrage erstellt hat */
  close(messageId: string, userId: string) {
    const p = this.row(messageId);
    if (!p) throw new NotFoundError('Umfrage');
    if (p.created_by !== userId) throw new AppError(403, 'forbidden', 'Nur wer die Umfrage erstellt hat, kann sie beenden');
    if (p.closed_at) return;
    db().prepare(`UPDATE chat_polls SET closed_at = ${ISO_NOW} WHERE message_id = ?`).run(messageId);
  },

  remove(messageId: string) {
    db().prepare('DELETE FROM chat_polls WHERE message_id = ?').run(messageId);
  },
};
