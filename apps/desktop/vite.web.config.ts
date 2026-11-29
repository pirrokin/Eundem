import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Version web du renderer, servie par le serveur Eundem sur « / » (téléphones, autres PC sans l'appli).
export default defineConfig({
  root: resolve(__dirname, 'src/renderer'),
  base: './',
  plugins: [react()],
  resolve: { alias: { '@': resolve(__dirname, 'src/renderer/src') } },
  define: { 'import.meta.env.EUNDEM_WEB': JSON.stringify(true) },
  server: {
    port: 5174,
    proxy: {
      '/api': { target: 'http://localhost:4747', ws: true, changeOrigin: true },
      '/updates': { target: 'http://localhost:4747', changeOrigin: true },
    },
  },
  build: {
    outDir: resolve(__dirname, 'dist-web'),
    emptyOutDir: true,
    rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html') } },
  },
});
