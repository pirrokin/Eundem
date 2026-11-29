import { spawn, type ChildProcess } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { silentLogger } from '../src/log.js';
import { describeFileError, MpvPlayer, type MpvPlayerOptions, type SpawnFn } from '../src/mpv/player.js';
import type { PlayerEndedInfo, PlayerErrorInfo } from '../src/player.js';
import { commandFlags, commandStart, commandUrl, FakeMpv, setProperty } from './helpers/fake-mpv.js';
import { waitUntil } from './helpers/util.js';

const FAKE_MPV_PROCESS = fileURLToPath(new URL('./helpers/fake-mpv-process.mjs', import.meta.url));

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function setup(configure?: (mpv: FakeMpv) => void, overrides: Partial<MpvPlayerOptions> = {}) {
  const mpv = await FakeMpv.start();
  configure?.(mpv);
  const player = new MpvPlayer({
    log: silentLogger,
    spawn: false,
    ipcPath: mpv.path,
    restartMinMs: 20,
    restartMaxMs: 50,
    endedWaitMs: 300,
    ...overrides,
  });
  const ended: PlayerEndedInfo[] = [];
  const errors: PlayerErrorInfo[] = [];
  const started: string[] = [];
  player.on('ended', (i) => ended.push(i));
  player.on('error', (i) => errors.push(i));
  player.on('started', (id) => started.push(id));
  cleanups.push(async () => {
    await player.close();
    await mpv.close();
  });
  player.start();
  await waitUntil(() => player.snapshot().available, { message: 'lecteur disponible' });
  return { mpv, player, ended, errors, started };
}

describe('MpvPlayer (contre un faux mpv)', () => {
  it('observe les propriétés au démarrage', async () => {
    const { mpv } = await setup();
    const observed = mpv.commands.filter((c) => c.name === 'observe_property').map((c) => c.args[1]);
    expect(observed).toEqual(expect.arrayContaining(['time-pos', 'pause', 'idle-active', 'eof-reached', 'duration', 'volume', 'mute']));
  });

  it('charge avec pause et position de départ, puis passe en lecture', async () => {
    const { mpv, player, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/api/tracks/t1/stream' }, { positionMs: 12_345, paused: true });
    const load = mpv.loads('replace')[0]!;
    expect(commandUrl(load)).toBe('http://srv/api/tracks/t1/stream');
    expect(commandStart(load)).toBe(12.345);
    expect(mpv.props.pause).toBe(true);
    await waitUntil(() => started.includes('e1'));
    const snap = player.snapshot();
    expect(snap).toMatchObject({ phase: 'ready', paused: true, positionMs: 12_345, durationMs: 180_000, current: { entryId: 'e1' } });
  });

  it("signale la fin et l'entrée préchargée sur laquelle mpv a enchaîné", async () => {
    const { mpv, player, ended, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await player.preload({ entryId: 'e2', url: 'http://srv/2' });
    expect(commandFlags(mpv.loads()[1]!)).toBe('append');
    await waitUntil(() => started.includes('e1'));
    mpv.setProp('time-pos', 179.6);
    mpv.finishCurrent();
    await waitUntil(() => ended.length === 1);
    expect(ended[0]).toEqual({ entryId: 'e1', startedNext: 'e2', positionMs: 179_600, durationMs: 180_000 });
    await waitUntil(() => started.includes('e2'));
    expect(player.snapshot()).toMatchObject({ current: { entryId: 'e2' }, preloaded: null, phase: 'ready' });
  });

  it('signale une fin sans enchaînement quand rien n’est préchargé', async () => {
    const { mpv, player, ended, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await waitUntil(() => started.includes('e1'));
    mpv.finishCurrent();
    await waitUntil(() => ended.length === 1);
    expect(ended[0]).toMatchObject({ entryId: 'e1', startedNext: null });
    expect(player.snapshot()).toMatchObject({ current: null, phase: 'idle' });
  });

  it('ignore la fin « stop » de l’entrée remplacée', async () => {
    const { player, ended, errors, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await waitUntil(() => started.includes('e1'));
    await player.load({ entryId: 'e2', url: 'http://srv/2' }, { positionMs: 0, paused: false });
    await waitUntil(() => started.includes('e2'));
    expect(ended).toEqual([]);
    expect(errors).toEqual([]);
    expect(player.snapshot().current?.entryId).toBe('e2');
  });

  it('signale les erreurs de lecture (message traduit)', async () => {
    const { mpv, player, errors } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/absent' }, { positionMs: 0, paused: false });
    mpv.failCurrent('loading failed');
    await waitUntil(() => errors.length === 1);
    expect(errors[0]).toEqual({ entryId: 'e1', message: 'échec du chargement du flux' });
    expect(describeFileError('audio output initialization failed')).toBe('sortie audio indisponible');
  });

  it('retire le préchargement et arrête', async () => {
    const { mpv, player } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await player.preload({ entryId: 'e2', url: 'http://srv/2' });
    await player.clearPreload();
    expect(mpv.playlist.map((e) => e.url)).toEqual(['http://srv/1']);
    expect(player.snapshot().preloaded).toBeNull();
    await player.stop();
    expect(mpv.playlist).toEqual([]);
    expect(player.snapshot()).toMatchObject({ current: null, phase: 'idle' });
  });

  it('applique volume, muet, pause et seek', async () => {
    const { mpv, player, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await waitUntil(() => started.includes('e1'));
    await player.setVolume(0.42);
    await player.setMuted(true);
    await player.setPaused(true);
    await player.seek(65_000);
    expect(mpv.props).toMatchObject({ volume: 42, mute: true, pause: true, 'time-pos': 65 });
    expect(mpv.commands.at(-1)).toEqual({ name: 'seek', args: [65, 'absolute+exact'], named: null });
    expect(player.snapshot()).toMatchObject({ volume: 0.42, muted: true, paused: true, positionMs: 65_000 });
  });

  it('se reconnecte quand mpv redémarre (état remis à zéro)', async () => {
    const { mpv, player, started } = await setup();
    let unavailable = 0;
    let available = 0;
    let atLoss: ReturnType<MpvPlayer['snapshot']> | null = null;
    let loadWhileDown: Promise<unknown> | null = null;
    player.on('unavailable', () => {
      unavailable++;
      atLoss = player.snapshot();
      loadWhileDown = player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false }).catch((e: unknown) => e);
    });
    player.on('available', () => available++);
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await waitUntil(() => started.includes('e1'));
    mpv.dropClients();
    await waitUntil(() => unavailable === 1);
    expect(atLoss).toMatchObject({ available: false, current: null });
    expect(String(await loadWhileDown)).toMatch(/indisponible/);
    await waitUntil(() => available === 1, { message: 'reconnexion à mpv' });
    expect(player.snapshot()).toMatchObject({ available: true, current: null, phase: 'idle' });
  });

  it("annule les mises à jour optimistes quand mpv refuse une commande (la réconciliation la renverra)", async () => {
    const { mpv, player, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 10_000, paused: true });
    await waitUntil(() => started.includes('e1'));
    for (const match of [setProperty('pause'), setProperty('volume'), setProperty('mute'), (c: { name: string }) => c.name === 'seek']) {
      mpv.script.push({ match, reply: 'error', times: 1 });
    }
    let changes = 0;
    player.on('change', () => changes++);
    await expect(player.setPaused(false)).rejects.toThrow(/refusé « set_property »/);
    await expect(player.setVolume(0.3)).rejects.toThrow();
    await expect(player.setMuted(true)).rejects.toThrow();
    await expect(player.seek(63_000)).rejects.toThrow(/refusé « seek »/);
    expect(player.snapshot()).toMatchObject({ paused: true, volume: 1, muted: false, positionMs: 10_000 });
    expect(mpv.props).toMatchObject({ pause: true, volume: 100, mute: false, 'time-pos': 10 });
    expect(changes).toBeGreaterThanOrEqual(4);
    // Les mêmes commandes, acceptées cette fois.
    await player.setPaused(false);
    await player.seek(63_000);
    expect(player.snapshot()).toMatchObject({ paused: false, positionMs: 63_000 });
  });

  it('un arrêt ou un retrait du préchargement refusé ne compte pas comme fait', async () => {
    const { mpv, player, started } = await setup();
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await player.preload({ entryId: 'e2', url: 'http://srv/2' });
    await waitUntil(() => started.includes('e1'));
    mpv.script.push({ match: (c) => c.name === 'playlist-clear', reply: 'error', times: 1 });
    mpv.script.push({ match: (c) => c.name === 'stop', reply: 'error', times: 1 });
    await expect(player.clearPreload()).rejects.toThrow();
    expect(player.snapshot().preloaded?.entryId).toBe('e2');
    await expect(player.stop()).rejects.toThrow();
    expect(player.snapshot()).toMatchObject({ current: { entryId: 'e1' }, phase: 'ready' });
    await player.stop();
    expect(player.snapshot()).toMatchObject({ current: null, preloaded: null, phase: 'idle' });
  });

  it('un chargement refusé avant même la pause rétablit aussi la pause', async () => {
    const { mpv, player } = await setup();
    mpv.script.push({ match: setProperty('pause'), reply: 'error', times: 1 });
    await expect(player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: true })).rejects.toThrow();
    expect(player.snapshot()).toMatchObject({ current: null, paused: false, phase: 'idle' });
  });

  it('relance la connexion à un mpv figé (commandes sans réponse) et le signale', async () => {
    const { mpv, player } = await setup(undefined, { commandTimeoutMs: 60, maxCommandTimeouts: 2 });
    const reasons: string[] = [];
    let available = 0;
    player.on('unavailable', (r) => reasons.push(r));
    player.on('available', () => available++);
    mpv.script.push({ match: setProperty('pause'), reply: 'stall', times: 2 });
    await expect(player.setPaused(true)).rejects.toThrow(/ne répond pas/);
    // Une seule commande sans réponse : on attend encore, la valeur optimiste est annulée.
    expect(player.snapshot()).toMatchObject({ available: true, paused: false });
    await expect(player.setPaused(true)).rejects.toThrow(/ne répond pas/);
    await waitUntil(() => reasons.length === 1, { message: 'relance' });
    expect(reasons[0]).toBe('mpv ne répond plus');
    await waitUntil(() => available === 1, { message: 'mpv rejoint' });
    await player.setPaused(true);
    expect(mpv.props.pause).toBe(true);
  });

  it('fonctionne aussi avec un mpv sans playlist_entry_id (approximation)', async () => {
    const { mpv, player, ended, started } = await setup((m) => {
      m.includeEntryIds = false;
    });
    await player.load({ entryId: 'e1', url: 'http://srv/1' }, { positionMs: 0, paused: false });
    await player.preload({ entryId: 'e2', url: 'http://srv/2' });
    await waitUntil(() => started.includes('e1'));
    mpv.finishCurrent();
    await waitUntil(() => ended.length === 1);
    expect(ended[0]).toMatchObject({ entryId: 'e1', startedNext: 'e2' });
  });
});

describe('MpvPlayer — lancement et supervision du processus mpv', () => {
  it('lance mpv avec les bons arguments, le relance s’il meurt, et le quitte proprement', async () => {
    const children: ChildProcess[] = [];
    const argsSeen: string[][] = [];
    const spawnImpl: SpawnFn = (_cmd, args, opts) => {
      argsSeen.push([...args]);
      const child = spawn(process.execPath, [FAKE_MPV_PROCESS, ...args], opts);
      children.push(child);
      return child;
    };
    const player = new MpvPlayer({ log: silentLogger, mpvPath: 'mpv-test', audioDevice: 'alsa/default', spawnImpl, restartMinMs: 20, restartMaxMs: 50 });
    let available = 0;
    player.on('available', () => available++);
    player.start();
    cleanups.push(() => player.close());

    await waitUntil(() => available === 1, { timeoutMs: 5000, message: 'premier lancement' });
    expect(argsSeen[0]).toEqual(
      expect.arrayContaining(['--idle=yes', '--no-video', `--input-ipc-server=${player.ipcPath}`, '--audio-device=alsa/default']),
    );

    children[0]!.kill();
    await waitUntil(() => available === 2, { timeoutMs: 5000, message: 'relance après plantage' });
    expect(children).toHaveLength(2);

    await player.close();
    const last = children[1]!;
    await waitUntil(() => last.exitCode !== null || last.signalCode !== null, { message: 'arrêt de mpv' });
    expect(last.exitCode).toBe(0);
  });

  it('tue (SIGKILL) un processus mpv figé puis le relance', async () => {
    const children: ChildProcess[] = [];
    // Le premier processus est figé (ne répond plus à set_property ni à quit, ignore SIGTERM) ; les suivants sont sains.
    const spawnImpl: SpawnFn = (_cmd, args, opts) => {
      const extra = children.length === 0 ? ['--fake-freeze'] : [];
      const child = spawn(process.execPath, [FAKE_MPV_PROCESS, ...args, ...extra], opts);
      children.push(child);
      return child;
    };
    const player = new MpvPlayer({ log: silentLogger, mpvPath: 'mpv-test', spawnImpl, restartMinMs: 20, restartMaxMs: 50, commandTimeoutMs: 80 });
    const reasons: string[] = [];
    let available = 0;
    player.on('unavailable', (r) => reasons.push(r));
    player.on('available', () => available++);
    player.start();
    cleanups.push(() => player.close());
    await waitUntil(() => available === 1, { timeoutMs: 5000, message: 'premier lancement' });

    await expect(player.setPaused(true)).rejects.toThrow(/ne répond pas/);
    await expect(player.setPaused(true)).rejects.toThrow(/ne répond pas/);
    const frozen = children[0]!;
    await waitUntil(() => frozen.signalCode !== null || frozen.exitCode !== null, { message: 'processus figé arrêté' });
    expect(frozen.signalCode).toBe('SIGKILL');
    expect(reasons[0]).toBe('mpv ne répond plus');
    await waitUntil(() => available === 2, { timeoutMs: 5000, message: 'relance' });
    expect(children).toHaveLength(2);
    await player.setPaused(true);
  });

  it('signale clairement un mpv introuvable', async () => {
    const reasons: string[] = [];
    const player = new MpvPlayer({ log: silentLogger, mpvPath: path.join(tmpdir(), 'mpv-inexistant-eundem'), restartMinMs: 5000 });
    player.on('unavailable', (reason) => reasons.push(reason));
    player.start();
    cleanups.push(() => player.close());
    await waitUntil(() => reasons.length > 0, { message: 'échec du lancement' });
    expect(reasons[0]).toMatch(/^mpv introuvable/);
    expect(player.snapshot().available).toBe(false);
  });
});
