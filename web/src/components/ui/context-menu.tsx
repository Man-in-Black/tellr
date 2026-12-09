import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Check, ExternalLink, Link2, ShieldCheck } from 'lucide-react';
import { usePortalRoot } from '@/lib/portal-root';
import { toast } from 'sonner';
import { DEFAULT_USER_SETTINGS, type AppInfo, type UserSettings } from '@tellr/shared';
import { desktop } from '@/lib/desktop';
import { qk } from '@/lib/queries';
import { cn } from '@/lib/utils';
import { effectiveLinkMode } from '@/features/settings/link-mode';
import type { MenuItem } from './index';

/** Kontextmenü an Mausposition (Rechtsklick) */
export function ContextMenu({ x, y, items, onClose }: { x: number; y: number; items: MenuItem[]; onClose: () => void }) {
  const { root, doc, win } = usePortalRoot();
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  // Vor dem Zeichnen in den sichtbaren Bereich schieben, damit das Menü nicht springt
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // offset* statt getBoundingClientRect: ignoriert die Skalierung der Einblend-Animation
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    setPos({ x: Math.max(8, Math.min(x, win.innerWidth - w - 8)), y: Math.max(8, Math.min(y, win.innerHeight - h - 8)) });
  }, [x, y, win]);
  useEffect(() => {
    const close = (e: Event) => !ref.current?.contains(e.target as Node) && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const blur = () => onClose();
    doc.addEventListener('mousedown', close);
    // Ein weiterer Rechtsklick außerhalb schließt dieses Menü (der neue Handler öffnet ggf. ein eigenes)
    doc.addEventListener('contextmenu', close, true);
    doc.addEventListener('scroll', close, true);
    doc.addEventListener('keydown', esc);
    win.addEventListener('resize', blur);
    win.addEventListener('blur', blur);
    return () => {
      doc.removeEventListener('mousedown', close);
      doc.removeEventListener('contextmenu', close, true);
      doc.removeEventListener('scroll', close, true);
      doc.removeEventListener('keydown', esc);
      win.removeEventListener('resize', blur);
      win.removeEventListener('blur', blur);
    };
  }, [onClose, doc, win]);
  // Aufeinanderfolgende und randständige Trenner entfernen (bedingte Einträge)
  const visible = items.filter((it, i, arr) => !it.divider || (i > 0 && i < arr.length - 1 && !arr[i - 1].divider));
  return createPortal(
    <div
      ref={ref}
      role="menu"
      className="fixed z-[70] min-w-52 max-w-80 animate-scale-in overflow-hidden rounded-xl border border-border bg-surface p-1 shadow-pop"
      style={{ left: pos.x, top: pos.y }}
      // Portal: React reicht Ereignisse sonst an die Zeile weiter, in der das Menü gerendert wird
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {visible.map((it, i) =>
        it.divider ? (
          <div key={i} className="mx-1 my-1 border-t border-border" />
        ) : (
          <button
            key={i}
            type="button"
            role="menuitem"
            disabled={it.disabled}
            onClick={() => {
              onClose();
              it.onClick?.();
            }}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm transition-colors hover:bg-hover disabled:cursor-default disabled:opacity-50 disabled:hover:bg-transparent',
              it.danger ? 'text-danger hover:bg-danger/10' : 'text-fg',
            )}
          >
            {it.icon && <span className={cn('[&_svg]:h-4 [&_svg]:w-4', it.danger ? 'text-danger' : 'text-muted')}>{it.icon}</span>}
            <span className="min-w-0 flex-1 truncate">{it.label}</span>
            {it.checked && <Check className="h-4 w-4 text-primary" />}
            {it.hint && <span className="ml-3 text-xs text-subtle">{it.hint}</span>}
          </button>
        ),
      )}
    </div>,
    root,
  );
}

/** Fremder http(s)-Link unter dem Mauszeiger (Tellr-eigene Adressen zählen nicht) */
function externalLinkAt(target: EventTarget | null): string | null {
  const a = target instanceof Element ? target.closest('a[href]') : null;
  if (!(a instanceof HTMLAnchorElement)) return null;
  try {
    const u = new URL(a.href);
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.origin !== window.location.origin ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * Einträge für einen Link oben im Rechtsklick-Menü. In der Desktop-App: Sandbox oder Browser, der
 * eingestellte Standard ist markiert. 'native' = ältere App ohne openLink – deren eigenes Menü
 * (mit denselben Einträgen) erscheinen lassen.
 */
function linkItems(url: string, qc: QueryClient): MenuItem[] | 'native' {
  const copy: MenuItem = { label: 'Link-Adresse kopieren', icon: <Link2 />, onClick: () => void copyText(url, 'Link-Adresse kopiert') };
  if (!desktop) {
    return [
      { label: 'Link in neuem Tab öffnen', icon: <ExternalLink />, onClick: () => window.open(url, '_blank', 'noopener,noreferrer') },
      copy,
      { label: '', divider: true },
    ];
  }
  const openLink = desktop.openLink;
  if (!openLink) return 'native';
  const app = qc.getQueryData<AppInfo>(qk.app);
  const settings = qc.getQueryData<UserSettings>(qk.settings) ?? DEFAULT_USER_SETTINGS;
  const { mode } = effectiveLinkMode(app, settings);
  return [
    { label: 'In der Sandbox öffnen', icon: <ShieldCheck />, hint: mode === 'sandbox' ? 'Standard' : undefined, onClick: () => openLink(url, 'sandbox') },
    { label: 'Im Browser öffnen', icon: <ExternalLink />, hint: mode === 'browser' ? 'Standard' : undefined, onClick: () => openLink(url, 'browser') },
    copy,
    { label: '', divider: true },
  ];
}

/**
 * Hook für Rechtsklick-Menüs: `open(e, items)` im onContextMenu-Handler aufrufen
 * und `menu` irgendwo in der Komponente rendern.
 * Bei Touch-Geräten und Shift+Rechtsklick bleibt das Browser-Menü erhalten.
 * Liegt ein fremder Link unter dem Mauszeiger, stehen oben Einträge zum Öffnen (Sandbox/Browser).
 */
export function useContextMenu() {
  const qc = useQueryClient();
  const [state, setState] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const close = useCallback(() => setState(null), []);
  const open = useCallback(
    (e: ReactMouseEvent | MouseEvent, items: MenuItem[] | (() => MenuItem[])) => {
      if (e.shiftKey) return;
      // Rechtsklick in markiertem Text: Browser-Menü zum Kopieren lassen
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.toString().trim() && (e.currentTarget as Node | null)?.contains(sel.anchorNode)) return;
      const url = externalLinkAt(e.target);
      const link = url ? linkItems(url, qc) : [];
      if (link === 'native') return;
      e.preventDefault();
      e.stopPropagation();
      const list = [...link, ...(typeof items === 'function' ? items() : items)];
      if (list.length) setState({ x: e.clientX, y: e.clientY, items: list });
    },
    [qc],
  );
  const menu: ReactNode = state ? <ContextMenu x={state.x} y={state.y} items={state.items} onClose={close} /> : null;
  return { open, close, menu };
}

/** Bild in PNG umwandeln – die Zwischenablage nimmt browserübergreifend nur image/png an */
async function toPng(blob: Blob): Promise<Blob> {
  if (blob.type === 'image/png') return blob;
  const bmp = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d')?.drawImage(bmp, 0, 0);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG'))), 'image/png'));
}

/** Bild (gleiche Herkunft) in die Zwischenablage kopieren und kurz bestätigen */
export async function copyImage(src: string, what = 'Bild kopiert') {
  try {
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) throw new Error('Clipboard');
    // Promise direkt übergeben: Safari verlangt den write()-Aufruf noch innerhalb der Klick-Geste
    const png = fetch(src, { credentials: 'same-origin' }).then((res) => {
      if (!res.ok) throw new Error(String(res.status));
      return res.blob().then(toPng);
    });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    toast.success(what);
  } catch {
    toast.error('Bild konnte nicht kopiert werden');
  }
}

/** Text in die Zwischenablage kopieren und kurz bestätigen */
export async function copyText(text: string, what = 'In die Zwischenablage kopiert') {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(what);
  } catch {
    toast.error('Kopieren nicht möglich');
  }
}
