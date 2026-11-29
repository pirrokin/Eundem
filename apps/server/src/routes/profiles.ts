/**
 * Profils et administration (/api/profiles*, /api/admin/*).
 */
import type { FastifyInstance } from 'fastify';
import type { UpdateProfileBody } from '@eundem/shared';
import { badRequest, conflict, notFound } from '../errors.js';
import type { AuthServiceImpl } from '../library/auth.js';
import { createRateLimiter } from '../library/ratelimit.js';
import { bodyObject, paramId, requiredString } from '../library/validate.js';
import type { RouteDeps } from './common.js';

export const UNLOCK_ATTEMPTS_PER_MINUTE = 5;

export function registerProfileRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx } = deps;
  const auth = ctx.auth as AuthServiceImpl;
  // Clé = adresse de la connexion TCP (non falsifiable, contrairement à X-Forwarded-For).
  const unlockLimiter = createRateLimiter({ windowMs: 60_000, max: UNLOCK_ATTEMPTS_PER_MINUTE });
  const profileNotFound = () => notFound('Profil introuvable.');

  app.get('/api/profiles', async () => ctx.profiles.list());

  app.post('/api/profiles', async (req) => {
    if (ctx.profiles.count() === 0) throw conflict("Termine d'abord la configuration initiale (premier profil administrateur).");
    const o = bodyObject(req.body);
    return ctx.profiles.create({
      name: o.name as string,
      color: o.color as string | undefined,
      emoji: o.emoji as string | null | undefined,
    });
  });

  app.patch('/api/profiles/:id', async (req) => {
    const id = paramId(req.params, 'id', profileNotFound);
    const o = bodyObject(req.body);
    const self = ctx.auth.profileFrom(req);
    if (o.isAdmin !== undefined || self?.id !== id) ctx.auth.requireAdmin(req);
    const patch: UpdateProfileBody = {};
    if (o.name !== undefined) patch.name = o.name as string;
    if (o.color !== undefined) patch.color = o.color as string;
    if (o.emoji !== undefined) patch.emoji = o.emoji as string | null;
    if (o.isAdmin !== undefined) patch.isAdmin = o.isAdmin as boolean;
    return ctx.profiles.update(id, patch);
  });

  app.delete('/api/profiles/:id', async (req) => {
    ctx.auth.requireAdmin(req);
    ctx.profiles.remove(paramId(req.params, 'id', profileNotFound));
    return { ok: true as const };
  });

  app.post('/api/admin/unlock', async (req, reply) => {
    const key = req.socket.remoteAddress ?? req.ip;
    const wait = unlockLimiter.hit(key);
    if (wait > 0) {
      const seconds = Math.ceil(wait / 1000);
      return reply
        .code(429)
        .header('retry-after', String(seconds))
        .send({ error: { code: 'forbidden', message: `Trop de tentatives : réessaie dans ${seconds} s.` } });
    }
    const o = bodyObject(req.body);
    const profileId = requiredString(o, 'profileId', { max: 64 });
    const pin = typeof o.pin === 'string' ? o.pin : undefined;
    return auth.unlock(profileId, pin);
  });

  app.put('/api/admin/pin', async (req) => {
    ctx.auth.requireAdmin(req);
    const o = bodyObject(req.body);
    if (!('pin' in o)) throw badRequest('Le champ « pin » est requis (null pour retirer le PIN).');
    const pin = o.pin === null || o.pin === '' ? null : (o.pin as string);
    auth.setPin(pin, auth.adminTokenFrom(req));
    return { ok: true as const };
  });
}
