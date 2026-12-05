/**
 * Team-Chat als Wissensquelle für den KI-Chat („Frag Tellr“): Stichwortsuche in den Tellr-eigenen
 * Unterhaltungen, in denen der Benutzer Mitglied ist (verbundene Dienste wie Mattermost bleiben außen vor).
 */
import type { KnowledgeSource } from '../../core/hooks.js';
import { getDb } from '../../core/db.js';
import { clip, formatTime, matchScore, searchTerms, snippet } from '../../core/knowledge.js';

const likeTerm = (t: string) => `%${t.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

interface Row {
  id: string;
  seq: number;
  conversation_id: string;
  body: string;
  created_at: string;
  sender: string | null;
  conv_kind: string;
  conv_name: string | null;
}

export const chatKnowledgeSource: KnowledgeSource = {
  id: 'chat',
  name: 'Team-Chat',
  icon: 'messages-square',
  description: 'Nachrichten aus den Tellr-Chats (Gruppen und Direktnachrichten), in denen der Benutzer Mitglied ist',
  order: 30,
  // Interne Unterhaltungen: für Antwortvorschläge an Externe nur ausdrücklich je Antwort wählbar
  internal: true,
  available: () => true,
  async search(userId, query, opts) {
    const terms = searchTerms(query);
    if (!terms.length) return [];
    const db = getDb();
    // Nur Unterhaltungen mit aktueller Mitgliedschaft (JOIN chat_members), nur Text, nichts Gelöschtes
    const rows = db
      .prepare(
        `SELECT x.id, x.seq, x.conversation_id, x.body, x.created_at, u.name AS sender, c.kind AS conv_kind, c.name AS conv_name
           FROM chat_messages x
           JOIN chat_members m ON m.conversation_id = x.conversation_id AND m.user_id = ?
           JOIN chat_conversations c ON c.id = x.conversation_id
           LEFT JOIN users u ON u.id = x.user_id
          WHERE x.kind = 'text' AND x.deleted_at IS NULL AND (${terms.map(() => `lower(x.body) LIKE ? ESCAPE '\\'`).join(' OR ')})
          ORDER BY x.seq DESC LIMIT 300`,
      )
      .all(userId, ...terms.map(likeTerm)) as Row[];
    if (!rows.length) return [];

    // Direktnachrichten nach dem Gegenüber benennen
    const directIds = [...new Set(rows.filter((r) => r.conv_kind === 'direct').map((r) => r.conversation_id))];
    const partner = new Map<string, string>();
    if (directIds.length) {
      const others = db
        .prepare(
          `SELECT m.conversation_id, u.name FROM chat_members m JOIN users u ON u.id = m.user_id
            WHERE m.user_id != ? AND m.conversation_id IN (${directIds.map(() => '?').join(',')})`,
        )
        .all(userId, ...directIds) as { conversation_id: string; name: string }[];
      for (const o of others) partner.set(o.conversation_id, o.name);
    }

    const ranked = rows
      .map((r) => ({ r, score: matchScore(r.body, terms) }))
      .sort((a, b) => b.score - a.score || b.r.seq - a.r.seq)
      .slice(0, opts.limit);

    // Etwas Zusammenhang: die Nachricht davor und danach in derselben Unterhaltung
    const around = db.prepare(
      `SELECT x.body, u.name AS sender FROM chat_messages x LEFT JOIN users u ON u.id = x.user_id
        WHERE x.conversation_id = ? AND x.kind = 'text' AND x.deleted_at IS NULL AND x.seq IN (
          (SELECT MAX(seq) FROM chat_messages WHERE conversation_id = ? AND seq < ? AND kind = 'text' AND deleted_at IS NULL),
          (SELECT MIN(seq) FROM chat_messages WHERE conversation_id = ? AND seq > ? AND kind = 'text' AND deleted_at IS NULL))
        ORDER BY x.seq`,
    );
    return ranked.map(({ r }) => {
      const conv = r.conv_kind === 'direct' ? `Direktnachricht mit ${partner.get(r.conversation_id) ?? 'Unbekannt'}` : `Gruppe ${r.conv_name ?? ''}`.trim();
      const ctx = around.all(r.conversation_id, r.conversation_id, r.seq, r.conversation_id, r.seq) as { body: string; sender: string | null }[];
      const context = ctx.map((c) => `${c.sender ?? 'Unbekannt'}: ${clip(c.body.replace(/\s+/g, ' '), 200)}`).join('\n');
      return {
        title: `${r.sender ?? 'Unbekannt'} in ${conv}`,
        url: `/chat/${encodeURIComponent(r.conversation_id)}?m=${r.seq}`,
        date: r.created_at,
        location: `${conv} · ${formatTime(r.created_at, opts.timeZone)}`,
        text: [snippet(r.body, terms, 900), context ? `Umfeld:\n${context}` : ''].filter(Boolean).join('\n'),
      };
    });
  },
};
