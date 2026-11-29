/**
 * Interface web (config.webDir sur « / », repli index.html pour les routes de l'appli) et mises à jour de l'appli
 * Windows (config.updatesDir sur « /updates/ »).
 */
import { createReadStream, existsSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppContext } from '../context.js';

const UPDATE_TYPES: Record<string, string> = {
  '.yml': 'text/yaml; charset=utf-8',
  '.yaml': 'text/yaml; charset=utf-8',
  '.exe': 'application/vnd.microsoft.portable-executable',
  '.blockmap': 'application/octet-stream',
  '.zip': 'application/zip',
  '.7z': 'application/x-7z-compressed',
};

const isApiPath = (p: string) => p === '/api' || p.startsWith('/api/');
const isUpdatesPath = (p: string) => p === '/updates' || p.startsWith('/updates/');

const NO_WEB_PAGE = `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Eundem</title>
<style>body{font-family:system-ui,sans-serif;background:#111;color:#eee;display:grid;place-items:center;min-height:100vh;margin:0}
main{max-width:32rem;padding:2rem;text-align:center}h1{font-weight:600}p{color:#aaa;line-height:1.5}</style></head>
<body><main><h1>Eundem est en marche</h1>
<p>Le serveur fonctionne, mais l'interface web n'est pas installée sur cette machine (build web absent).
Utilise l'application Windows, ou construis l'interface web.</p></main></body></html>
`;

function notFoundJson(reply: FastifyReply, method: string, pathname: string) {
  return reply.code(404).send({ error: { code: 'not_found', message: `Ressource introuvable : ${method} ${pathname}` } });
}

export async function registerWebUi(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const { webDir, updatesDir } = ctx.config;

  // Mises à jour de l'appli (electron-updater utilise des requêtes Range pour les téléchargements différentiels).
  if (existsSync(updatesDir)) {
    await app.register(fastifyStatic, {
      root: updatesDir,
      prefix: '/updates/',
      decorateReply: false,
      index: false,
      dotfiles: 'deny',
      setHeaders(reply, filePath) {
        const ext = path.extname(filePath).toLowerCase();
        const type = UPDATE_TYPES[ext];
        if (type) reply.header('content-type', type);
        reply.header('cache-control', ext === '.yml' || ext === '.yaml' ? 'no-cache' : 'public, max-age=3600');
        reply.header('access-control-allow-origin', '*');
      },
    });
  }

  const indexFile = webDir ? path.join(webDir, 'index.html') : null;
  if (webDir && indexFile && existsSync(indexFile)) {
    await app.register(fastifyStatic, {
      root: webDir,
      prefix: '/',
      decorateReply: false,
      index: ['index.html'],
      setHeaders(reply, filePath) {
        const rel = path.relative(webDir, filePath).split(path.sep).join('/');
        if (rel === 'index.html') reply.header('cache-control', 'no-cache');
        else if (rel.startsWith('assets/')) reply.header('cache-control', 'public, max-age=31536000, immutable');
      },
    });
  } else {
    app.get('/', async (_req, reply) => reply.type('text/html; charset=utf-8').send(NO_WEB_PAGE));
  }

  // Repli SPA : toute page de l'appli (hors /api et /updates, sans extension de fichier) renvoie index.html.
  app.setNotFoundHandler(async (req, reply) => {
    const pathname = (req.raw.url ?? '/').split('?')[0] ?? '/';
    const last = pathname.slice(pathname.lastIndexOf('/') + 1);
    const wantsHtml = /text\/html/i.test(req.headers.accept ?? '');
    const spaRoute = (req.method === 'GET' || req.method === 'HEAD') && !isApiPath(pathname) && !isUpdatesPath(pathname);
    if (spaRoute && indexFile && (wantsHtml || !last.includes('.'))) {
      const st = await stat(indexFile).catch(() => null);
      if (st?.isFile()) {
        reply.type('text/html; charset=utf-8').header('cache-control', 'no-cache').header('content-length', String(st.size));
        return req.method === 'HEAD' ? reply.send() : reply.send(createReadStream(indexFile));
      }
    }
    return notFoundJson(reply, req.method, pathname);
  });
}
