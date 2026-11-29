/**
 * Point d'entrée du module « library » (À IMPLÉMENTER — voir docs/ARCHITECTURE.md §3).
 * Les signatures ci-dessous sont le contrat utilisé par src/index.ts : ne pas les changer.
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext, AuthService, LibraryService, ProfileService } from '../context.js';

export function createProfileService(_ctx: AppContext): ProfileService {
  throw new Error('createProfileService : non implémenté');
}

export function createAuthService(_ctx: AppContext): AuthService {
  throw new Error('createAuthService : non implémenté');
}

export function createLibraryService(_ctx: AppContext): LibraryService {
  throw new Error('createLibraryService : non implémenté');
}

/** Toutes les routes REST hors /api/session*, /api/devices*, /api/ws. */
export async function registerLibraryRoutes(_app: FastifyInstance, _ctx: AppContext): Promise<void> {
  throw new Error('registerLibraryRoutes : non implémenté');
}

/** Sert l'interface web (config.webDir) sur « / » et les mises à jour de l'appli sur « /updates/ ». */
export async function registerWebRoutes(_app: FastifyInstance, _ctx: AppContext): Promise<void> {
  throw new Error('registerWebRoutes : non implémenté');
}
