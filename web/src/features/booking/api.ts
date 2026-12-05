import { useQuery } from '@tanstack/react-query';
import type { Booking, BookingPage, BookingPageInput, BookingPagesResult } from '@tellr/shared';
import { api } from '@/lib/api';

export const bookingKeys = {
  pages: ['booking', 'pages'] as const,
  bookings: (scope: BookingScope) => ['booking', 'bookings', scope] as const,
};

export type BookingScope = 'upcoming' | 'past' | 'cancelled';

export const bookingApi = {
  pages: () => api<BookingPagesResult>('/booking/pages'),
  create: (input: BookingPageInput) => api<BookingPage>('/booking/pages', { method: 'POST', body: input }),
  update: (id: string, input: BookingPageInput) => api<BookingPage>(`/booking/pages/${encodeURIComponent(id)}`, { method: 'PUT', body: input }),
  newLink: (id: string) => api<BookingPage>(`/booking/pages/${encodeURIComponent(id)}/new-link`, { method: 'POST', body: {} }),
  remove: (id: string) => api(`/booking/pages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  bookings: (scope: BookingScope) => api<Booking[]>('/booking/bookings', { query: { scope } }),
  cancel: (id: string) => api(`/booking/bookings/${encodeURIComponent(id)}/cancel`, { method: 'POST', body: {} }),
  removeBooking: (id: string) => api(`/booking/bookings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export function useBookingPages() {
  return useQuery({ queryKey: bookingKeys.pages, queryFn: bookingApi.pages });
}

export function useBookings(scope: BookingScope) {
  return useQuery({ queryKey: bookingKeys.bookings(scope), queryFn: () => bookingApi.bookings(scope) });
}

export const WEEKDAY_LABELS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
export const WEEKDAY_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

/** Dauer lesbar: 30 Min., 1 Std., 1,5 Std. */
export function formatDuration(min: number): string {
  if (min < 60) return `${min} Min.`;
  const h = min / 60;
  return `${String(Math.round(h * 100) / 100).replace('.', ',')} Std.`;
}

/** Alle IANA-Zeitzonen des Browsers (Rückfall: nur die eigene) */
export function allTimeZones(current: string): string[] {
  let list: string[] = [];
  try {
    list = (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.('timeZone') ?? [];
  } catch {
    list = [];
  }
  if (!list.includes(current)) list = [current, ...list];
  if (!list.includes('UTC')) list.push('UTC');
  return list;
}

export const browserTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};
