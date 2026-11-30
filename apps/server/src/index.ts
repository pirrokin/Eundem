/**
 * Serveur Eundem — assemblage des modules. (Écrit par l'orchestrateur ; les modules vivent dans library/ et session/.)
 */
import Fastify, { LogController } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { kvGet } from './db/kv.js';
import { createBus } from './bus.js';
import { isEundemError } from './errors.js';
import { isAllowedOrigin } from './ws/origin.js';
import type { AppContext } from './context.js';
import {
  createAuthService,
  createLibraryService,
  createProfileService,
  registerLibraryRoutes,
  registerWebRoutes,
} from './library/index.js';
import { createOutputService, createSessionService, registerSessionRoutes } from './session/index.js';

// node:sqlite est encore marqué expérimental : on évite l'avertissement à chaque démarrage.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name !== 'ExperimentalWarning') console.warn(w);
});

export async function createServer(config = loadConfig()) {
  const app = Fastify({
    logger: {
      level: config.logLevel,
      transport: undefined,
    },
    bodyLimit: 4 * 1024 * 1024,
    trustProxy: true,
    // Pas une ligne de journal par requête en production (flux audio, pochettes…).
    logController: new LogController({ disableRequestLogging: !config.isDev }),
  });

  const db = openDatabase(config.dataDir);
  const bus = createBus();
  const ctx = { config, db, bus, log: app.log } as AppContext;
  ctx.profiles = createProfileService(ctx);
  ctx.auth = createAuthService(ctx);
  ctx.library = createLibraryService(ctx);
  ctx.outputs = createOutputService(ctx);
  ctx.session = createSessionService(ctx);

  // Pas de mot de passe sur le réseau local : on n'accepte que l'appli (file://, sans Origin), la version web servie
  // par le serveur (même hôte), le dev local et les origines configurées. Flux et pochettes posent eux-mêmes « * ».
  const trustedOrigins = () => [
    config.publicUrl,
    kvGet<{ publicUrl?: string }>(db, 'server.settings')?.publicUrl ?? config.publicUrl,
    ...config.allowedOrigins,
  ];
  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || isAllowedOrigin(origin, undefined, trustedOrigins())),
    credentials: false,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['Content-Range', 'Accept-Ranges'],
  });
  // Garde anti-CSRF : une page web hostile peut envoyer un POST « simple » (formulaire) sans préflight.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!isAllowedOrigin(req.headers.origin, req.headers.host, trustedOrigins())) {
      return reply.status(403).send({ error: { code: 'forbidden', message: 'Origine non autorisée.' } });
    }
  });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  await app.register(multipart, { limits: { fileSize: 2 * 1024 * 1024 * 1024, files: 500 } });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (isEundemError(err)) return reply.status(err.status).send(err.toJSON());
    const e = err as { statusCode?: number; message?: string };
    const status = e.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply.status(status).send({
      error: {
        code: status === 404 ? 'not_found' : status === 413 ? 'too_large' : status < 500 ? 'bad_request' : 'internal',
        message: status >= 500 ? 'Erreur interne du serveur.' : (e.message ?? 'Requête invalide.'),
      },
    });
  });

  await registerLibraryRoutes(app, ctx);
  await registerSessionRoutes(app, ctx, { allowedOrigins: config.allowedOrigins });
  await registerWebRoutes(app, ctx);

  return { app, ctx };
}

async function main() {
  const { app, ctx } = await createServer();
  await ctx.library.start();
  await ctx.outputs.start();
  await ctx.session.start();
  await app.listen({ port: ctx.config.port, host: ctx.config.host });
  app.log.info(`Eundem ${ctx.config.version} prêt sur ${ctx.config.publicUrl} (données : ${ctx.config.dataDir})`);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    app.log.info(`${signal} reçu, arrêt propre…`);
    try {
      await ctx.session.stop();
      await ctx.outputs.stop();
      await ctx.library.stop();
      await app.close();
    } finally {
      ctx.db.close();
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

// Lancement direct (pas lors d'un import par les tests).
const entry = process.argv[1] ?? '';
if (/index\.(ts|mjs|js)$/.test(entry) && !process.env.VITEST) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
