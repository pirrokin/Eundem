import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import { HEADER_ADMIN, HEADER_PROFILE, PROTOCOL_VERSION } from '@eundem/shared';
import { kvGet } from '../../src/db/kv.js';
import { isEundemError } from '../../src/errors.js';
import type { CastTiming } from '../../src/outputs/cast/driver.js';
import type { OutputManager } from '../../src/outputs/manager.js';
import type { PersistedSession } from '../../src/session/engine.js';
import {
  createOutputService,
  createSessionService,
  registerSessionRoutes,
  type GatewayOptions,
  type OutputManagerOptions,
  type SessionServiceOptions,
} from '../../src/session/index.js';
import { FakeCastDevice } from './fake-cast-device.js';
import { ADMIN_TOKEN, FakeLibrary, actor, makeTrack, profile, testContext, waitUntil } from './helpers.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Msg = any;

class Client {
  readonly messages: Msg[] = [];
  private cursor = 0;
  private constructor(readonly ws: WebSocket) {
    ws.addEventListener('message', (ev) => this.messages.push(JSON.parse(String(ev.data))));
  }

  static async connect(port: number): Promise<Client> {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/api/ws`);
    const c = new Client(ws);
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', () => reject(new Error('connexion WS impossible')), { once: true });
    });
    return c;
  }

  send(msg: unknown): void {
    this.ws.send(JSON.stringify(msg));
  }

  hello(over: Record<string, unknown> = {}): void {
    this.send({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      deviceId: 'dev',
      profileId: null,
      deviceName: 'Appareil',
      platform: 'windows',
      app: 'desktop',
      appVersion: '0.1.0',
      adminToken: null,
      ...over,
    });
  }

  /** Prochain message (après le dernier consommé) qui satisfait `pred`. */
  async take(pred: (m: Msg) => boolean, what = 'message', timeoutMs = 3000): Promise<Msg> {
    let found = -1;
    await waitUntil(
      () => {
        for (let i = this.cursor; i < this.messages.length; i++) {
          if (pred(this.messages[i])) {
            found = i;
            return true;
          }
        }
        return false;
      },
      timeoutMs,
      what,
    );
    this.cursor = found + 1;
    return this.messages[found];
  }

  /** Index (absolu) du premier message satisfaisant `pred`. */
  async indexOf(pred: (m: Msg) => boolean, what = 'message'): Promise<number> {
    await waitUntil(() => this.messages.some(pred), 3000, what);
    return this.messages.findIndex(pred);
  }

  last(pred: (m: Msg) => boolean): Msg {
    return [...this.messages].reverse().find(pred);
  }

  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.addEventListener('close', () => resolve(), { once: true });
      this.ws.close();
    });
  }
}

/** Statut HTTP de la demande de mise à niveau WebSocket (101 = acceptée), avec l'Origin et le Host donnés. */
function upgradeStatus(port: number, origin: string | undefined, host?: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      'sec-websocket-key': randomBytes(16).toString('base64'),
    };
    if (origin !== undefined) headers.origin = origin;
    if (host) headers.host = host;
    const req = http.request({ host: '127.0.0.1', port, path: '/api/ws', headers, agent: false });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

const lea = profile('p-lea', 'Léa', true);
const max = profile('p-max', 'Max');

interface Server {
  app: FastifyInstance;
  ctx: ReturnType<typeof testContext>;
  lib: FakeLibrary;
  port: number;
  close(): Promise<void>;
}

async function startServer(
  opts: { outputs?: OutputManagerOptions; session?: SessionServiceOptions; gateway?: GatewayOptions } = {},
): Promise<Server> {
  const lib = new FakeLibrary(Array.from({ length: 10 }, (_, i) => makeTrack(`t${i + 1}`)));
  const ctx = testContext({ library: lib, profiles: [lea, max] });
  const app = Fastify({ logger: false });
  ctx.outputs = createOutputService(ctx, { probeIntervalMs: 0, ...opts.outputs });
  ctx.session = createSessionService(ctx, { leaveGraceMs: 0, persistDebounceMs: 20, errorSkipDelayMs: 50, ...opts.session });
  await app.register(websocket, { options: { maxPayload: 1024 * 1024 } });
  app.setErrorHandler((err: unknown, _req, reply) => {
    if (isEundemError(err)) return reply.status(err.status).send(err.toJSON());
    const e = err as { statusCode?: number; message?: string };
    return reply.status(e.statusCode ?? 500).send({ error: { code: 'internal', message: e.message ?? 'Erreur' } });
  });
  await registerSessionRoutes(app, ctx, opts.gateway);
  await ctx.outputs.start();
  await ctx.session.start();
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as AddressInfo).port;
  return {
    app,
    ctx,
    lib,
    port,
    async close() {
      await ctx.session.stop();
      await ctx.outputs.stop();
      await app.close();
    },
  };
}

describe('passerelle WebSocket /api/ws', () => {
  let srv: Server;
  const clients: Client[] = [];
  const connect = async () => {
    const c = await Client.connect(srv.port);
    clients.push(c);
    return c;
  };

  beforeEach(async () => {
    srv = await startServer();
  });

  afterEach(async () => {
    for (const c of clients.splice(0)) await c.close();
    await srv.close();
  });

  it('hello → welcome, ping → pong, messages invalides → error sans couper la connexion', async () => {
    const a = await connect();
    a.send({ t: 'cmd', id: 'x', cmd: { type: 'play' } });
    expect((await a.take((m) => m.t === 'error', 'erreur avant hello')).message).toMatch(/hello/);

    a.hello({ deviceId: 'dev-a', profileId: 'p-lea', deviceName: 'PC de Léa' });
    const w = await a.take((m) => m.t === 'welcome', 'welcome');
    expect(w).toMatchObject({
      protocol: PROTOCOL_VERSION,
      serverVersion: '0.0.0-test',
      profile: { id: 'p-lea', name: 'Léa' },
      devices: [],
      libraryStats: { tracks: 10 },
    });
    expect(typeof w.clientId).toBe('string');
    expect(typeof w.serverTime).toBe('number');
    expect(w.session.listeners).toEqual([
      expect.objectContaining({ clientId: w.clientId, deviceName: 'PC de Léa', platform: 'windows', isOutput: false, profile: expect.objectContaining({ id: 'p-lea' }) }),
    ]);
    // « Léa a rejoint le Salon » arrive une seule fois : diffusé juste après le welcome, pas dedans en plus.
    const joined = await a.take((m) => m.t === 'event' && m.event.type === 'joined', 'événement « a rejoint »');
    expect(joined.event.text).toBe('Léa a rejoint le Salon');
    expect(w.events.map((e: Msg) => e.id)).not.toContain(joined.event.id);

    a.send({ t: 'ping', id: 7, clientTime: 123 });
    const pong = await a.take((m) => m.t === 'pong', 'pong');
    expect(pong).toMatchObject({ id: 7, clientTime: 123 });
    expect(typeof pong.serverTime).toBe('number');

    a.ws.send('pas du json');
    expect(await a.take((m) => m.t === 'error', 'erreur JSON')).toMatchObject({ code: 'bad_request' });
    a.send({ t: 'inconnu' });
    expect(await a.take((m) => m.t === 'error', 'erreur type')).toMatchObject({ code: 'bad_request' });
    a.send({ t: 'hello', protocol: 1 });
    expect(await a.take((m) => m.t === 'error', 'hello invalide')).toMatchObject({ code: 'bad_request' });
    a.send({ t: 'ping', id: 8, clientTime: 1 });
    expect(await a.take((m) => m.t === 'pong', 'pong 2')).toMatchObject({ id: 8 });
  });

  it('cmd → ack (avant la diffusion de l’état) puis session diffusée à tous ; erreurs dans l’ack', async () => {
    const a = await connect();
    const b = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    b.hello({ deviceId: 'dev-b', profileId: 'p-max' });
    await a.take((m) => m.t === 'welcome');
    await b.take((m) => m.t === 'welcome');

    a.send({ t: 'cmd', id: 'c1', cmd: { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' } });
    const ackIdx = await a.indexOf((m) => m.t === 'ack' && m.id === 'c1', 'ack');
    const sessIdx = await a.indexOf((m) => m.t === 'session' && m.state.current?.track.id === 't1', 'session');
    expect(a.messages[ackIdx]).toEqual({ t: 'ack', id: 'c1', ok: true });
    expect(ackIdx).toBeLessThan(sessIdx);
    const seen = await b.take((m) => m.t === 'session' && m.state.current?.track.id === 't1', 'session chez B');
    expect(seen.state.queue.map((e: Msg) => e.track.id)).toEqual(['t2']);
    expect((await b.take((m) => m.t === 'event' && m.event.type === 'added', 'événement')).event.text).toBe('Léa a ajouté 2 morceaux');

    a.send({ t: 'cmd', id: 'c2', cmd: { type: 'enqueue', trackIds: ['inconnu'], position: 'last' } });
    expect(await a.take((m) => m.t === 'ack' && m.id === 'c2')).toMatchObject({ ok: false, error: { code: 'not_found' } });
    a.send({ t: 'cmd', id: 'c3', cmd: { type: 'volume', volume: 7 } });
    expect(await a.take((m) => m.t === 'ack' && m.id === 'c3')).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    // Champ « cmd » qui n'est pas un objet : l'id est valide, donc un ack (d'erreur) — jamais un simple « error ».
    a.send({ t: 'cmd', id: 'c3b', cmd: 'play' });
    expect(await a.take((m) => m.t === 'ack' && m.id === 'c3b')).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    b.send({ t: 'cmd', id: 'c4', cmd: { type: 'clear' } });
    expect(await b.take((m) => m.t === 'ack' && m.id === 'c4')).toMatchObject({
      ok: false,
      error: { code: 'forbidden', message: 'Seuls les admins peuvent vider la file.' },
    });
    // Jeton admin présenté dans hello → droits admin.
    const adm = await connect();
    adm.hello({ deviceId: 'dev-adm', profileId: 'p-lea', adminToken: ADMIN_TOKEN });
    await adm.take((m) => m.t === 'welcome');
    adm.send({ t: 'cmd', id: 'c5', cmd: { type: 'clear' } });
    expect(await adm.take((m) => m.t === 'ack' && m.id === 'c5')).toMatchObject({ ok: true });
  });

  it('sortie client : register, sync (URL relative), status, ended avec startedNext, perte puis retour < 60 s', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    a.send({ t: 'cmd', id: 'q', cmd: { type: 'enqueue', trackIds: ['t1', 't2', 't3'], position: 'last' } });
    await a.take((m) => m.t === 'ack' && m.id === 'q');

    const spk = await connect();
    spk.hello({ deviceId: 'pc-salon', deviceName: 'PC du salon' });
    await spk.take((m) => m.t === 'welcome');
    spk.send({ t: 'output.register', name: 'Hisense (PC du salon)', supportsVolume: true });
    const devs = await a.take((m) => m.t === 'devices' && m.devices.some((d: Msg) => d.id === 'client:pc-salon'), 'devices');
    expect(devs.devices[0]).toMatchObject({ id: 'client:pc-salon', kind: 'client', name: 'Hisense (PC du salon)', online: true, platform: 'windows', supportsVolume: true });

    a.send({ t: 'cmd', id: 'o', cmd: { type: 'output', outputId: 'client:pc-salon' } });
    await a.take((m) => m.t === 'ack' && m.id === 'o' && m.ok);
    const ready = await a.take((m) => m.t === 'session' && m.state.outputState === 'ready', 'sortie prête');
    expect(ready.state.outputId).toBe('client:pc-salon');
    expect(ready.state.listeners.find((l: Msg) => l.deviceName === 'PC du salon').isOutput).toBe(true);
    await spk.take((m) => m.t === 'output.sync', 'sync');
    await new Promise((r) => setTimeout(r, 50));
    const sync = spk.last((m) => m.t === 'output.sync');
    const e1 = ready.state.current.id;
    expect(sync).toMatchObject({ entryId: e1, url: '/api/tracks/t1/stream', playing: true, next: { url: '/api/tracks/t2/stream' } });
    expect(sync.track.id).toBe('t1');

    const status = (state: string, positionMs: number) =>
      spk.send({ t: 'output.status', seq: sync.seq, entryId: e1, state, positionMs, durationMs: 200_000, volume: 1, muted: false, error: null });
    status('buffering', 500);
    await a.take((m) => m.t === 'session' && m.state.playback.status === 'buffering', 'buffering');
    status('playing', 1000);
    await a.take((m) => m.t === 'session' && m.state.playback.status === 'playing', 'playing');

    const nextId = sync.next.entryId;
    spk.send({ t: 'output.ended', seq: sync.seq, entryId: e1, startedNext: nextId });
    const sync2 = await spk.take((m) => m.t === 'output.sync' && m.entryId === nextId, 'sync suivant');
    expect(sync2).toMatchObject({ url: '/api/tracks/t2/stream', seekSeq: sync.seekSeq, playing: true, next: { url: '/api/tracks/t3/stream' } });
    const s2 = await a.take((m) => m.t === 'session' && m.state.current?.id === nextId, 'session suivante');
    expect(s2.state.history[0].track.id).toBe('t1');
    expect(srv.lib.plays).toEqual([{ trackId: 't1', profileId: 'p-lea', source: 'session', context: null }]);

    // Perte de la sortie active → hors ligne + pause ; retour du même appareil < 60 s → reprise.
    await spk.close();
    const lost = await a.take((m) => m.t === 'session' && m.state.outputState === 'offline', 'offline');
    expect(lost.state.playback.status).toBe('paused');
    expect((await a.take((m) => m.t === 'event' && m.event.type === 'outputLost')).event.text).toBe(
      "L'enceinte « Hisense (PC du salon) » est déconnectée",
    );
    const spk2 = await connect();
    spk2.hello({ deviceId: 'pc-salon', deviceName: 'PC du salon' });
    await spk2.take((m) => m.t === 'welcome');
    spk2.send({ t: 'output.register', name: 'Hisense (PC du salon)', supportsVolume: true });
    const back = await a.take((m) => m.t === 'session' && m.state.outputState === 'ready', 'retour');
    expect(back.state.playback.status).toBe('playing');
    expect((await a.take((m) => m.t === 'event' && m.event.type === 'outputBack')).event.text).toBe(
      "L'enceinte « Hisense (PC du salon) » est de retour",
    );
    await spk2.take((m) => m.t === 'output.sync' && m.playing === true && m.entryId === nextId, 'sync de reprise');
  });

  it('agent enceinte : id agent:<deviceId>, URL absolue sur l’adresse utilisée par l’agent', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    const agent = await connect();
    agent.hello({ deviceId: 'rpi', deviceName: 'Raspberry du salon', platform: 'agent', app: 'agent' });
    await agent.take((m) => m.t === 'welcome');
    agent.send({ t: 'output.register', name: 'Raspberry du salon', supportsVolume: true });
    await a.take((m) => m.t === 'devices' && m.devices.some((d: Msg) => d.id === 'agent:rpi'));
    a.send({ t: 'cmd', id: 'o', cmd: { type: 'output', outputId: 'agent:rpi' } });
    a.send({ t: 'cmd', id: 'q', cmd: { type: 'enqueue', trackIds: ['t4'], position: 'last' } });
    const sync = await agent.take((m) => m.t === 'output.sync' && m.entryId !== null, 'sync agent');
    expect(sync.url).toBe(`http://127.0.0.1:${srv.port}/api/tracks/t4/stream`);
    // Une sortie libérée reçoit une pause.
    a.send({ t: 'cmd', id: 'o2', cmd: { type: 'output', outputId: null } });
    await agent.take((m) => m.t === 'output.sync' && m.playing === false, 'pause de libération');
  });

  it('présence, réactions limitées et relais du bus', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    const b = await connect();
    b.hello({ deviceId: 'dev-b', profileId: 'p-max' });
    await b.take((m) => m.t === 'welcome');
    const withTwo = await a.take((m) => m.t === 'session' && m.state.listeners.length === 2, 'deux auditeurs');
    expect(withTwo.state.listeners.map((l: Msg) => l.profile?.name).sort()).toEqual(['Léa', 'Max']);
    const joined = a.messages[await a.indexOf((m) => m.t === 'event' && m.event.type === 'joined' && m.event.actor?.id === 'p-max')];
    expect(joined.event.text).toBe('Max a rejoint le Salon');

    b.send({ t: 'react', emoji: '🔥' });
    b.send({ t: 'react', emoji: '😂' }); // trop tôt : ignorée
    expect(await a.take((m) => m.t === 'reaction', 'réaction')).toMatchObject({ emoji: '🔥', profile: { id: 'p-max' } });
    expect((await a.take((m) => m.t === 'event' && m.event.type === 'reaction')).event.text).toBe('Max a réagi 🔥');
    await new Promise((r) => setTimeout(r, 100));
    expect(a.messages.filter((m) => m.t === 'reaction')).toHaveLength(1);
    b.send({ t: 'react', emoji: 'trop long !' });
    expect(await b.take((m) => m.t === 'error', 'réaction invalide')).toMatchObject({ code: 'bad_request' });

    srv.ctx.bus.emit('library.changed', { reason: 'scan', stats: srv.lib.stats() });
    expect(await a.take((m) => m.t === 'library.changed')).toMatchObject({ reason: 'scan', stats: { tracks: 10 } });
    srv.ctx.bus.emit('favorites.changed', { profileId: 'p-max', trackId: 't1', favorite: true });
    expect(await a.take((m) => m.t === 'favorites.changed')).toMatchObject({ profileId: 'p-max', trackId: 't1', favorite: true });

    await b.close();
    expect((await a.take((m) => m.t === 'event' && m.event.type === 'left')).event.text).toBe('Max a quitté le Salon');
  });

  it('REST de repli : GET /api/session, POST /api/session/command, GET /api/session/events, /api/devices', async () => {
    const inject = srv.app.inject.bind(srv.app);
    let res = await inject({
      method: 'POST',
      url: '/api/session/command',
      headers: { [HEADER_PROFILE]: 'p-max' },
      payload: { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    res = await inject({ method: 'GET', url: '/api/session' });
    expect(res.json()).toMatchObject({ current: { track: { id: 't1' }, addedBy: { id: 'p-max' } }, queue: [{ track: { id: 't2' } }] });

    res = await inject({ method: 'POST', url: '/api/session/command', payload: { type: 'nimporte' } });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'bad_request' } });
    res = await inject({ method: 'POST', url: '/api/session/command', payload: { type: 'clear' } });
    expect(res.statusCode).toBe(403);
    res = await inject({ method: 'POST', url: '/api/session/command', headers: { [HEADER_ADMIN]: ADMIN_TOKEN }, payload: { type: 'clear' } });
    expect(res.statusCode).toBe(200);

    res = await inject({ method: 'GET', url: '/api/session/events' });
    expect(res.json().map((e: Msg) => e.text)).toEqual(['Max a ajouté 2 morceaux', "Quelqu'un a vidé la file"]);
    res = await inject({ method: 'GET', url: '/api/devices' });
    expect(res.json()).toEqual([]);
    res = await inject({ method: 'DELETE', url: '/api/devices/cast:abc' });
    expect(res.statusCode).toBe(401);
    res = await inject({ method: 'POST', url: '/api/devices/cast', payload: {} });
    expect(res.statusCode).toBe(400);
  });

  it('Origin : un site tiers ne peut ni ouvrir le WebSocket ni poster de commande ; même hôte, file://, localhost et sans Origin acceptés', async () => {
    expect(await upgradeStatus(srv.port, 'http://site-hostile.example')).toBe(403);
    expect(await upgradeStatus(srv.port, 'null')).toBe(403); // iframe sandbox / page opaque
    expect(await upgradeStatus(srv.port, 'http://eundem.lab', `127.0.0.1:${srv.port}`)).toBe(403);
    expect(await upgradeStatus(srv.port, undefined)).toBe(101); // agent Node
    expect(await upgradeStatus(srv.port, 'file://')).toBe(101); // appli Windows installée
    expect(await upgradeStatus(srv.port, 'http://localhost:5173')).toBe(101); // développement
    expect(await upgradeStatus(srv.port, 'http://eundem.lab', 'eundem.lab')).toBe(101); // version web, même hôte
    expect(await upgradeStatus(srv.port, 'http://192.168.1.67:4747', 'autre-nom:4747')).toBe(101); // URL publique

    const post = (origin?: string) =>
      srv.app.inject({
        method: 'POST',
        url: '/api/session/command',
        headers: origin ? { origin } : {},
        payload: { type: 'enqueue', trackIds: ['t1'], position: 'last' },
      });
    const refused = await post('http://site-hostile.example');
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'forbidden' } });
    expect(srv.ctx.session.getState().current).toBeNull();
    expect((await post()).statusCode).toBe(200); // appli Windows (fetch depuis file:// : pas d'Origin), scripts
    const scan = await srv.app.inject({ method: 'POST', url: '/api/devices/scan', headers: { origin: 'https://site-hostile.example' } });
    expect(scan.statusCode).toBe(403);
  });

  it('arrêt du serveur : connexions WebSocket fermées, commandes refusées (unavailable), état intact', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    await srv.ctx.session.command(actor(null), { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' });
    const current = srv.ctx.session.getState().current!.id;
    const closed = new Promise<number>((resolve) => a.ws.addEventListener('close', (ev) => resolve(ev.code), { once: true }));
    await srv.ctx.session.stop();
    expect(await closed).toBe(1001);
    await expect(srv.ctx.session.command(actor(null), { type: 'next' })).rejects.toMatchObject({ code: 'unavailable' });
    const res = await srv.app.inject({ method: 'POST', url: '/api/session/command', payload: { type: 'next' } });
    expect(res.statusCode).toBe(503);
    expect(srv.ctx.session.getState().current?.id).toBe(current);
  });

  it('sortie client qui signale un morceau illisible → passé automatiquement après un court délai, avec un événement', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    const spk = await connect();
    spk.hello({ deviceId: 'pc-salon', deviceName: 'PC du salon' });
    await spk.take((m) => m.t === 'welcome');
    spk.send({ t: 'output.register', name: 'Hisense (PC du salon)', supportsVolume: true });
    await a.take((m) => m.t === 'devices' && m.devices.some((d: Msg) => d.id === 'client:pc-salon'));
    a.send({ t: 'cmd', id: 'q', cmd: { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' } });
    a.send({ t: 'cmd', id: 'o', cmd: { type: 'output', outputId: 'client:pc-salon' } });
    await a.take((m) => m.t === 'ack' && m.id === 'o' && m.ok);
    await spk.take((m) => m.t === 'output.sync' && m.entryId !== null && m.track.id === 't1', 'sync t1');
    await new Promise((r) => setTimeout(r, 50)); // la sortie devient « prête » : un 2e sync suit (seq plus récent)
    const sync = spk.last((m) => m.t === 'output.sync');
    spk.send({
      t: 'output.status',
      seq: sync.seq,
      entryId: sync.entryId,
      state: 'error',
      positionMs: 0,
      durationMs: 0,
      volume: 1,
      muted: false,
      error: 'Format non pris en charge (.wma).',
    });
    const shown = await a.take((m) => m.t === 'session' && m.state.playback.status === 'error', 'erreur affichée');
    expect(shown.state.playback.error).toBe('Format non pris en charge (.wma).');
    await a.take((m) => m.t === 'session' && m.state.current?.track.id === 't2', 'passé au suivant');
    expect((await a.take((m) => m.t === 'event' && m.event.type === 'skipped')).event.text).toBe('« Titre t1 » illisible, passé');
    await spk.take((m) => m.t === 'output.sync' && m.track?.id === 't2', 'sync t2');
  });

  it('pistes supprimées de la bibliothèque (bus « tracks.removed ») : retirées de la file, morceau en cours passé, diffusé', async () => {
    const a = await connect();
    a.hello({ deviceId: 'dev-a', profileId: 'p-lea' });
    await a.take((m) => m.t === 'welcome');
    a.send({ t: 'cmd', id: 'q', cmd: { type: 'enqueue', trackIds: ['t1', 't2', 't3'], position: 'last' } });
    await a.take((m) => m.t === 'ack' && m.id === 'q');
    srv.ctx.bus.emit('tracks.removed', { trackIds: ['t1', 't3'] });
    const s = await a.take((m) => m.t === 'session' && m.state.current?.track.id === 't2', 'Salon mis à jour');
    expect(s.state.queue).toEqual([]);
    const texts: string[] = [];
    texts.push((await a.take((m) => m.t === 'event' && m.event.type === 'removed')).event.text);
    texts.push((await a.take((m) => m.t === 'event' && m.event.type === 'removed')).event.text);
    expect(texts).toEqual([
      '« Titre t1 » a disparu de la bibliothèque',
      '« Titre t3 » a été retiré de la file (supprimé de la bibliothèque)',
    ]);
    expect(srv.ctx.session.getState().history).toEqual([]);
  });

  it('persistance : kv[session.state] écrit (anti-rebond) et reprise en pause au redémarrage', async () => {
    await srv.ctx.session.command({ profile: null, isAdmin: false, clientId: null }, { type: 'enqueue', trackIds: ['t3', 't4'], position: 'last' });
    await waitUntil(() => (kvGet<PersistedSession>(srv.ctx.db, 'session.state')?.queue.length ?? 0) === 1, 2000, 'persistance');
    const saved = kvGet<PersistedSession>(srv.ctx.db, 'session.state')!;
    expect(saved.current?.track.id).toBe('t3');

    // « Redémarrage » : nouveaux services sur la même base.
    const ctx2 = testContext({ library: srv.lib, profiles: [lea, max], db: srv.ctx.db });
    ctx2.outputs = createOutputService(ctx2, { probeIntervalMs: 0 });
    ctx2.session = createSessionService(ctx2, { leaveGraceMs: 0 });
    await ctx2.session.start();
    const s = ctx2.session.getState();
    expect(s.current?.track.id).toBe('t3');
    expect(s.queue.map((e) => e.track.id)).toEqual(['t4']);
    expect(s.playback.status).toBe('paused');
    await ctx2.session.stop();
    await ctx2.outputs.stop();
  });
});

/* ------------------------------------------------- devices.report par WebSocket */

const FAST: Partial<CastTiming> = {
  connectTimeoutMs: 1000,
  heartbeatMs: 100,
  deadAfterMs: 2000,
  requestTimeoutMs: 1000,
  backoffMs: [50, 50, 50],
  releaseCloseMs: 50,
  externalGraceMs: 150,
  volumeEchoMs: 150,
  pollMs: 200,
  launchTimeoutMs: 2000,
  resyncMinIntervalMs: 100,
};

describe('passerelle WebSocket : enceintes Cast signalées par les clients (devices.report)', () => {
  it('débit limité par connexion (le plus récent l’emporte) ; identifiant invalide ignoré ; enceinte active jamais re-pointée', async () => {
    const fake = new FakeCastDevice();
    await fake.start();
    const srv = await startServer({
      outputs: {
        castTiming: FAST,
        discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, allowLoopback: true },
      },
      gateway: { reportIntervalMs: 300 },
    });
    const client = await Client.connect(srv.port);
    try {
      const outputs = srv.ctx.outputs as OutputManager;
      const dev = await outputs.addCast('127.0.0.1');
      await srv.ctx.session.command(actor(lea), { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' });
      await srv.ctx.session.command(actor(lea), { type: 'output', outputId: dev.id });
      await waitUntil(() => srv.ctx.session.getState().playback.status === 'playing', 3000, 'lecture sur la Cast');

      const seen: unknown[] = [];
      const original = outputs.reportCastDevices.bind(outputs);
      outputs.reportCastDevices = (list) => {
        seen.push(list);
        return original(list);
      };
      client.hello({ deviceId: 'dev-a', profileId: 'p-max' });
      await client.take((m) => m.t === 'welcome');
      const uuid = '12345678-90ab-cdef-1234-567890abcdef';
      // 1) même enceinte, autre adresse et autre nom : refusé (active et connectée) ;
      client.send({ t: 'devices.report', devices: [{ uuid, name: 'Piratée', host: '10.255.255.1', port: 8009, model: null }] });
      // 2) puis 3) dans la foulée : seul le plus récent sera traité, à la fin de l'intervalle.
      client.send({ t: 'devices.report', devices: [{ uuid: 'JBL-Link-Music-x', name: 'Doublon', host: '127.0.0.1', port: fake.port, model: null }] });
      client.send({ t: 'devices.report', devices: [{ uuid: 'deadbeef00000001', name: 'Faux', host: '127.0.0.1', port: fake.port, model: null }] });
      await waitUntil(() => seen.length === 2, 2000, 'deux rapports traités');
      await new Promise((r) => setTimeout(r, 400));
      expect(seen).toHaveLength(2);
      expect((seen[1] as Array<{ name: string }>)[0]!.name).toBe('Faux');

      const d = outputs.castDriver(dev.id)!;
      expect(d.info).toMatchObject({ host: '127.0.0.1', port: fake.port, name: 'Enceinte Test' });
      expect(outputs.list()).toHaveLength(1);
      expect(kvGet<Array<{ host: string }>>(srv.ctx.db, 'outputs.cast')?.map((x) => x.host)).toEqual(['127.0.0.1']);
      expect(srv.ctx.session.getState()).toMatchObject({ outputState: 'ready', playback: { status: 'playing' } });
      expect(fake.media?.playerState).toBe('PLAYING');
    } finally {
      await client.close();
      await srv.close();
      await fake.close();
    }
  });
});
