/**
 * Notizen als Wissensquelle für den KI-Chat („Frag Tellr“): Stichwortsuche über Titel und Klartext
 * der eigenen Notizen, beste Treffer zuerst.
 */
import type { KnowledgeSource } from '../../core/hooks.js';
import type { DB } from '../../core/db.js';
import { matchScore, searchTerms, snippet } from '../../core/knowledge.js';

const likeTerm = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function notesKnowledgeSource(db: DB): KnowledgeSource {
  return {
    id: 'notes',
    name: 'Notizen',
    icon: 'sticky-note',
    description: 'eigene Notizen des Benutzers in Tellr',
    order: 20,
    available: () => true,
    async search(userId, query, opts) {
      const terms = searchTerms(query);
      if (!terms.length) return [];
      // Mindestens ein Stichwort muss vorkommen; bewertet wird nach der Zahl der Treffer
      const where = terms.map(() => `lower(title) LIKE ? ESCAPE '\\' OR lower(text) LIKE ? ESCAPE '\\'`).join(' OR ');
      const rows = db
        .prepare(`SELECT id, title, text, updated_at FROM notes WHERE user_id = ? AND (${where}) ORDER BY updated_at DESC LIMIT 200`)
        .all(userId, ...terms.flatMap((t) => [likeTerm(t), likeTerm(t)])) as { id: string; title: string; text: string; updated_at: string }[];
      return rows
        .map((r) => ({ r, score: matchScore(r.title, terms) * 2 + matchScore(r.text, terms) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, opts.limit)
        .map(({ r }) => ({
          title: r.title.trim() || snippet(r.text, [], 60) || '(ohne Titel)',
          url: `/notes?id=${encodeURIComponent(r.id)}`,
          date: r.updated_at,
          text: snippet(r.text, terms, 1500),
        }));
    },
  };
}
