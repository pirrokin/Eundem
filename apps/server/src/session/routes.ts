/**
 * Routes REST du module session (/api/session*, /api/devices*) et point d'entrée WebSocket /api/ws.
 * Tout ce qui agit (WebSocket, commandes, gestion des enceintes) vérifie l'en-tête Origin (voir ws/origin.ts) :
 * le CORS du serveur est ouvert à toutes les origines pour les flux et pochettes, pas pour piloter le Salon.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { WS_PATH } from '@eundem/shared';
import type { AppContext } from '../context.js';
import { badRequest, forbidden } from '../errors.js';
import type { OutputManager } from '../outputs/manager.js';
import type { Gateway, WsSocket } from '../ws/gateway.js';
import type { SessionRuntime } from './service.js';
import { isObject, parseSessionCommand } from './validate.js';

export async function registerRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  runtime: SessionRuntime,
  outputs: OutputManager,
  gateway: Gateway,
): Promise<void> {
  const checkOrigin = async (req: FastifyRequest): Promise<void> => {
    if (!gateway.allowsOrigin(req.headers.origin, req.headers.host)) {
      throw forbidden('Origine non autorisée : ouvre Eundem depuis son adresse habituelle.');
    }
  };
  // Mise à niveau refusée : la socket est fermée juste après le 403 (@fastify/websocket), l'annoncer au client.
  const checkUpgradeOrigin = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (!gateway.allowsOrigin(req.headers.origin, req.headers.host)) reply.header('connection', 'close');
    await checkOrigin(req);
  };

  app.get('/api/session', async () => runtime.getState());

  app.post('/api/session/command', { preHandler: checkOrigin }, async (req) => {
    const cmd = parseSessionCommand(req.body);
    await runtime.command(ctx.auth.actorFrom(req), cmd);
    return { ok: true as const };
  });

  app.get('/api/session/events', async () => runtime.events());

  app.get('/api/devices', async () => outputs.list());

  app.post('/api/devices/scan', { preHandler: checkOrigin }, async () => outputs.scan());

  app.post('/api/devices/cast', { preHandler: checkOrigin }, async (req) => {
    const body = req.body;
    if (!isObject(body) || typeof body.host !== 'string' || !body.host.trim()) {
      throw badRequest("Indique l'adresse IP de l'enceinte (ex. 192.168.1.12).");
    }
    if (body.name !== undefined && (typeof body.name !== 'string' || body.name.length > 100)) {
      throw badRequest('Nom invalide.');
    }
    return outputs.addCast(body.host, typeof body.name === 'string' ? body.name : undefined);
  });

  app.delete<{ Params: { id: string } }>('/api/devices/:id', { preHandler: checkOrigin }, async (req) => {
    ctx.auth.requireAdmin(req);
    const id = req.params.id;
    outputs.assertRemovable(id);
    if (runtime.engine.activeOutputId === id) {
      const actor = ctx.auth.actorFrom(req);
      await runtime.command({ ...actor, isAdmin: true }, { type: 'output', outputId: null });
    }
    outputs.remove(id);
    return { ok: true as const };
  });

  // L'origine est vérifiée AVANT la mise à niveau : un site tiers reçoit un 403, jamais de WebSocket.
  app.get(WS_PATH, { websocket: true, preValidation: checkUpgradeOrigin }, (socket: WsSocket, req) => {
    gateway.handle(socket, req);
  });
}
