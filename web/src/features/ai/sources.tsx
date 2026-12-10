/**
 * Wissensquellen des KI-Chats („Frag Tellr“): Liste der verfügbaren Quellen vom Server, Symbole und
 * sichere Links (intern über den Router, extern nur http/https in neuem Tab).
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Calendar,
  Database,
  FileText,
  LifeBuoy,
  ListChecks,
  Mail,
  MessagesSquare,
  Mic,
  Phone,
  Send,
  StickyNote,
  Ticket,
  Timer,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { AiKnowledgeSourceInfo } from '@tellr/shared';
import { api } from '@/lib/api';

const ICONS: Record<string, LucideIcon> = {
  'book-open': BookOpen,
  calendar: Calendar,
  'file-text': FileText,
  'life-buoy': LifeBuoy,
  'list-checks': ListChecks,
  mail: Mail,
  'messages-square': MessagesSquare,
  mic: Mic,
  phone: Phone,
  send: Send,
  'sticky-note': StickyNote,
  ticket: Ticket,
  timer: Timer,
  users: Users,
};

export function SourceIcon({ icon, className = 'h-3.5 w-3.5' }: { icon?: string; className?: string }) {
  const Icon = (icon && ICONS[icon]) || Database;
  return <Icon className={className} />;
}

/** Für den Benutzer verfügbare Wissensquellen (Wiki, Notizen, Team-Chat, Aufgaben, Kalender …) */
export function useKnowledgeSources() {
  return useQuery({
    queryKey: ['ai', 'knowledge-sources'],
    queryFn: () => api<AiKnowledgeSourceInfo[]>('/ai/knowledge-sources'),
    staleTime: 5 * 60_000,
    retry: false,
  });
}

/** Link-Ziel prüfen: interner Pfad (kein „//“) oder http(s) – alles andere (javascript: …) wird nicht verlinkt */
export function linkTarget(url: string | undefined): { internal: string } | { external: string } | null {
  if (!url) return null;
  if (/^\/(?![/\\])/.test(url)) return { internal: url };
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return { external: u.href };
  } catch {
    /* ungültig */
  }
  return null;
}

/** Link auf einen Treffer – intern über den Router, extern in neuem Tab */
export function SourceLink({ url, className, title, onNavigate, children }: { url?: string; className?: string; title?: string; onNavigate?: () => void; children: ReactNode }) {
  const target = linkTarget(url);
  if (!target) {
    return (
      <span className={className} title={title}>
        {children}
      </span>
    );
  }
  if ('internal' in target) {
    return (
      <Link to={target.internal} onClick={onNavigate} className={className} title={title}>
        {children}
      </Link>
    );
  }
  return (
    <a href={target.external} target="_blank" rel="noopener noreferrer" className={className} title={title}>
      {children}
    </a>
  );
}

/** Zeitzone des Browsers (für Datumsangaben und „nächste Woche“) */
export function browserTimeZone(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined;
  } catch {
    return undefined;
  }
}
