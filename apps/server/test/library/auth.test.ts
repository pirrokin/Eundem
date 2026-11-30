import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AdminUnlockResult, Profile, ServerInfo, ServerSettings } from '@eundem/shared';
import { kvGet } from '../../src/db/kv.js';
import { ADMIN_PIN_KEY, ADMIN_TOKENS_KEY } from '../../src/library/auth.js';
import { PROFILE_PALETTE } from '../../src/library/profiles.js';
import { SETTINGS_KEY } from '../../src/library/settings.js';
import sharp from 'sharp';
import { createTestServer, multipartPayload, removeDir, tempDir, testConfig, type TestServer } from './helpers.js';

describe('profils, PIN et jetons admin', () => {
  let dir: string;
  let server: TestServer;

  beforeEach(async () => {
    dir = await tempDir('auth');
    server = await createTestServer(testConfig(dir));
  });
  afterEach(async () => {
    await server.close();
    await removeDir(dir);
  });

  const inject = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
    server.app.inject({ method, url, payload: payload as Record<string, unknown> | undefined, headers });

  const setup = async (pin: string | null = '1234') => {
    const res = await inject('POST', '/api/setup', { profile: { name: 'Kinam', emoji: '🎧' }, pin });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as { profile: Profile; admin: AdminUnlockResult };
  };

  it('première configuration : admin créé, PIN haché, jeton haché', async () => {
    let info = (await inject('GET', '/api/info')).json() as ServerInfo;
    expect(info).toMatchObject({ needsSetup: true, adminPinSet: false, protocol: 1, version: '0.0.0-test', name: 'Eundem' });
    expect(info.desktop).toEqual({ latestVersion: null, downloadUrl: null });

    expect((await inject('POST', '/api/profiles', { name: 'Trop tôt' })).statusCode).toBe(409);
    expect((await inject('POST', '/api/setup', { profile: { name: 'Kinam' }, pin: '12' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/setup', { pin: null })).statusCode).toBe(400);

    const { profile, admin } = await setup();
    expect(profile).toMatchObject({ name: 'Kinam', isAdmin: true, emoji: '🎧', color: PROFILE_PALETTE[0] });
    expect(admin.token.length).toBeGreaterThanOrEqual(40);
    expect(admin.expiresAt - Date.now()).toBeGreaterThan(29 * 24 * 3600 * 1000);
    expect((await inject('POST', '/api/setup', { profile: { name: 'Bis' }, pin: null })).statusCode).toBe(409);

    info = (await inject('GET', '/api/info')).json() as ServerInfo;
    expect(info).toMatchObject({ needsSetup: false, adminPinSet: true });

    const tokens = kvGet<Array<{ hash: string; profileId: string }>>(server.ctx.db, ADMIN_TOKENS_KEY)!;
    expect(JSON.stringify(tokens)).not.toContain(admin.token);
    expect(tokens[0]!.hash).toBe(createHash('sha256').update(admin.token).digest('hex'));
    const pin = kvGet<Record<string, unknown>>(server.ctx.db, ADMIN_PIN_KEY)!;
    expect(pin.algo).toBe('scrypt');
    expect(JSON.stringify(pin)).not.toContain('1234');
    expect(server.ctx.auth.isAdminToken(admin.token)).toBe(true);
    expect(server.ctx.auth.isAdminToken('x'.repeat(43))).toBe(false);
    expect(server.eventsOf('profiles.changed').length).toBeGreaterThan(0);
  });

  it('déverrouillage : PIN requis, profil admin requis, limité à 5 tentatives par minute', async () => {
    const { profile } = await setup('2468');
    const lea = (await inject('POST', '/api/profiles', { name: 'Léa' })).json() as Profile;
    expect(lea.isAdmin).toBe(false);
    expect(lea.color).toBe(PROFILE_PALETTE[1]);

    expect((await inject('POST', '/api/admin/unlock', { profileId: profile.id })).statusCode).toBe(400);
    const wrong = await inject('POST', '/api/admin/unlock', { profileId: profile.id, pin: '0000' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toEqual({ error: { code: 'forbidden', message: 'PIN incorrect.' } });
    expect((await inject('POST', '/api/admin/unlock', { profileId: lea.id, pin: '2468' })).statusCode).toBe(403);
    const ok = await inject('POST', '/api/admin/unlock', { profileId: profile.id, pin: '2468' });
    expect(ok.statusCode).toBe(200);
    expect(server.ctx.auth.isAdminToken((ok.json() as AdminUnlockResult).token)).toBe(true);
    expect((await inject('POST', '/api/admin/unlock', { profileId: 'inconnu', pin: '2468' })).statusCode).toBe(404);
    // 5 tentatives consommées : la 6e est refusée.
    const limited = await inject('POST', '/api/admin/unlock', { profileId: profile.id, pin: '2468' });
    expect(limited.statusCode).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect((limited.json() as { error: { message: string } }).error.message).toMatch(/Trop de tentatives/);
  });

  it('jetons : expiration, révocation au changement de PIN, perte des droits admin', async () => {
    const { profile, admin } = await setup('1234');
    const other = server.ctx.auth.unlock(profile.id, '1234');
    expect(server.ctx.auth.isAdminToken(other.token)).toBe(true);

    // Changer le PIN révoque les autres jetons, garde celui de l'admin qui agit.
    const h = { 'x-eundem-admin': admin.token };
    expect((await inject('PUT', '/api/admin/pin', { pin: '12a4' }, h)).statusCode).toBe(400);
    expect((await inject('PUT', '/api/admin/pin', { pin: '98765' }, h)).statusCode).toBe(200);
    expect(server.ctx.auth.isAdminToken(admin.token)).toBe(true);
    expect(server.ctx.auth.isAdminToken(other.token)).toBe(false);
    expect((await inject('PUT', '/api/admin/pin', { pin: '1111' })).statusCode).toBe(401);

    // Retirer le PIN : déverrouillage sans PIN.
    expect((await inject('PUT', '/api/admin/pin', { pin: null }, h)).statusCode).toBe(200);
    expect(server.ctx.auth.hasPin()).toBe(false);
    const noPin = server.ctx.auth.unlock(profile.id);
    expect(server.ctx.auth.isAdminToken(noPin.token)).toBe(true);

    // Jeton expiré.
    const tokens = kvGet<Array<{ expiresAt: number }>>(server.ctx.db, ADMIN_TOKENS_KEY)!;
    expect(tokens.length).toBeGreaterThan(0);
    const auth2 = await (async () => {
      server.ctx.db
        .prepare("UPDATE kv SET value = json_replace(value, '$[0].expiresAt', 1) WHERE key = ?")
        .run(ADMIN_TOKENS_KEY);
      const { createAuthService } = await import('../../src/library/auth.js');
      return createAuthService(server.ctx);
    })();
    const first = kvGet<Array<{ hash: string }>>(server.ctx.db, ADMIN_TOKENS_KEY)![0]!;
    const firstToken = [admin.token, noPin.token].find((t) => createHash('sha256').update(t).digest('hex') === first.hash)!;
    expect(auth2.isAdminToken(firstToken)).toBe(false);

    // Un admin rétrogradé perd ses jetons.
    const lea = (await inject('POST', '/api/profiles', { name: 'Léa' })).json() as Profile;
    await inject('PATCH', `/api/profiles/${lea.id}`, { isAdmin: true }, h);
    const leaToken = server.ctx.auth.unlock(lea.id).token;
    expect(server.ctx.auth.isAdminToken(leaToken)).toBe(true);
    await inject('PATCH', `/api/profiles/${lea.id}`, { isAdmin: false }, h);
    expect(server.ctx.auth.isAdminToken(leaToken)).toBe(false);
    // Révoqué, pas suspendu : une nouvelle promotion ne fait pas revivre l'ancien jeton (appareil qu'on voulait retirer).
    await inject('PATCH', `/api/profiles/${lea.id}`, { isAdmin: true }, h);
    expect(server.ctx.auth.isAdminToken(leaToken)).toBe(false);
    const fresh = server.ctx.auth.unlock(lea.id).token;
    expect(server.ctx.auth.isAdminToken(fresh)).toBe(true);
    const leaHash = createHash('sha256').update(fresh).digest('hex');
    expect(kvGet<Array<{ hash: string }>>(server.ctx.db, ADMIN_TOKENS_KEY)!.some((t) => t.hash === leaHash)).toBe(true);

    // Profil supprimé : ses jetons disparaissent du stockage.
    expect((await inject('DELETE', `/api/profiles/${lea.id}`, undefined, h)).statusCode).toBe(200);
    expect(server.ctx.auth.isAdminToken(fresh)).toBe(false);
    const stored = kvGet<Array<{ hash: string; profileId: string }>>(server.ctx.db, ADMIN_TOKENS_KEY)!;
    expect(stored.some((t) => t.profileId === lea.id)).toBe(false);
    expect(server.ctx.auth.isAdminToken(admin.token)).toBe(true);
  });

  it('profil personnalisé : statut, photo envoyée puis retirée, gardée par le ménage des pochettes', async () => {
    const first = await inject('POST', '/api/setup', { profile: { name: 'Kinam', tagline: 'Hôte du salon' }, pin: null });
    const { profile, admin } = first.json() as { profile: Profile; admin: AdminUnlockResult };
    expect(profile.tagline).toBe('Hôte du salon');
    const lea = (await inject('POST', '/api/profiles', { name: 'Léa', tagline: '  En boucle  sur la synthwave ' })).json() as Profile;
    expect(lea).toMatchObject({ tagline: 'En boucle sur la synthwave', avatarId: null });
    expect((await inject('PATCH', `/api/profiles/${lea.id}`, { tagline: 'x'.repeat(61) }, { 'x-eundem-profile': lea.id })).statusCode).toBe(400);
    expect((await inject('PATCH', `/api/profiles/${lea.id}`, { avatarId: 'abc' }, { 'x-eundem-profile': lea.id })).statusCode).toBe(400);

    const png = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#cc3366' } }).png().toBuffer();
    const send = (id: string, data: Buffer, headers: Record<string, string>) => {
      const { payload, headers: mh } = multipartPayload([{ name: 'file', filename: 'moi.png', type: 'image/png', data }]);
      return server.app.inject({ method: 'POST', url: `/api/profiles/${id}/avatar`, payload, headers: { ...mh, ...headers } });
    };
    // Profil d'autrui : admin requis.
    expect((await send(profile.id, png, { 'x-eundem-profile': lea.id })).statusCode).toBe(401);
    expect((await send(lea.id, Buffer.from('pas une image'), { 'x-eundem-profile': lea.id })).statusCode).toBe(400);
    const huge = await send(lea.id, Buffer.alloc(8 * 1024 * 1024 + 10), { 'x-eundem-profile': lea.id });
    expect(huge.statusCode).toBe(413);
    expect(huge.body).toContain('Image trop lourde');
    const res = await send(lea.id, png, { 'x-eundem-profile': lea.id });
    expect(res.statusCode, res.body).toBe(200);
    const withPhoto = res.json() as Profile;
    expect(withPhoto.avatarId).toMatch(/\S+/);
    expect((await inject('GET', `/api/covers/${withPhoto.avatarId}?size=64`)).statusCode).toBe(200);
    expect(await server.lib.covers.cleanupOrphans(Date.now() + 365 * 24 * 3600 * 1000)).toBe(0);
    expect((await send(lea.id, png, { 'x-eundem-admin': admin.token })).statusCode).toBe(200);

    const removed = (await inject('PATCH', `/api/profiles/${lea.id}`, { avatarId: null }, { 'x-eundem-profile': lea.id })).json() as Profile;
    expect(removed.avatarId).toBeNull();
    expect(removed.tagline).toBe('En boucle sur la synthwave');
  });

  it('profils : permissions, unicité, dernier admin protégé', async () => {
    const { profile, admin } = await setup(null);
    const h = { 'x-eundem-admin': admin.token };
    const lea = (await inject('POST', '/api/profiles', { name: 'Léa', color: '#ABCDEF' })).json() as Profile;
    expect(lea.color).toBe('#abcdef');
    expect((await inject('POST', '/api/profiles', { name: '  léa ' })).statusCode).toBe(409);
    expect((await inject('POST', '/api/profiles', { name: '' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/profiles', { name: 'Zoé', color: 'rouge' })).statusCode).toBe(400);
    expect((await inject('POST', '/api/profiles', { name: 'Zoé', emoji: 'a b' })).statusCode).toBe(400);

    // Son propre profil : sans admin ; celui d'autrui ou isAdmin : admin requis.
    const self = await inject('PATCH', `/api/profiles/${lea.id}`, { name: 'Léa B.', emoji: '🌙' }, { 'x-eundem-profile': lea.id });
    expect(self.statusCode).toBe(200);
    expect((self.json() as Profile).name).toBe('Léa B.');
    expect((await inject('PATCH', `/api/profiles/${profile.id}`, { name: 'Pirate' }, { 'x-eundem-profile': lea.id })).statusCode).toBe(401);
    expect((await inject('PATCH', `/api/profiles/${lea.id}`, { isAdmin: true }, { 'x-eundem-profile': lea.id })).statusCode).toBe(401);
    expect((await inject('PATCH', `/api/profiles/${profile.id}`, { isAdmin: false }, h)).statusCode).toBe(409);

    expect((await inject('DELETE', `/api/profiles/${lea.id}`)).statusCode).toBe(401);
    expect((await inject('DELETE', `/api/profiles/${profile.id}`, undefined, h)).statusCode).toBe(409);
    expect((await inject('DELETE', `/api/profiles/${lea.id}`, undefined, h)).statusCode).toBe(200);
    expect((await inject('DELETE', `/api/profiles/${lea.id}`, undefined, h)).statusCode).toBe(404);
    const list = (await inject('GET', '/api/profiles')).json() as Profile[];
    expect(list.map((p) => p.name)).toEqual(['Kinam']);
  });

  it('réglages : lecture libre, modification admin, validation, kv à jour', async () => {
    const { admin } = await setup(null);
    const h = { 'x-eundem-admin': admin.token };
    const initial = (await inject('GET', '/api/settings')).json() as ServerSettings;
    expect(initial).toEqual({
      serverName: 'Eundem',
      publicUrl: 'http://127.0.0.1:4747',
      scanIntervalMinutes: 10,
      uploadsRequireAdmin: false,
      maxUploadMb: 1024,
    });
    expect((await inject('PATCH', '/api/settings', { serverName: 'Salon' })).statusCode).toBe(401);
    expect((await inject('PATCH', '/api/settings', { scanIntervalMinutes: -1 }, h)).statusCode).toBe(400);
    expect((await inject('PATCH', '/api/settings', { publicUrl: 'ftp://x' }, h)).statusCode).toBe(400);
    expect((await inject('PATCH', '/api/settings', { inconnu: 1 }, h)).statusCode).toBe(400);
    const res = await inject('PATCH', '/api/settings', { serverName: ' Le Salon ', publicUrl: 'http://192.168.1.67:4747/', maxUploadMb: 200 }, h);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ serverName: 'Le Salon', publicUrl: 'http://192.168.1.67:4747', maxUploadMb: 200 });
    expect(kvGet<ServerSettings>(server.ctx.db, SETTINGS_KEY)).toMatchObject({ publicUrl: 'http://192.168.1.67:4747', scanIntervalMinutes: 10 });
    const info = (await inject('GET', '/api/info')).json() as ServerInfo;
    expect(info).toMatchObject({ name: 'Le Salon', publicUrl: 'http://192.168.1.67:4747' });
    // URL publique vide : retour à la valeur de la configuration.
    await inject('PATCH', '/api/settings', { publicUrl: '' }, h);
    expect(kvGet<ServerSettings>(server.ctx.db, SETTINGS_KEY)?.publicUrl).toBe('http://127.0.0.1:4747');
  });
});
