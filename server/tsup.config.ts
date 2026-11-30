import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  outDir: 'dist',
  clean: true,
  sourcemap: true,
  // shared ist reiner TypeScript-Quellcode -> mitbündeln
  noExternal: ['@tellr/shared'],
  banner: {
    js: "import { createRequire as __tellrCreateRequire } from 'module'; const require = __tellrCreateRequire(import.meta.url);",
  },
});
