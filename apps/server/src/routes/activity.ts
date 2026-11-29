/**
 * Favoris (/api/favorites*) et écoutes locales (/api/plays).
 */
import type { FastifyInstance } from 'fastify';
import { notFound } from '../errors.js';
import { sanitizeContext } from '../library/activity.js';
import { bodyObject, paramId, requiredId } from '../library/validate.js';
import { profileIdOf, type RouteDeps } from './common.js';

export function registerActivityRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { lib } = deps;
  const trackNotFound = () => notFound('Morceau introuvable.');

  app.get('/api/favorites', async (req) => lib.activity.favorites(profileIdOf(deps, req)));

  app.put('/api/favorites/:trackId', async (req) => {
    lib.activity.setFavorite(profileIdOf(deps, req), paramId(req.params, 'trackId', trackNotFound), true);
    return { ok: true as const };
  });

  app.delete('/api/favorites/:trackId', async (req) => {
    lib.activity.setFavorite(profileIdOf(deps, req), paramId(req.params, 'trackId', trackNotFound), false);
    return { ok: true as const };
  });

  app.post('/api/plays', async (req) => {
    const o = bodyObject(req.body);
    const trackId = requiredId(o, 'trackId');
    const recorded = lib.activity.recordPlay({
      trackId,
      profileId: profileIdOf(deps, req),
      source: 'local',
      context: sanitizeContext(o.context),
    });
    if (!recorded) throw trackNotFound();
    return { ok: true as const };
  });
}
