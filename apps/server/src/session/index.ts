/**
 * Point d'entrée du module « session » (À IMPLÉMENTER — voir docs/ARCHITECTURE.md §4).
 * Les signatures ci-dessous sont le contrat utilisé par src/index.ts : ne pas les changer.
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext, OutputService, SessionService } from '../context.js';

export function createOutputService(_ctx: AppContext): OutputService {
  throw new Error('createOutputService : non implémenté');
}

export function createSessionService(_ctx: AppContext): SessionService {
  throw new Error('createSessionService : non implémenté');
}

/** /api/session*, /api/devices*, et la passerelle WebSocket /api/ws. */
export async function registerSessionRoutes(_app: FastifyInstance, _ctx: AppContext): Promise<void> {
  throw new Error('registerSessionRoutes : non implémenté');
}
