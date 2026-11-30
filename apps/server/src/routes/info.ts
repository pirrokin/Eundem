/**
 * /api/info, /api/setup (première configuration), /api/settings.
 */
import type { FastifyInstance } from 'fastify';
import { PROTOCOL_VERSION, type FirstSetupBody, type ServerInfo } from '@eundem/shared';
import { transaction } from '../db/database.js';
import { badRequest, conflict } from '../errors.js';
import { isValidPin } from '../library/auth.js';
import { downloadUrlFor, readLatestRelease } from '../library/info.js';
import { bodyObject } from '../library/validate.js';
import type { RouteDeps } from './common.js';

export function registerInfoRoutes(app: FastifyInstance, deps: RouteDeps): void {
  const { ctx, lib } = deps;

  app.get('/api/info', async (): Promise<ServerInfo> => {
    const settings = lib.settings.get();
    const zones = lib.zones.rows().filter((z) => z.enabled === 1);
    const release = readLatestRelease(ctx.config.updatesDir);
    return {
      name: settings.serverName,
      version: ctx.config.version,
      protocol: PROTOCOL_VERSION,
      serverTime: Date.now(),
      publicUrl: settings.publicUrl,
      needsSetup: ctx.profiles.count() === 0,
      adminPinSet: ctx.auth.hasPin(),
      features: { cast: true, upload: zones.length > 0, lyrics: true },
      desktop: { latestVersion: release?.version ?? null, downloadUrl: release ? downloadUrlFor(release) : null },
      accessHints: [...new Set(zones.map((z) => z.access_hint).filter((h): h is string => !!h))],
    };
  });

  app.post('/api/setup', async (req) => {
    const o = bodyObject(req.body) as Partial<Record<keyof FirstSetupBody, unknown>>;
    if (!o.profile || typeof o.profile !== 'object' || Array.isArray(o.profile)) throw badRequest('Le champ « profile » est requis.');
    const pin = o.pin === undefined || o.pin === null || o.pin === '' ? null : o.pin;
    if (pin !== null && !isValidPin(pin)) throw badRequest('Le PIN doit comporter de 4 à 8 chiffres.');
    if (ctx.profiles.count() > 0) throw conflict('La configuration initiale a déjà été faite.');
    const body = o.profile as Record<string, unknown>;
    // Section critique synchrone : deux assistants lancés en même temps ne créent pas deux admins.
    const profile = transaction(ctx.db, () => {
      const created = ctx.profiles.create({
        name: body.name as string,
        color: body.color as string | undefined,
        emoji: body.emoji as string | null | undefined,
        tagline: body.tagline as string | null | undefined,
        isAdmin: true,
      });
      if (pin) ctx.auth.setPin(pin);
      return created;
    });
    const admin = ctx.auth.unlock(profile.id, pin ?? undefined);
    return { profile, admin };
  });

  app.get('/api/settings', async () => lib.settings.get());

  app.patch('/api/settings', async (req) => {
    ctx.auth.requireAdmin(req);
    return lib.settings.patch(req.body);
  });
}
