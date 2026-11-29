import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';

// main + preload : CommonJS (package.json sans "type": "module"). Renderer : React (le même code sert la version web,
// cf. vite.web.config.ts).
export default defineConfig({
  main: {
    build: {
      // bonjour-service et electron-updater restent des require() vers node_modules (embarqués par electron-builder) ;
      // @eundem/shared (devDependency, consommé en source) est intégré au bundle.
      externalizeDeps: true,
      rolldownOptions: { input: { index: resolve(__dirname, 'src/main/index.ts') } },
    },
  },
  preload: {
    build: {
      // Preload sandboxé : un seul fichier autonome, seul « electron » reste externe.
      externalizeDeps: false,
      rolldownOptions: { input: { index: resolve(__dirname, 'src/preload/index.ts') } },
    },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    plugins: [react()],
    resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src') } },
    build: { rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } } },
  },
});
