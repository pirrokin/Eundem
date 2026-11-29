/**
 * POST /api/upload (multipart : champ « zoneId » facultatif puis un ou plusieurs fichiers « file »).
 */
import type { FastifyInstance } from 'fastify';
import { handleUpload } from '../library/upload.js';
import type { RouteDeps } from './common.js';

export function registerUploadRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, lib } = deps;

  app.post('/api/upload', async (req) => {
    // Zones ayant reçu au moins un fichier, alimenté au fil de l'eau : même si l'envoi est interrompu ensuite,
    // les clients sont prévenus et le scan de rattrapage est planifié.
    const touched = new Set<string>();
    try {
      const { results } = await handleUpload(
        req,
        {
          db: ctx.db,
          log: req.log,
          auth: ctx.auth,
          zones: lib.zones,
          indexer: lib.indexer,
          covers: lib.covers,
          settings: lib.settings,
          lock: lib.uploadLock,
        },
        touched,
      );
      return { results };
    } finally {
      if (touched.size > 0) {
        lib.emitLibraryChanged('upload');
        for (const zoneId of touched) lib.scheduleZoneScan(zoneId);
      }
    }
  });
}
