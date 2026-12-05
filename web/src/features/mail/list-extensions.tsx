/**
 * Erweiterungen der Mailliste durch andere Module: Kennzeichen an Zeilen (messageListBadges),
 * Werkzeugleiste (messageListToolbar) und clientseitige Zusatzfilter (messageListFilters, URL ?xf=<id>).
 */
import { Fragment, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { MessageSummary } from '@tellr/shared';
import { useExtensions } from '@/modules/context';
import { useAppInfo } from '@/lib/queries';
import type { MessageListToolbarProps } from './extension-types';

/** Aktiver Zusatzfilter aus der URL samt Anwendung auf die Zeilen */
export function useListExtensionFilter() {
  const defs = useExtensions('messageListFilters');
  const [params, setParams] = useSearchParams();
  const userId = useAppInfo().data?.user?.id;
  const id = params.get('xf');
  const active = useMemo(() => (id ? (defs.find((d) => d.id === id) ?? null) : null), [defs, id]);

  const setFilter = useCallback(
    (next: string | null) => {
      const sp = new URLSearchParams(params);
      if (next) sp.set('xf', next);
      else sp.delete('xf');
      sp.delete('m');
      sp.delete('focus');
      setParams(sp);
    },
    [params, setParams],
  );

  const apply = useCallback(
    <R extends { messages: MessageSummary[] }>(rows: R[]): R[] => (active ? rows.filter((r) => active.match(r.messages, { userId })) : rows),
    [active, userId],
  );

  const toolbar: MessageListToolbarProps = { activeFilter: active?.id ?? null, setFilter };
  return { active, apply, toolbar };
}

export function ListToolbarExtensions(props: MessageListToolbarProps) {
  const items = useExtensions('messageListToolbar');
  return (
    <>
      {items.map((C, i) => (
        <Fragment key={i}>
          <C {...props} />
        </Fragment>
      ))}
    </>
  );
}

export function ListRowBadges({ messages }: { messages: MessageSummary[] }) {
  const items = useExtensions('messageListBadges');
  return (
    <>
      {items.map((C, i) => (
        <Fragment key={i}>
          <C messages={messages} />
        </Fragment>
      ))}
    </>
  );
}
