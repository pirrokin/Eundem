/**
 * Catalogue : statistiques, accueil, recherche, pistes, albums, artistes, genres, paroles.
 */
import type { FastifyInstance } from 'fastify';
import type { TrackSort } from '@eundem/shared';
import { notFound } from '../errors.js';
import { DEFAULT_PAGE, MAX_PAGE } from '../library/catalog.js';
import { homeFeed } from '../library/home.js';
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT, search } from '../library/search.js';
import { paramId, queryBool, queryEnum, queryId, queryInt, queryString, type Query } from '../library/validate.js';
import { profileIdOf, type RouteDeps } from './common.js';

const TRACK_SORTS: readonly TrackSort[] = ['title', 'artist', 'album', 'added', 'duration', 'plays', 'year'];
const ORDERS = ['asc', 'desc'] as const;

export function registerCatalogRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, lib } = deps;
  const trackNotFound = () => notFound('Morceau introuvable.');
  const albumNotFound = () => notFound('Album introuvable.');
  const artistNotFound = () => notFound('Artiste introuvable.');

  app.get('/api/library/stats', async () => lib.stats());

  app.get('/api/home', async (req) => homeFeed(lib.catalog, lib.activity, profileIdOf(deps, req)));

  app.get('/api/search', async (req) => {
    const q = req.query as Query;
    const text = queryString(q, 'q', 200) ?? '';
    const limit = queryInt(q, 'limit', DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT);
    return search(lib.catalog, lib.playlists, text, limit, profileIdOf(deps, req));
  });

  app.get('/api/tracks', async (req) => {
    const q = req.query as Query;
    return lib.catalog.listTracks({
      sort: queryEnum(q, 'sort', TRACK_SORTS),
      order: queryEnum(q, 'order', ORDERS),
      offset: queryInt(q, 'offset', 0, 0, 1_000_000),
      limit: queryInt(q, 'limit', DEFAULT_PAGE, 1, MAX_PAGE),
      artistId: queryId(q, 'artistId'),
      albumId: queryId(q, 'albumId'),
      genre: queryString(q, 'genre', 100),
      favorites: queryBool(q, 'favorites'),
      q: queryString(q, 'q', 200),
      profileId: profileIdOf(deps, req),
    });
  });

  app.get('/api/tracks/:id', async (req) => {
    const track = lib.catalog.getTrack(paramId(req.params, 'id', trackNotFound), profileIdOf(deps, req));
    if (!track) throw trackNotFound();
    return track;
  });

  app.get('/api/tracks/:id/lyrics', async (req) => lib.lyrics(paramId(req.params, 'id', trackNotFound)));

  app.delete('/api/tracks/:id', async (req) => {
    ctx.auth.requireAdmin(req);
    await lib.deleteTrack(paramId(req.params, 'id', trackNotFound));
    return { ok: true as const };
  });

  app.get('/api/albums', async (req) => {
    const q = req.query as Query;
    return lib.catalog.listAlbums({
      sort: queryEnum(q, 'sort', ['added', 'title', 'artist', 'year'] as const),
      order: queryEnum(q, 'order', ORDERS),
      offset: queryInt(q, 'offset', 0, 0, 1_000_000),
      limit: queryInt(q, 'limit', DEFAULT_PAGE, 1, MAX_PAGE),
      genre: queryString(q, 'genre', 100),
      artistId: queryId(q, 'artistId'),
    });
  });

  app.get('/api/albums/:id', async (req) => {
    const album = lib.catalog.getAlbumDetail(paramId(req.params, 'id', albumNotFound), profileIdOf(deps, req));
    if (!album) throw albumNotFound();
    return album;
  });

  app.get('/api/artists', async (req) => {
    const q = req.query as Query;
    return lib.catalog.listArtists({
      sort: queryEnum(q, 'sort', ['name', 'tracks', 'added'] as const),
      offset: queryInt(q, 'offset', 0, 0, 1_000_000),
      limit: queryInt(q, 'limit', DEFAULT_PAGE, 1, MAX_PAGE),
    });
  });

  app.get('/api/artists/:id', async (req) => {
    const artist = lib.catalog.getArtistDetail(paramId(req.params, 'id', artistNotFound), profileIdOf(deps, req));
    if (!artist) throw artistNotFound();
    return artist;
  });

  app.get('/api/genres', async () => lib.catalog.genres());
}
