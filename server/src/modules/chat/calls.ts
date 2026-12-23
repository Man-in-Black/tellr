/**
 * Laufende Tellr-Anrufe je Unterhaltung. Das Modul „meet“ (LiveKit) trägt sie hier ein,
 * der Chat liefert sie mit den Unterhaltungen aus (ChatConversation.call).
 * Liegt im Chat, damit der Chat nicht vom optionalen Anruf-Modul abhängt.
 */
import type { ChatCall } from '@tellr/shared';

export const tellrCalls = new Map<string, ChatCall>();

/**
 * Rückmeldungen des Chats an das Anruf-Modul (ohne Abhängigkeit vom Anruf-Modul):
 * membersChanged – Mitglied entfernt bzw. ausgetreten; ein laufender Anruf gleicht sofort ab
 * und wirft Personen hinaus, die nicht mehr dazugehören. Für removedUserId erlischt auch eine Einladung in den Anruf.
 */
export const callHooks: { membersChanged?: (conversationId: string, removedUserId: string) => void } = {};
