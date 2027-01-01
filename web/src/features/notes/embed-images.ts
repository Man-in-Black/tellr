/**
 * Bilder in den Inhalt einer Notiz einbetten (data:-URL), damit sie auch dann bleiben, wenn die
 * ursprüngliche Mail oder der Chat gelöscht wird. Große Bilder werden verkleinert.
 */
import { escapeHtml } from '@/lib/utils';

const MAX_IMAGES = 20;
/** Alle Bilder zusammen (Länge der data:-URLs) – der Server nimmt höchstens 8 MB je Notiz an */
const MAX_TOTAL = 6_000_000;
/** Kleinere Bilder bleiben unverändert */
const KEEP_BYTES = 400_000;
const MAX_EDGE = 1600;

const readDataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

async function loadImage(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!/^image\/(?!svg)/i.test(blob.type)) return null;
    if (blob.size <= KEEP_BYTES) return await readDataUrl(blob);
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext('2d');
    if (!g) return null;
    // JPEG kennt keine Transparenz – sonst würde sie schwarz
    g.fillStyle = '#ffffff';
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return canvas.toDataURL('image/jpeg', 0.85);
  } catch {
    return null;
  }
}

/**
 * Ersetzt die <img> im (selbst erzeugten) HTML. `urlOf` liefert die Adresse zum src-Wert, null = Bild weglassen.
 * Was sich nicht laden lässt oder nicht mehr hineinpasst, steht als „[Bild: Name]“ da.
 */
export async function embedImages(html: string, urlOf: (src: string, alt: string) => string | null): Promise<string> {
  if (!html.includes('<img')) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  let count = 0;
  let total = 0;
  for (const img of [...doc.body.querySelectorAll('img')]) {
    const src = img.getAttribute('src') ?? '';
    const name = img.getAttribute('alt')?.trim() ?? '';
    const inlined = src.startsWith('data:');
    const url = inlined ? null : urlOf(src, name);
    if (!inlined && !url) {
      // Absatz bzw. Link, in dem nur dieses Bild stand, mit entfernen
      let gone: Element = img;
      for (let p = img.parentElement; p && /^(?:P|A|STRONG|EM|U|S)$/.test(p.tagName) && !p.closest('td, th, li') && p.childNodes.length === 1; p = p.parentElement) gone = p;
      gone.remove();
      continue;
    }
    const data = count >= MAX_IMAGES ? null : inlined ? src : await loadImage(url!);
    if (data && total + data.length <= MAX_TOTAL) {
      img.setAttribute('src', data);
      total += data.length;
      count++;
    } else img.replaceWith(doc.createTextNode(name ? `[Bild: ${name}]` : '[Bild]'));
  }
  return doc.body.innerHTML;
}

export const imageTag = (src: string, name: string) => `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}">`;
