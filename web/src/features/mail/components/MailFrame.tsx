import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { canCompose, openCompose } from '../compose-api';
import { mailtoFromClick } from '../mailto';
import { forwardFrameTouches } from '@/lib/gestures';
import { MAIL_DARK_BG } from '../sanitize';
import { applyMailZoom, attachMailZoomHandlers, useMailZoom } from '../zoom';

/**
 * Wächst der Rahmen mit dem Inhalt (kein maxHeight), darf das Dokument im iframe keine eigene
 * senkrechte Scrollleiste zeigen: Sie nimmt dem Inhalt Breite weg, zentrierte Bilder rutschen um die
 * halbe Leistenbreite, die Höhe ändert sich, die Leiste verschwindet wieder – der Inhalt springt
 * dann ständig hin und her (Doppelbild). Waagerecht bleibt Scrollen für breite Mails möglich.
 * Inline + !important, damit Mail-CSS wie html { overflow-y: scroll } nicht gewinnt.
 */
function lockVerticalScroll(doc: Document, lock: boolean) {
  const s = doc.documentElement.style;
  if (lock) s.setProperty('overflow-y', 'hidden', 'important');
  else s.removeProperty('overflow-y');
}

/**
 * Isolierte Darstellung von Mail-HTML: sandboxed iframe OHNE Skripte
 * (allow-same-origin nur für die Höhenberechnung, Links öffnen in neuem Tab).
 * mailto:-Links öffnen stattdessen eine neue Nachricht in Tellr.
 */
export function MailFrame({
  srcDoc,
  className,
  minHeight = 60,
  maxHeight,
  title = 'Nachrichteninhalt',
  dark = false,
  zoomable = false,
}: {
  srcDoc: string;
  className?: string;
  minHeight?: number;
  maxHeight?: number;
  title?: string;
  /** srcDoc ist dunkel gebaut (buildMailSrcDoc mit dark) – Rahmenfläche passend, kein weißes Aufblitzen */
  dark?: boolean;
  /** Zoom (Strg + Mausrad, Knöpfe MailZoomControl) anwenden – siehe ../zoom */
  zoomable?: boolean;
}) {
  const ref = useRef<HTMLIFrameElement>(null);
  const zoom = useMailZoom();
  const appliedZoom = zoomable ? zoom : 1;
  const zoomRef = useRef(appliedZoom);
  zoomRef.current = appliedZoom;
  const maxHeightRef = useRef(maxHeight);
  maxHeightRef.current = maxHeight;
  const [height, setHeight] = useState(minHeight);
  // Das zu messende Dokument. Gesetzt, sobald das srcdoc geparst ist (siehe unten),
  // spätestens aber über den onLoad-Prop: React hängt diesen Listener schon beim
  // Anlegen des iframes an, ein schnelles srcdoc-Laden geht so nicht verloren.
  const [loadedDoc, setLoadedDoc] = useState<Document | null>(null);

  // 'load' feuert erst, wenn ALLE Unterressourcen da sind – externe Bilder,
  // Tracking-Pixel, Remote-CSS, Webfonts. Hängt davon eines, bliebe der Rahmen
  // so lange auf minHeight. Deshalb pro Frame nachsehen, ob das neue Dokument
  // schon geparst ist (readyState ≠ 'loading', entspricht DOMContentLoaded), und
  // dann sofort messen; Nachladendes fängt der ResizeObserver ab.
  useLayoutEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    // Vor der srcdoc-Navigation (die läuft asynchron) steht hier noch das alte
    // Dokument bzw. das initiale about:blank – darauf warten wir nicht.
    const previous = iframe.contentDocument;
    let raf = 0;
    const poll = () => {
      const doc = iframe.contentDocument;
      if (doc && doc !== previous && doc.readyState !== 'loading' && doc.documentElement) {
        // Zoom gleich hier setzen, damit die Nachricht nicht erst kurz in 100 % erscheint
        applyMailZoom(doc, zoomRef.current);
        lockVerticalScroll(doc, !maxHeightRef.current);
        setLoadedDoc(doc);
        return;
      }
      raf = requestAnimationFrame(poll);
    };
    raf = requestAnimationFrame(poll);
    const stop = () => cancelAnimationFrame(raf);
    iframe.addEventListener('load', stop);
    return () => {
      stop();
      iframe.removeEventListener('load', stop);
    };
  }, [srcDoc]);

  // Vor der Höhenmessung (Reihenfolge der Effekte), damit die neue Höhe gleich stimmt
  useEffect(() => {
    if (loadedDoc?.documentElement) applyMailZoom(loadedDoc, appliedZoom);
  }, [loadedDoc, appliedZoom]);

  useEffect(() => {
    if (loadedDoc?.documentElement) lockVerticalScroll(loadedDoc, !maxHeight);
  }, [loadedDoc, maxHeight]);

  useEffect(() => {
    if (!zoomable || !loadedDoc) return;
    return attachMailZoomHandlers(loadedDoc);
  }, [loadedDoc, zoomable]);

  useEffect(() => {
    const iframe = ref.current;
    const doc = loadedDoc;
    if (!iframe || !doc?.documentElement) return;
    const root = doc.documentElement;
    const measure = () => {
      // Rahmen des iframes und eine evtl. horizontale Scrollleiste: Außenhöhe minus sichtbarer Bereich
      const chrome = Math.max(0, iframe.offsetHeight - root.clientHeight);
      // scrollHeight ist nie kleiner als der sichtbare Bereich – damit könnte der Rahmen nur wachsen, aber z. B.
      // beim Verkleinern des Zooms nicht wieder schrumpfen. Passt der Inhalt hinein, zählt die Höhe des
      // html-Elements (height:auto); ragt er hinaus, wie bisher die Scrollhöhe (inkl. überstehender Elemente).
      // body.scrollHeight zählt in den Maßen des (gezoomten) body
      const scroll = Math.max(root.scrollHeight, Math.ceil((doc.body?.scrollHeight ?? 0) * appliedZoom));
      const content = scroll > root.clientHeight ? scroll : Math.ceil(root.getBoundingClientRect().height);
      const h = content + chrome;
      setHeight(Math.max(minHeight, maxHeight ? Math.min(h, maxHeight) : h));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    if (doc.body) ro.observe(doc.body);
    const imgs = Array.from(doc.querySelectorAll('img'));
    imgs.forEach((img) => img.addEventListener('load', measure));
    return () => {
      ro.disconnect();
      imgs.forEach((img) => img.removeEventListener('load', measure));
    };
  }, [loadedDoc, minHeight, maxHeight, appliedZoom]);

  // mailto:-Links abfangen und in Tellr verfassen (statt externes Mailprogramm/leerer Tab)
  useEffect(() => {
    const doc = loadedDoc;
    if (!doc) return;
    const onClick = (e: MouseEvent) => {
      const init = canCompose() ? mailtoFromClick(e) : null;
      if (!init) return;
      e.preventDefault();
      openCompose(init);
    };
    doc.addEventListener('click', onClick);
    return () => doc.removeEventListener('click', onClick);
  }, [loadedDoc]);

  // Touch-Gesten (Wischen zum Blättern) auch über dem Nachrichteninhalt erkennen
  useEffect(() => {
    const iframe = ref.current;
    if (!iframe || !loadedDoc || !window.matchMedia('(pointer: coarse)').matches) return;
    return forwardFrameTouches(iframe, loadedDoc);
  }, [loadedDoc]);

  return (
    <iframe
      ref={ref}
      title={title}
      srcDoc={srcDoc}
      onLoad={(e) => setLoadedDoc(e.currentTarget.contentDocument)}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      className={cn('block w-full border-0', !dark && 'bg-white', className)}
      // color-scheme fest hell: Mails mit eigenem @media (prefers-color-scheme: dark) erscheinen
      // sonst je nach Tellr-Modus schon dunkel – und würden von der Dunkeldarstellung zurückgedreht
      style={{ height, overflow: maxHeight ? 'auto' : 'hidden', colorScheme: 'light', ...(dark ? { background: MAIL_DARK_BG } : {}) }}
    />
  );
}
