/**
 * Point d'entrée du module « library » (voir docs/ARCHITECTURE.md §3).
 * Les signatures ci-dessous sont le contrat utilisé par src/index.ts : ne pas les changer.
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext, AuthService, LibraryService, ProfileService } from '../context.js';
import { registerApiRoutes } from '../routes/index.js';
import { registerWebUi } from '../routes/web.js';
import { createAuthService as createAuth } from './auth.js';
import { createLibrary, getLibrary } from './core.js';
import { createProfileService as createProfiles } from './profiles.js';

export function createProfileService(ctx: AppContext): ProfileService {
  return createProfiles(ctx);
}

export function createAuthService(ctx: AppContext): AuthService {
  return createAuth(ctx);
}

export function createLibraryService(ctx: AppContext): LibraryService {
  return createLibrary(ctx);
}

/** Toutes les routes REST hors /api/session*, /api/devices*, /api/ws. */
export async function registerLibraryRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  registerApiRoutes(app, { ctx, lib: getLibrary(ctx) });
}

/** Sert l'interface web (config.webDir) sur « / » et les mises à jour de l'appli sur « /updates/ ». */
export async function registerWebRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  await registerWebUi(app, ctx);
}
