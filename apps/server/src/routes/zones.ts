/**
 * Zones de stockage, scans et explorateur de dossiers (/api/zones*, /api/library/scan, /api/fs/browse).
 */
import type { FastifyInstance } from 'fastify';
import { conflict, notFound } from '../errors.js';
import { browse } from '../library/browse.js';
import { bodyObject, optionalBoolean, paramId, queryPath, type Query } from '../library/validate.js';
import type { RouteDeps } from './common.js';

export function registerZoneRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, lib } = deps;
  const zoneNotFound = () => notFound('Zone introuvable.');

  app.get('/api/zones', async () => lib.zones.list());

  app.post('/api/zones', async (req) => {
    ctx.auth.requireAdmin(req);
    const row = await lib.zones.create(req.body);
    lib.emitLibraryChanged('zones');
    lib.scanner.request({ zoneId: row.id });
    return lib.zones.toZone(row);
  });

  app.patch('/api/zones/:id', async (req) => {
    ctx.auth.requireAdmin(req);
    const { row, pathChanged, enabledChanged, markerRewritten } = await lib.zones.update(
      paramId(req.params, 'id', zoneNotFound),
      req.body,
    );
    lib.emitLibraryChanged('zones');
    // Scan automatique (plafonné) : un changement de dossier complet se confirme ensuite par un scan explicite.
    if ((pathChanged || enabledChanged || markerRewritten) && row.enabled === 1) lib.scanner.request({ zoneId: row.id });
    return lib.zones.toZone(row);
  });

  app.delete('/api/zones/:id', async (req) => {
    ctx.auth.requireAdmin(req);
    await lib.removeZone(paramId(req.params, 'id', zoneNotFound));
    return { ok: true as const };
  });

  // Scans demandés explicitement : ils confirment les suppressions au-delà du plafond sur les zones vérifiées.
  app.post('/api/zones/:id/scan', async (req) => {
    const zone = lib.zones.require(paramId(req.params, 'id', zoneNotFound));
    if (zone.enabled !== 1) throw conflict('Cette zone est désactivée : active-la pour la scanner.');
    const full = optionalBoolean(bodyObject(req.body), 'full') ?? false;
    return lib.scanner.request({ zoneId: zone.id, full, confirm: true });
  });

  app.post('/api/library/scan', async (req) => {
    const full = optionalBoolean(bodyObject(req.body), 'full') ?? false;
    return lib.scanner.request({ full, confirm: true });
  });

  app.get('/api/library/scan', async () => lib.scanner.getStatus());

  app.get('/api/fs/browse', async (req) => {
    ctx.auth.requireAdmin(req);
    const requested = queryPath(req.query as Query, 'path', 4096);
    const roots = [...ctx.config.browseRoots, ...lib.zones.rows().map((z) => z.path)];
    return browse(requested, roots);
  });
}
