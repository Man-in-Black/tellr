/** API-Zugriffe und Query-Hooks für die BookStack-Anbindung. */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type {
  BookStackBook,
  BookStackBookContents,
  BookStackItemType,
  BookStackPage,
  BookStackSearchResult,
} from '@tellr/shared';
import { getInstance, serviceApi, serviceKeys, useInstanceId, useServiceConfig } from '@/features/service-instances/api';

/** Schlüssel enthalten die gewählte Instanz – ein Wechsel lädt neu */
const inst = () => getInstance('bookstack') ?? '';

export const bk = {
  all: ['bookstack'] as const,
  config: serviceKeys.config('bookstack'),
  books: () => ['bookstack', inst(), 'books'] as const,
  book: (id: number) => ['bookstack', inst(), 'book', id] as const,
  page: (id: number) => ['bookstack', inst(), 'page', id] as const,
  search: (q: string, type: BookStackItemType | undefined, page: number) => ['bookstack', inst(), 'search', q, type ?? '', page] as const,
};

/** Instanzen und Zugang des Benutzers; `configured`/`baseUrl` beziehen sich auf die gewählte Instanz */
export const useBookStackConfig = () => useServiceConfig('bookstack');

/** Anfrage mit der gewählten BookStack-Instanz */
export const bookstackApi = <T,>(path: string, opts?: Parameters<typeof serviceApi>[2]) => serviceApi<T>('bookstack', path, opts);

export function useBookStackBooks(enabled: boolean) {
  useInstanceId('bookstack');
  return useQuery({ queryKey: bk.books(), queryFn: () => bookstackApi<BookStackBook[]>('/bookstack/books'), enabled, retry: false, staleTime: 5 * 60_000 });
}

export function useBookStackBook(id: number | undefined, enabled = true) {
  useInstanceId('bookstack');
  return useQuery({
    queryKey: bk.book(id ?? 0),
    queryFn: () => bookstackApi<BookStackBookContents>(`/bookstack/books/${id}`),
    enabled: enabled && !!id,
    retry: false,
    staleTime: 60_000,
  });
}

export function useBookStackPage(id: number | undefined) {
  useInstanceId('bookstack');
  return useQuery({ queryKey: bk.page(id ?? 0), queryFn: () => bookstackApi<BookStackPage>(`/bookstack/pages/${id}`), enabled: !!id, retry: false, staleTime: 60_000 });
}

export function useBookStackSearch(q: string, type: BookStackItemType | undefined, page: number, pageSize: number, enabled: boolean) {
  useInstanceId('bookstack');
  return useQuery({
    queryKey: bk.search(q, type, page),
    queryFn: () => bookstackApi<BookStackSearchResult>('/bookstack/search', { query: { q, type, page, pageSize } }),
    enabled: enabled && q.length >= 2,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 30_000,
  });
}

export const TYPE_LABEL: Record<BookStackItemType, string> = { page: 'Seite', chapter: 'Kapitel', book: 'Buch', bookshelf: 'Regal' };
