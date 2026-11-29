/**
 * Point d'entrée du module « session » (docs/ARCHITECTURE.md §4) : le Salon, la passerelle WebSocket et les sorties.
 * Les signatures ci-dessous sont le contrat utilisé par src/index.ts (le second paramètre, facultatif, sert aux tests).
 */
import type { FastifyInstance } from 'fastify';
import type { AppContext, OutputService, SessionService } from '../context.js';
import { OutputManager, type OutputManagerOptions } from '../outputs/manager.js';
import { Gateway, type GatewayOptions } from '../ws/gateway.js';
import { parseOriginList } from '../ws/origin.js';
import { registerRoutes } from './routes.js';
import { SessionRuntime, type SessionServiceOptions } from './service.js';

export type { OutputManagerOptions, SessionServiceOptions, GatewayOptions };
export { OutputManager, SessionRuntime, Gateway };

const managers = new WeakMap<AppContext, OutputManager>();
const runtimes = new WeakMap<AppContext, SessionRuntime>();
const gateways = new WeakMap<AppContext, Gateway>();

export function createOutputService(ctx: AppContext, options?: OutputManagerOptions): OutputService {
  const manager = new OutputManager(ctx, options);
  managers.set(ctx, manager);
  return manager;
}

export function createSessionService(ctx: AppContext, options?: SessionServiceOptions): SessionService {
  const outputs = managers.get(ctx) ?? (ctx.outputs instanceof OutputManager ? ctx.outputs : null);
  if (!outputs) throw new Error('createSessionService : appeler createOutputService(ctx) avant.');
  const runtime = new SessionRuntime(ctx, outputs, options);
  runtimes.set(ctx, runtime);
  return runtime;
}

/** /api/session*, /api/devices*, et la passerelle WebSocket /api/ws. */
export async function registerSessionRoutes(app: FastifyInstance, ctx: AppContext, options?: GatewayOptions): Promise<void> {
  const outputs = managers.get(ctx) ?? (ctx.outputs instanceof OutputManager ? ctx.outputs : null);
  const runtime = runtimes.get(ctx) ?? (ctx.session instanceof SessionRuntime ? ctx.session : null);
  if (!outputs || !runtime) {
    throw new Error('registerSessionRoutes : créer les services (createOutputService, createSessionService) avant.');
  }
  const gateway = new Gateway(ctx, runtime, outputs, {
    ...options,
    allowedOrigins: options?.allowedOrigins ?? parseOriginList(process.env.EUNDEM_ALLOWED_ORIGINS),
  });
  gateways.set(ctx, gateway);
  app.addHook('onClose', async () => gateway.close());
  await registerRoutes(app, ctx, runtime, outputs, gateway);
}

/** Accès interne (tests, diagnostic). */
export function sessionInternals(ctx: AppContext): {
  outputs: OutputManager | undefined;
  runtime: SessionRuntime | undefined;
  gateway: Gateway | undefined;
} {
  return { outputs: managers.get(ctx), runtime: runtimes.get(ctx), gateway: gateways.get(ctx) };
}
