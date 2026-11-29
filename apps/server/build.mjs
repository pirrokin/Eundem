// Construit dist/index.mjs : le code d'Eundem (et @eundem/shared) est empaqueté,
// les dépendances npm restent externes (installées sur le serveur avec `npm install --omit=dev`).
import { build } from 'esbuild';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies ?? {});

mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'dist/index.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  external: [...external, ...external.map((d) => `${d}/*`)],
  define: { __EUNDEM_VERSION__: JSON.stringify(pkg.version) },
  banner: {
    js: "import { createRequire as __eundemCreateRequire } from 'node:module'; const require = __eundemCreateRequire(import.meta.url);",
  },
  logLevel: 'info',
});

// package.json minimal pour l'installation de production.
writeFileSync(
  new URL('./dist/package.json', import.meta.url),
  JSON.stringify(
    {
      name: 'eundem-server',
      version: pkg.version,
      private: true,
      type: 'module',
      main: 'index.mjs',
      engines: { node: '>=24' },
      dependencies: pkg.dependencies,
    },
    null,
    2,
  ) + '\n',
);
