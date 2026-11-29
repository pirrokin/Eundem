/**
 * Flux audio (Range / HEAD) et pochettes redimensionnées — sans authentification, CORS « * »
 * (lecture Web Audio cross-origin depuis l'appli et l'enceinte Cast).
 */
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { notFound, unavailable } from '../errors.js';
import { preferredCoverFormat, snapCoverSize } from '../library/covers.js';
import { TimeoutError, withTimeout } from '../library/fsutil.js';
import { etagMatches, parseRange, weakEtag } from '../library/media.js';
import { paramId, type Query } from '../library/validate.js';
import type { RouteDeps } from './common.js';

function corsHeaders(reply: FastifyReply): void {
  reply.header('access-control-allow-origin', '*');
  reply.header('access-control-expose-headers', 'Content-Range, Accept-Ranges, Content-Length, ETag');
  reply.header('cross-origin-resource-policy', 'cross-origin');
}

export function registerMediaRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { lib } = deps;
  const trackNotFound = () => notFound('Morceau introuvable.');
  const coverNotFound = () => notFound('Pochette introuvable.');

  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/tracks/:id/stream',
    handler: async (req, reply) => {
      corsHeaders(reply);
      const file = await lib.trackFile(paramId(req.params, 'id', trackNotFound));
      const st = await withTimeout(stat(file.absPath), lib.zones.fsTimeoutMs).catch((err: unknown) => {
        if (err instanceof TimeoutError) lib.zones.noteTimeout(file.zone);
        return null;
      });
      if (!st?.isFile()) throw unavailable('Le fichier de ce morceau est introuvable ou inaccessible.');
      const size = st.size;
      const etag = weakEtag(size, st.mtimeMs);
      reply.header('accept-ranges', 'bytes');
      reply.header('content-type', file.mime);
      reply.header('cache-control', 'no-cache');
      reply.header('etag', etag);
      reply.header('last-modified', st.mtime.toUTCString());

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const ifRange = req.headers['if-range'];
      const rangeAllowed = !ifRange || ifRange === etag || ifRange === st.mtime.toUTCString();
      if (!rangeHeader && etagMatches(req.headers['if-none-match'], etag)) {
        return reply.code(304).send();
      }
      const range = rangeAllowed ? parseRange(rangeHeader, size) : null;
      if (range === 'unsatisfiable') {
        reply.header('content-range', `bytes */${size}`);
        return reply.code(416).send();
      }
      const start = range ? range.start : 0;
      const end = range ? range.end : size - 1;
      if (range) {
        reply.code(206);
        reply.header('content-range', `bytes ${start}-${end}/${size}`);
      }
      reply.header('content-length', String(size === 0 ? 0 : end - start + 1));
      if (req.method === 'HEAD' || size === 0) return reply.send();
      return reply.send(createReadStream(file.absPath, { start, end }));
    },
  });

  app.route({
    method: ['GET', 'HEAD'],
    url: '/api/covers/:id',
    handler: async (req, reply) => {
      corsHeaders(reply);
      const id = paramId(req.params, 'id', coverNotFound);
      const size = snapCoverSize((req.query as Query).size);
      const format = preferredCoverFormat(req.headers.accept);
      const variant = await lib.covers.variant(id, size, format);
      if (!variant) throw coverNotFound();
      const etag = `"${id}-${size}-${format}"`;
      reply.header('content-type', variant.mime);
      reply.header('cache-control', 'public, max-age=31536000, immutable');
      reply.header('vary', 'Accept');
      reply.header('etag', etag);
      if (etagMatches(req.headers['if-none-match'], etag)) return reply.code(304).send();
      reply.header('content-length', String(variant.size));
      if (req.method === 'HEAD') return reply.send();
      return reply.send(createReadStream(variant.path));
    },
  });
}
