/**
 * Playlists (/api/playlists*). Permissions : propriétaire ou admin ; contenu modifiable par tous si collaborative.
 */
import type { FastifyInstance } from 'fastify';
import { notFound } from '../errors.js';
import { paramId } from '../library/validate.js';
import { profileIdOf, type RouteDeps } from './common.js';

export function registerPlaylistRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, lib } = deps;
  const playlistNotFound = () => notFound('Playlist introuvable.');
  const idOf = (params: unknown) => paramId(params, 'id', playlistNotFound);

  app.get('/api/playlists', async () => lib.playlists.list());

  app.post('/api/playlists', async (req) => lib.playlists.create(req.body, ctx.auth.actorFrom(req)));

  app.get('/api/playlists/:id', async (req) => lib.playlists.detail(idOf(req.params), profileIdOf(deps, req)));

  app.patch('/api/playlists/:id', async (req) => lib.playlists.update(idOf(req.params), req.body, ctx.auth.actorFrom(req)));

  app.delete('/api/playlists/:id', async (req) => {
    lib.playlists.remove(idOf(req.params), ctx.auth.actorFrom(req));
    return { ok: true as const };
  });

  app.post('/api/playlists/:id/entries', async (req) => lib.playlists.addEntries(idOf(req.params), req.body, ctx.auth.actorFrom(req)));

  app.delete('/api/playlists/:id/entries', async (req) =>
    lib.playlists.removeEntries(idOf(req.params), req.body, ctx.auth.actorFrom(req)),
  );

  app.post('/api/playlists/:id/entries/move', async (req) =>
    lib.playlists.moveEntry(idOf(req.params), req.body, ctx.auth.actorFrom(req)),
  );
}
