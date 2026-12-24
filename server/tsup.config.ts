import { defineConfig } from 'tsup';

export default defineConfig({
  // gateway: eigener Prozess für Externe (docker-compose.extern.yml), teilt keinen Code mit dem Server
  entry: ['src/index.ts', 'src/gateway.ts'],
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
