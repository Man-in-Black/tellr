/**
 * HTML-Bereinigung für E-Mail-Inhalte (DOMPurify) und Aufbau des
 * isolierten iframe-Dokuments für die Anzeige.
 */
import DOMPurify from 'dompurify';
import { escapeHtml } from '@/lib/utils';
import { EMOJI_FONT_FACES, EMOJI_FONT_STACK, EMOJI_FONT_URLS, wrapEmoji } from '@/lib/emoji-font';
import { BLOCKED_IMAGE_ATTR, stripRemoteResources, type RemoteStripOptions } from '@/components/editor/remote-content';

const FORBID_TAGS = ['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'button', 'select', 'textarea', 'base', 'meta', 'link', 'noscript', 'portal'];
const FORBID_ATTR = ['action', 'formaction', 'srcdoc', 'ping'];

let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName.toUpperCase() === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (href && !href.startsWith('#')) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });
}

/** Bereinigt ein komplettes Mail-HTML-Dokument (inkl. <style> im <head>). */
export function sanitizeDocument(html: string): Document {
  ensureHooks();
  const clean = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: true,
    FORBID_TAGS,
    FORBID_ATTR,
    ADD_TAGS: ['style'],
    ADD_ATTR: ['target'],
    ALLOW_DATA_ATTR: true,
    ALLOW_UNKNOWN_PROTOCOLS: false,
  }) as unknown as string;
  return new DOMParser().parseFromString(String(clean), 'text/html');
}

/**
 * Bereinigt ein HTML-Fragment (für Zitate, KI-Ausgaben …). Fremde Inhalte dürfen das interne
 * Platzhalter-Attribut des Editors (BLOCKED_IMAGE_ATTR) nicht mitbringen – es würde dort als
 * Bildadresse gelten (s. parseImageSrc in components/editor/extensions.ts).
 */
export function sanitizeFragment(html: string): string {
  ensureHooks();
  return String(
    DOMPurify.sanitize(html, {
      FORBID_TAGS: [...FORBID_TAGS, 'style'],
      FORBID_ATTR: [...FORBID_ATTR, BLOCKED_IMAGE_ATTR],
      ALLOW_DATA_ATTR: true,
    }),
  );
}

/** Klassen aus BookStack, die bookstack.css gestaltet (Hinweisboxen, Ausrichtung) */
const WIKI_CLASSES = new Set(['callout', 'info', 'success', 'warning', 'danger', 'align-left', 'align-center', 'align-right', 'align-justify']);
/** Einzeleigenschaften von border und text-decoration (ohne border-image) */
const WIKI_STYLE_PREFIXES = ['border-top-', 'border-right-', 'border-bottom-', 'border-left-', 'text-decoration-'];
/** CSS-Eigenschaften, die Wiki-Inhalte behalten dürfen (Auszeichnung, keine Positionierung/Überlagerung) */
const WIKI_STYLE_PROPS = new Set([
  'color',
  'background-color',
  'text-align',
  'font-weight',
  'font-style',
  'text-decoration',
  'vertical-align',
  'width',
  'height',
  'max-width',
  'margin-left',
  'padding-left',
  'border',
  'border-collapse',
  'list-style-type',
]);

/**
 * Bereinigt fremdes Wiki-HTML (BookStack), das direkt in der App-DOM landet: von class nur die Hinweisbox-Klassen
 * (keine App-Klassen wie „fixed inset-0“) und von style nur einfache Auszeichnung – sonst könnte eine Wiki-Seite die Tellr-Oberfläche
 * überlagern (gefälschter Anmeldedialog im eigenen Origin).
 */
export function sanitizeWikiHtml(html: string): string {
  ensureHooks();
  const body = DOMPurify.sanitize(html, {
    // dialog (UA-Stil: absolut, mittig, mit Hintergrund) und Popover würden ebenfalls über der App liegen
    FORBID_TAGS: [...FORBID_TAGS, 'style', 'dialog'],
    FORBID_ATTR: [...FORBID_ATTR, BLOCKED_IMAGE_ATTR, 'popover', 'popovertarget', 'popovertargetaction'],
    // Nur HTML – SVG (overflow, transform, x/y) könnte den Inhaltsbereich überdecken; BookStack-Zeichnungen sind <img>
    USE_PROFILES: { html: true },
    ALLOW_DATA_ATTR: false,
    RETURN_DOM: true,
  }) as HTMLElement;
  for (const el of body.querySelectorAll<HTMLElement>('[class]')) {
    const kept = [...el.classList].filter((c) => WIKI_CLASSES.has(c));
    if (kept.length) el.setAttribute('class', kept.join(' '));
    else el.removeAttribute('class');
  }
  for (const el of body.querySelectorAll<HTMLElement>('[style]')) {
    const kept: string[] = [];
    for (let i = 0; i < el.style.length; i++) {
      const prop = el.style.item(i);
      const value = el.style.getPropertyValue(prop);
      // el.style liefert Einzeleigenschaften (border → border-top-width …, text-decoration → text-decoration-line …)
      const allowed = WIKI_STYLE_PROPS.has(prop) || WIKI_STYLE_PREFIXES.some((p) => prop.startsWith(p));
      // Keine negativen Werte (margin-left:-100vw schöbe Inhalt über die Seitenleiste), keine Viewport-Einheiten
      if (allowed && !/url\(|expression|var\(|calc\(|attr\(|image|-\s*\d|v[wh]\b|vmin|vmax/i.test(value)) kept.push(`${prop}: ${value}`);
    }
    if (kept.length) el.setAttribute('style', kept.join('; '));
    else el.removeAttribute('style');
  }
  return body.innerHTML;
}

const AI_TAGS = ['p', 'br', 'ul', 'ol', 'li', 'strong', 'em', 'b', 'i', 'u', 'a', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'code', 'pre', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption'];
const AI_HREF = /^(?:https?:\/\/|mailto:)/i;

/**
 * Enger Sanitizer für KI-Ausgaben, die in die App-DOM oder in den Composer gelangen.
 * Die KI verarbeitet fremde Mailinhalte (Prompt-Injection) – daher nur einfache
 * Textauszeichnung: keine Bilder (Tracking/Exfiltration über URLs), kein style/class/id
 * (Überlagerung der App-Oberfläche), Links nur http(s) und mailto.
 */
export function sanitizeAiHtml(html: string): string {
  ensureHooks();
  const body = DOMPurify.sanitize(html, {
    ALLOWED_TAGS: AI_TAGS,
    ALLOWED_ATTR: ['href', 'colspan', 'rowspan'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // Kein ALLOWED_URI_REGEXP: DOMPurify prüft damit auch Nicht-URL-Attribute (colspan="2" fiele weg) –
    // href wird stattdessen unten streng geprüft
    RETURN_DOM: true,
  }) as unknown as HTMLElement;
  body.querySelectorAll('a').forEach((a) => {
    const href = (a.getAttribute('href') ?? '').trim();
    if (!AI_HREF.test(href)) {
      a.removeAttribute('href');
      a.removeAttribute('target');
      a.removeAttribute('rel');
    }
  });
  return body.innerHTML;
}

/** Enthält das HTML externe Ressourcen (Bilder, Hintergründe, CSS-URLs)? */
export function hasRemoteContent(html: string): boolean {
  return /(src|background|poster)\s*=\s*["']?\s*(https?:)?\/\/|url\(\s*["']?\s*(https?:)?\/\//i.test(html);
}

/**
 * Entfernt externe Bilder/Hintergründe/Stile aus (bereits bereinigtem) HTML – für Inhalte, die in den
 * Editor (App-DOM, keine iframe-CSP) übernommen werden, solange „Externe Inhalte blockieren“ gilt.
 * Jede URL wird so aufgelöst, wie der Browser es täte (s. stripRemoteResources); erlaubt bleiben nur
 * data:, cid:, blob: und die eigene Origin. Bilder werden durch einen Textplatzhalter ersetzt.
 */
export function stripRemoteContent(html: string, keepImage?: RemoteStripOptions['keepImage']): { html: string; removed: number } {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const removed = stripRemoteResources(doc.body, { images: 'placeholder', keepImage });
  // Internes Platzhalter-Attribut des Editors aus übernommenen Inhalten entfernen (auch mit lokaler Adresse)
  const marked = doc.body.querySelectorAll(`[${BLOCKED_IMAGE_ATTR}]`);
  marked.forEach((el) => el.removeAttribute(BLOCKED_IMAGE_ATTR));
  return { html: removed || marked.length ? doc.body.innerHTML : html, removed };
}

export interface MailDocOptions {
  allowRemote: boolean;
  /** cid → URL der Inline-Anlage */
  cidMap?: Map<string, string>;
  /** Hintergrund weiß erzwingen (Lesbarkeit im Dunkelmodus) */
  extraCss?: string;
  /** Dunkel darstellen (Lesebereich im Dunkelmodus) – siehe DARK_MAIL_CSS */
  dark?: boolean;
}

/** Fläche des dunkel dargestellten Nachrichteninhalts (= --k-surface im Dunkelmodus) */
export const MAIL_DARK_BG = '#14171e';

/**
 * Dunkle Darstellung beliebiger Mail-HTML: Inhalt invertieren und den Farbton zurückdrehen –
 * so bleiben Farben erkennbar (Blau bleibt Blau), Hell wird Dunkel und umgekehrt. Bilder,
 * Videos, Hintergrundbilder und Emoji werden zurück-invertiert, damit sie echt aussehen.
 * #e5e8ef ergibt nach dem Filter ≈ MAIL_DARK_BG. Eigene Hintergründe der Mail (bgcolor,
 * Stile) haben Vorrang – deshalb :where() ohne Spezifität und :not([bgcolor]).
 */
const DARK_MAIL_CSS = `
    html.tellr-dark { background: ${MAIL_DARK_BG}; }
    :where(html.tellr-dark body:not([bgcolor])) { background-color: #e5e8ef; }
    html.tellr-dark body { filter: invert(1) hue-rotate(180deg); }
    html.tellr-dark body :is(img, video, picture, canvas, svg, iframe, .tellr-emoji, [background], [style*="url(" i]) {
      filter: invert(1) hue-rotate(180deg);
    }
    html.tellr-dark body :is([background], [style*="url(" i]) :is(img, video, picture, canvas, svg, iframe, .tellr-emoji, [background], [style*="url(" i]) {
      filter: none;
    }
`;

function normalizeCid(v: string): string {
  try {
    v = decodeURIComponent(v);
  } catch {
    /* kein gültiges Percent-Encoding */
  }
  return v.replace(/^<|>$/g, '').toLowerCase();
}

/** Adresse der eigenen Origin als CSP-Quelle, nur dieser Pfad (Query zählt in CSP nicht) */
function cspSource(url: string): string | null {
  try {
    const u = new URL(url, window.location.href);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return null; // ohnehin erlaubt
    // IPv6-Adressen und Namen mit Unterstrich kennt CSP als Quelle nicht – dort bleibt nur die ganze Origin
    if (!/^[a-z0-9.-]+$/i.test(u.hostname)) return "'self'";
    return `${u.origin}${u.pathname}`.replace(/;/g, '%3B').replace(/,/g, '%2C');
  } catch {
    return null;
  }
}
export const cspSources = (urls: Iterable<string>) => [...new Set([...urls].map(cspSource).filter((s): s is string => !!s))].join(' ');

/** Baut das srcdoc für den sandboxed iframe */
export function buildMailSrcDoc(html: string, opts: MailDocOptions): string {
  const doc = sanitizeDocument(html);

  const inlineUrls = new Set<string>();
  if (opts.cidMap) {
    // „CID:“ in Großbuchstaben und percent-kodierte Content-IDs (RFC 2392) kommen in der Praxis vor
    doc.querySelectorAll<HTMLElement>('[src^="cid:" i], [background^="cid:" i]').forEach((el) => {
      for (const attr of ['src', 'background']) {
        const v = el.getAttribute(attr)?.trim();
        if (v?.toLowerCase().startsWith('cid:')) {
          const url = opts.cidMap!.get(normalizeCid(v.slice(4)));
          if (url) {
            el.setAttribute(attr, url);
            inlineUrls.add(url);
          }
        }
      }
    });
  }

  wrapEmoji(doc, 'tellr-emoji');

  // Von der eigenen Origin nur die hier eingesetzten Inline-Anlagen, nicht 'self': Eine Mail könnte sonst per Bildverweis
  // beliebige Tellr-Adressen mit dem Sitzungs-Cookie abrufen lassen, auch bei gesperrten externen Inhalten
  const imgSrc = `${cspSources(inlineUrls)} data: blob:${opts.allowRemote ? ' https: http:' : ''}`.trim();
  const styleSrc = opts.allowRemote ? "'unsafe-inline' https: http:" : "'unsafe-inline'";
  // Dazu die mitgelieferte Emoji-Schrift
  const fontSrc = `${cspSources(EMOJI_FONT_URLS)} data:${opts.allowRemote ? ' https:' : ''}`.trim();
  const csp = `default-src 'none'; img-src ${imgSrc}; style-src ${styleSrc}; font-src ${fontSrc}; media-src ${imgSrc};`;

  const head = doc.head;
  const meta = doc.createElement('meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', csp);
  head.prepend(meta);
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  head.prepend(charset);
  const base = doc.createElement('base');
  base.setAttribute('target', '_blank');
  head.appendChild(base);
  const style = doc.createElement('style');
  style.textContent = `
    html { background: #ffffff; color: #1f2328; }
    /* Der Rahmen wächst mit dem Inhalt – Höhen relativ zum Fenster (height:100%, 100vh)
       würden die Messung verfälschen bzw. den Rahmen endlos wachsen lassen. */
    html, body { height: auto !important; min-height: 0 !important; }
    body { margin: 0; padding: 16px; font-family: -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 14px; line-height: 1.5; overflow-wrap: anywhere; }
    img { max-width: 100%; height: auto; }
    table { max-width: 100%; }
    pre { white-space: pre-wrap; }
    blockquote { margin: 0 0 0 .8ex; border-left: 2px solid #d0d7de; padding-left: 1ex; color: #57606a; }
    a { color: #0969da; }
    ${EMOJI_FONT_FACES}
    .tellr-emoji { font-family: ${EMOJI_FONT_STACK} !important; }
    ${opts.dark ? DARK_MAIL_CSS : ''}
    ${opts.extraCss ?? ''}
  `;
  head.prepend(style);
  if (opts.dark) doc.documentElement.classList.add('tellr-dark');
  return `<!doctype html>${doc.documentElement.outerHTML}`;
}

/** Text → HTML mit klickbaren Links */
export function linkifyText(text: string): string {
  const escaped = escapeHtml(text);
  return escaped.replace(
    /\b((?:https?:\/\/|www\.)[^\s<]+[^\s<.,;:!?)\]'"])/gi,
    (m) => `<a href="${m.startsWith('www.') ? 'https://' + m : m}" target="_blank" rel="noopener noreferrer">${m}</a>`,
  );
}

/** HTML → Klartext (für KI-Kontext, Plaintext-Modus) */
export function htmlToPlain(html: string): string {
  const doc = new DOMParser().parseFromString(sanitizeFragment(html), 'text/html');
  doc.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
  doc.querySelectorAll('p, div, li, tr, h1, h2, h3, h4, blockquote').forEach((el) => el.append('\n'));
  return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
}
