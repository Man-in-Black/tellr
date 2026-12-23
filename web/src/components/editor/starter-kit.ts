/**
 * StarterKit für alle Editoren, mit einer Änderung am Link: `class` aus eingefügtem oder übernommenem HTML wird
 * verworfen. Der Editor liegt im DOM der App, dort gelten die App-Klassen – ein Link mit „fixed inset-0 …“ aus einer
 * fremden Mail läge sonst über dem ganzen Fenster.
 */
import type { Mark } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

export const SafeStarterKit = StarterKit.extend({
  addExtensions() {
    return (this.parent?.() ?? []).map((ext) =>
      ext.name === 'link'
        ? (ext as Mark).extend({
            addAttributes() {
              return { ...this.parent?.(), class: { default: null, parseHTML: () => null, renderHTML: () => ({}) } };
            },
          })
        : ext,
    );
  },
});
