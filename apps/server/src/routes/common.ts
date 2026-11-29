import type { FastifyRequest } from 'fastify';
import type { AppContext } from '../context.js';
import type { Library } from '../library/core.js';

export interface RouteDeps {
  ctx: AppContext;
  lib: Library;
}

/** Profil désigné par l'en-tête X-Eundem-Profile (null si absent ou inconnu). */
export function profileIdOf(deps: RouteDeps, req: FastifyRequest): string | null {
  return deps.ctx.auth.profileFrom(req)?.id ?? null;
}

export type Params = Record<string, unknown>;
export type QueryParams = Record<string, unknown>;
