/**
 * Eigenes Fenster für den Anruf (z. B. auf einem zweiten Bildschirm). Das Fenster ist leer
 * (about:blank, gleiche Herkunft wie Tellr) und bekommt Tellrs Stylesheets und hell/dunkel; den
 * Inhalt hängt CallRoom als fertigen DOM-Knoten hinein. So bleibt der React-Baum samt
 * LiveKit-Verbindung, Chat und Whiteboard erhalten – es wandert nur die Darstellung.
 *
 * Tellr Desktop lässt about:blank-Fenster zu (setWindowOpenHandler) und öffnet sie als eigenes
 * Programmfenster.
 */

export interface CallPopout {
  win: Window;
  /** Container im neuen Fenster (Ziel für Inhalt und Portale) */
  root: HTMLElement;
  /** Schließt das Fenster und beendet die Beobachter */
  close(): void;
}

const NAME = 'tellr-call';
const SIZE_KEY = 'tellr.meet.popoutSize';

function loadSize(): { width: number; height: number } {
  try {
    const s = JSON.parse(localStorage.getItem(SIZE_KEY) ?? 'null') as { width?: unknown; height?: unknown } | null;
    if (s && typeof s.width === 'number' && typeof s.height === 'number') {
      return { width: Math.max(480, Math.min(s.width, 4000)), height: Math.max(360, Math.min(s.height, 3000)) };
    }
  } catch {
    /* kein Speicher – Standardgröße */
  }
  return { width: 1100, height: 720 };
}

function saveSize(win: Window) {
  try {
    if (win.outerWidth > 0 && win.outerHeight > 0) localStorage.setItem(SIZE_KEY, JSON.stringify({ width: win.outerWidth, height: win.outerHeight }));
  } catch {
    /* egal */
  }
}

/** Stylesheet-Knoten (Vite: <style> im Entwicklungsmodus, sonst <link>) als Kopie fürs andere Dokument */
function cloneStyle(node: Node, doc: Document): Node | null {
  if (node instanceof HTMLLinkElement && node.rel === 'stylesheet') {
    const l = doc.createElement('link');
    l.rel = 'stylesheet';
    l.href = node.href; // absolut – about:blank hat keine eigene Basis
    return l;
  }
  if (node instanceof HTMLStyleElement) {
    const s = doc.createElement('style');
    s.textContent = node.textContent;
    return s;
  }
  return null;
}

/**
 * Öffnet das Fenster – muss direkt im Klick-Handler laufen (sonst blockiert der Browser das Popup).
 * null = blockiert. `onClosed` meldet, dass der Nutzer das Fenster geschlossen hat – synchron noch
 * während es abgebaut wird, damit der Inhalt rechtzeitig zurück nach Tellr umziehen kann.
 */
export function openCallPopout(title: string, onClosed: () => void): CallPopout | null {
  const { width, height } = loadSize();
  const left = Math.max(0, (window.screenX ?? 0) + 40);
  const top = Math.max(0, (window.screenY ?? 0) + 40);
  const win = window.open('', NAME, `popup=yes,width=${width},height=${height},left=${left},top=${top}`);
  if (!win) return null;

  const doc = win.document;
  // Fenster mit demselben Namen war schon offen (z. B. nach Neuladen von Tellr): neu aufsetzen
  doc.open();
  doc.write('<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body></body></html>');
  doc.close();
  doc.title = title;

  const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (icon) {
    const l = doc.createElement('link');
    l.rel = 'icon';
    l.href = icon.href;
    doc.head.appendChild(l);
  }

  // Stylesheets übernehmen und nachgeladene (Vite, Lazy-Chunks) mitnehmen
  const copies = new Map<Node, Node>();
  const add = (n: Node) => {
    const c = cloneStyle(n, doc);
    if (!c) return;
    copies.set(n, c);
    doc.head.appendChild(c);
  };
  document.head.querySelectorAll('link[rel="stylesheet"], style').forEach(add);
  const styleObserver = new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach(add);
      r.removedNodes.forEach((n) => {
        const c = copies.get(n);
        if (c) {
          c.parentNode?.removeChild(c);
          copies.delete(n);
        }
      });
      // Vite ersetzt im Entwicklungsmodus den Inhalt bestehender <style>-Knoten
      if (r.type === 'characterData' || (r.type === 'childList' && r.target instanceof HTMLStyleElement)) {
        const el = r.target instanceof HTMLStyleElement ? r.target : r.target.parentNode;
        const c = el ? copies.get(el) : undefined;
        if (el instanceof HTMLStyleElement && c instanceof HTMLStyleElement) c.textContent = el.textContent;
      }
    }
  });
  styleObserver.observe(document.head, { childList: true, subtree: true, characterData: true });

  // Hell/dunkel, Dichte und CSS-Variablen am <html>/<body> mitführen
  const syncAttrs = () => {
    doc.documentElement.className = document.documentElement.className;
    const st = document.documentElement.getAttribute('style');
    if (st) doc.documentElement.setAttribute('style', st);
    else doc.documentElement.removeAttribute('style');
    doc.body.className = document.body.className;
  };
  syncAttrs();
  const attrObserver = new MutationObserver(syncAttrs);
  attrObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
  attrObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

  const base = doc.createElement('style');
  base.textContent = 'html,body{height:100%;margin:0;overflow:hidden;background:#0f1115}#tellr-call-popout{height:100%}';
  doc.head.appendChild(base);
  const root = doc.createElement('div');
  root.id = 'tellr-call-popout';
  doc.body.appendChild(root);

  let closed = false;
  const finish = (byUser: boolean) => {
    if (closed) return;
    closed = true;
    if (byUser) onClosed();
    saveSize(win);
    styleObserver.disconnect();
    attrObserver.disconnect();
    window.clearInterval(poll);
    window.removeEventListener('pagehide', onOpenerHide);
    if (!win.closed) win.close();
  };
  // Tellr wird geschlossen oder neu geladen: das Fenster nicht verwaist stehen lassen
  const onOpenerHide = () => finish(false);
  window.addEventListener('pagehide', onOpenerHide);
  // Vom Nutzer geschlossen (bei close() von hier ist closed schon gesetzt); die Prüfung unten fängt
  // Fälle ohne pagehide ab
  win.addEventListener('pagehide', () => finish(true));
  const poll = window.setInterval(() => {
    if (win.closed) finish(true);
  }, 500);

  win.focus();
  return { win, root, close: () => finish(false) };
}
