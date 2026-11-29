/**
 * Boucle complète : vrai client WebSocket (global de Node) + vrai contrôleur + vrai lecteur MpvPlayer,
 * contre un faux serveur Eundem (paquet « ws », règles de seq du vrai moteur) et un faux mpv (serveur JSON IPC).
 */
import { PROTOCOL_VERSION } from '@eundem/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeakerAgent } from '../src/app.js';
import { silentLogger } from '../src/log.js';
import { MpvPlayer, type MpvPlayerOptions } from '../src/mpv/player.js';
import { FakeEundemServer, makeSync, makeTrack } from './helpers/fake-eundem.js';
import { commandFlags, commandStart, commandUrl, FakeMpv, setProperty, type ReceivedCommand } from './helpers/fake-mpv.js';
import { sleep, uniqueIpcPath, waitUntil } from './helpers/util.js';

const DEVICE = 'raspberry-test-1';
const t1 = makeTrack('t1', 'Premier');
const t2 = makeTrack('t2', 'Second');
const next2 = { entryId: 'e2', track: t2, url: '/api/tracks/t2/stream' };

let mpv: FakeMpv;
let server: FakeEundemServer;
let agent: SpeakerAgent | null = null;

beforeEach(async () => {
  mpv = await FakeMpv.start();
  server = await FakeEundemServer.start();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await agent?.stop();
  agent = null;
  await server.close();
  await mpv.close();
});

function startAgent(playerOverrides: Partial<MpvPlayerOptions> = {}): SpeakerAgent {
  const player = new MpvPlayer({
    log: silentLogger,
    spawn: false,
    ipcPath: mpv.path,
    restartMinMs: 20,
    restartMaxMs: 50,
    endedWaitMs: 500,
    ...playerOverrides,
  });
  const a = new SpeakerAgent({
    serverUrl: server.url,
    name: 'Raspberry du salon',
    deviceId: DEVICE,
    log: silentLogger,
    player,
    connectionTimings: { reconnectMinMs: 20, reconnectMaxMs: 80, startupPingSpacingMs: 5, pingIntervalMs: 100 },
    controllerTimings: { statusIntervalMs: 50, loadRetryDelayMs: 50, commandRetryMinMs: 20, commandRetryMaxMs: 80 },
  });
  agent = a;
  a.start();
  return a;
}

const isReplace = (c: ReceivedCommand): boolean => c.name === 'loadfile' && commandFlags(c) === 'replace';
const isAppend = (c: ReceivedCommand): boolean => c.name === 'loadfile' && commandFlags(c) === 'append';

async function ready(a: SpeakerAgent): Promise<void> {
  await server.waitFor('output.register');
  await waitUntil(() => a.player.snapshot().available, { message: 'lecteur prêt' });
}

describe('agent enceinte — boucle complète', () => {
  it('hello → register → sync → status → ended (enchaînement sans rechargement)', async () => {
    const a = startAgent();
    const hello = await server.waitFor('hello');
    expect(hello).toEqual({
      t: 'hello',
      protocol: PROTOCOL_VERSION,
      deviceId: DEVICE,
      profileId: null,
      deviceName: 'Raspberry du salon',
      platform: 'agent',
      app: 'agent',
      appVersion: expect.any(String),
      adminToken: null,
    });
    const register = await server.waitFor('output.register');
    expect(register).toEqual({ t: 'output.register', name: 'Raspberry du salon', supportsVolume: true });
    await ready(a);

    server.send(
      makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now(), volume: 0.6, next: next2 }),
    );
    const load = await mpv.waitForCommand(isReplace);
    expect(commandUrl(load)).toBe(`${server.url}/api/tracks/t1/stream`);
    const append = await mpv.waitForCommand(isAppend);
    expect(commandUrl(append)).toBe(`${server.url}/api/tracks/t2/stream`);
    expect(mpv.props).toMatchObject({ volume: 60, pause: false });

    const status = await server.waitForAccepted('output.status', (m) => m.entryId === 'e1' && m.state === 'playing');
    expect(status).toMatchObject({ seq: 1, volume: 0.6, muted: false, error: null, durationMs: 180_000 });

    mpv.setProp('time-pos', 179.7);
    const from = server.received.length;
    mpv.finishCurrent();
    const ended = await server.waitForAccepted('output.ended', undefined, { from });
    expect(ended).toEqual({ t: 'output.ended', seq: 1, entryId: 'e1', startedNext: 'e2' });

    // Le serveur avance sur e2 : l'agent le joue déjà, aucun rechargement.
    const replaces = mpv.loads('replace').length;
    server.send(makeSync({ seq: 2, entryId: 'e2', track: t2, url: '/api/tracks/t2/stream', positionMs: 0, at: server.now(), volume: 0.6 }));
    const s2 = await server.waitForAccepted('output.status', (m) => m.seq === 2 && m.entryId === 'e2' && m.state === 'playing');
    expect(s2.positionMs).toBeLessThan(5000);
    expect(mpv.loads('replace')).toHaveLength(replaces);
    expect(server.messages('output.ended')).toHaveLength(1);
  });

  it("tient compte du décalage d'horloge (ping/pong) pour la position de départ", async () => {
    server.clockOffsetMs = 3_600_000;
    const a = startAgent();
    await ready(a);
    await waitUntil(() => server.messages('ping').length >= 3, { message: 'pings' });
    await sleep(30);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 20_000, at: server.now() - 10_000 }));
    const load = await mpv.waitForCommand(isReplace);
    const start = commandStart(load);
    expect(start).not.toBeNull();
    expect(Math.abs((start ?? 0) - 30)).toBeLessThan(1);
  });

  it("saut de l'heure système de l'agent (Pi sans horloge, NTP) : position de départ et connexion intactes", async () => {
    const a = startAgent();
    await ready(a);
    await waitUntil(() => server.messages('ping').length >= 3, { message: 'pings' });
    await sleep(30);
    // L'heure système avance de 3 jours d'un coup (le faux serveur, lui, garde la sienne).
    const jump = 3 * 86_400_000;
    const realNow = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + jump);
    server.clockOffsetMs -= jump;
    // Nouveau morceau aussitôt après le saut, avant toute nouvelle mesure de l'horloge.
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now() }));
    const load = await mpv.waitForCommand(isReplace);
    // Avant correction : chargé à 180 s (fin du morceau), d'où fin immédiate et file qui défile.
    expect(commandStart(load) ?? 0).toBeLessThan(1);
    await server.waitForAccepted('output.status', (m) => m.seq === 1 && m.state === 'playing');
    await sleep(350); // plusieurs pings : la détection de connexion morte ne doit pas se déclencher
    expect(server.connections).toBe(1);
  });

  it('applique pause, seek explicite et volume', async () => {
    const a = startAgent();
    await ready(a);
    const at = server.now();
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');
    server.send(makeSync({ seq: 2, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', playing: false, positionMs: 95_000, at: server.now(), seekSeq: 1, muted: true, volume: 0.25 }));
    await mpv.waitForCommand((c) => c.name === 'seek');
    const paused = await server.waitForAccepted('output.status', (m) => m.seq === 2 && m.state === 'paused');
    expect(paused).toMatchObject({ muted: true, volume: 0.25 });
    expect(Math.abs(paused.positionMs - 95_000)).toBeLessThan(200);
    expect(mpv.props).toMatchObject({ pause: true, mute: true, volume: 25, 'time-pos': 95 });
  });

  it('mpv refuse la pause (deux fois) : elle finit par être appliquée, et le serveur le voit', async () => {
    const a = startAgent();
    await ready(a);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');
    mpv.script.push({ match: setProperty('pause'), reply: 'error', times: 2 });
    server.send(makeSync({ seq: 2, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', playing: false, positionMs: 3000, at: server.now() }));
    await waitUntil(() => mpv.props.pause === true, { message: 'pause appliquée' });
    expect(mpv.count((c) => c.name === 'set_property' && c.args[0] === 'pause' && c.args[1] === true)).toBe(3);
    await server.waitForAccepted('output.status', (m) => m.seq === 2 && m.state === 'paused');
  });

  it("mpv absent dès le départ : statut d'erreur retenu par le serveur, puis lecture quand mpv arrive", async () => {
    // Personne n'écoute encore sur le tube : le lecteur reste indisponible.
    const lateIpc = uniqueIpcPath('eundem-late');
    startAgent({ ipcPath: lateIpc, connectTimeoutMs: 100, restartMinMs: 30, restartMaxMs: 30 });
    await server.waitFor('output.register');
    server.send(makeSync({ seq: 3, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now() }));
    const err = await server.waitForAccepted('output.status', (m) => m.state === 'error');
    expect(err).toMatchObject({ seq: 3, entryId: 'e1' });
    expect(err.error).toMatch(/^Lecteur mpv indisponible/);
    // Pause depuis un téléphone pendant que mpv manque : l'erreur suit le nouveau seq.
    server.send(makeSync({ seq: 4, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', playing: false, positionMs: 1000, at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.seq === 4 && m.state === 'error');
    expect(server.rejected('output.status').filter((m) => m.state === 'error')).toEqual([]);

    // mpv démarre enfin : chargement en pause à la bonne position.
    const late = await FakeMpv.start(lateIpc);
    try {
      const load = await late.waitForCommand(isReplace, { timeoutMs: 3000, message: 'chargement' });
      expect(commandStart(load)).toBe(1);
      expect(late.props.pause).toBe(true);
      await server.waitForAccepted('output.status', (m) => m.seq === 4 && m.state === 'paused');
    } finally {
      await agent?.stop();
      agent = null;
      await late.close();
    }
  });

  it('se reconnecte (hello + register à nouveau), met en pause pendant la coupure puis reprend', async () => {
    server.welcomeOutputId = `agent:${DEVICE}`;
    const a = startAgent();
    await ready(a);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');

    server.dropConnections();
    await waitUntil(() => mpv.props.pause === true, { message: 'pause pendant la coupure' });
    await waitUntil(() => server.messages('output.register').length === 2, { message: 'nouvel enregistrement' });
    expect(server.messages('hello')).toHaveLength(2);
    expect(server.received.filter((r) => r.msg.t === 'hello').map((r) => r.connection)).toEqual([1, 2]);

    // Le serveur reprend la lecture : même entrée, pas de rechargement.
    const replaces = mpv.loads('replace').length;
    server.send(makeSync({ seq: 2, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 0, at: server.now() }));
    await waitUntil(() => mpv.props.pause === false, { message: 'reprise' });
    expect(mpv.loads('replace')).toHaveLength(replaces);
  });

  it('arrête la lecture quand le Salon passe sur une autre sortie (sync de libération puis session)', async () => {
    server.welcomeOutputId = `agent:${DEVICE}`;
    const a = startAgent();
    await ready(a);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');
    const from = mpv.commands.length;
    server.releaseTo('cast:jbl');
    await mpv.waitForCommand((c) => c.name === 'stop', { from });
    expect(mpv.playlist).toEqual([]);
    await sleep(20);
    const quietFrom = server.received.length;
    await sleep(150);
    // Une fois libérée, l'enceinte ne rapporte plus rien (statuts périodiques compris).
    const reports = server.received.slice(quietFrom).filter((r) => r.msg.t === 'output.status' || r.msg.t === 'output.ended');
    expect(reports).toEqual([]);
  });

  it('recharge à la bonne position quand mpv redémarre', async () => {
    const a = startAgent();
    await ready(a);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 40_000, at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');
    const from = mpv.commands.length;
    mpv.dropClients();
    const reload = await mpv.waitForCommand(isReplace, { from, message: 'rechargement après redémarrage' });
    expect(commandUrl(reload)).toBe(`${server.url}/api/tracks/t1/stream`);
    expect(commandStart(reload)).toBeGreaterThanOrEqual(40);
    await server.waitForAccepted('output.status', (m) => m.state === 'playing', { from: server.received.length });
  });

  it("reprend un flux interrompu sans signaler de fin, et signale l'erreur d'un fichier illisible", async () => {
    const a = startAgent();
    await ready(a);
    server.send(makeSync({ seq: 1, entryId: 'e1', track: t1, url: '/api/tracks/t1/stream', positionMs: 60_000, at: server.now() }));
    await server.waitForAccepted('output.status', (m) => m.state === 'playing');
    mpv.setProp('time-pos', 61);
    const from = mpv.commands.length;
    mpv.finishCurrent();
    const reload = await mpv.waitForCommand(isReplace, { from, message: 'reprise après coupure' });
    expect(commandStart(reload)).toBeGreaterThanOrEqual(60);
    await sleep(50);
    expect(server.messages('output.ended')).toHaveLength(0);

    // Fichier illisible : un nouvel essai, puis statut d'erreur (retenu par le serveur).
    await waitUntil(() => mpv.current !== null);
    mpv.failCurrent('unrecognized file format');
    const retryFrom = mpv.commands.length;
    await mpv.waitForCommand(isReplace, { from: retryFrom, message: 'nouvel essai' });
    await waitUntil(() => mpv.current !== null);
    mpv.failCurrent('unrecognized file format');
    const err = await server.waitForAccepted('output.status', (m) => m.state === 'error');
    expect(err).toMatchObject({ entryId: 'e1', seq: 1 });
    expect(err.error).toContain('format de fichier non reconnu');
  });
});
