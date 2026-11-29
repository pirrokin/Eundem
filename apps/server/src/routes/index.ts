/**
 * Routes REST du module « library » (tout /api sauf /api/session*, /api/devices*, /api/ws).
 */
import type { FastifyInstance } from 'fastify';
import { registerActivityRoutes } from './activity.js';
import { registerCatalogRoutes } from './catalog.js';
import type { RouteDeps } from './common.js';
import { registerInfoRoutes } from './info.js';
import { registerMediaRoutes } from './media.js';
import { registerPlaylistRoutes } from './playlists.js';
import { registerProfileRoutes } from './profiles.js';
import { registerUploadRoutes } from './upload.js';
import { registerZoneRoutes } from './zones.js';

export type { RouteDeps } from './common.js';

export function registerApiRoutes(app: FastifyInstance, deps: RouteDeps): void {
  registerInfoRoutes(app, deps);
  registerProfileRoutes(app, deps);
  registerCatalogRoutes(app, deps);
  registerMediaRoutes(app, deps);
  registerPlaylistRoutes(app, deps);
  registerActivityRoutes(app, deps);
  registerZoneRoutes(app, deps);
  registerUploadRoutes(app, deps);
}
