import type { ClientMessage, OutputEndedMessage, OutputStatusMessage } from '@eundem/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { OutputController, type ControllerTimings } from '../src/controller.js';
import { silentLogger } from '../src/log.js';
import { PlayerBase, type LoadOptions, type PlayerEntry, type PlayerSnapshot } from '../src/player.js';
import { makeSession, makeSync, makeTrack } from './helpers/fake-eundem.js';
import { flush, sleep, waitUntil } from './helpers/util.js';

const SERVER = 'http://srv:4747';
const URL1 = `${SERVER}/api/tracks/t1/stream`;
const URL2 = `${SERVER}/api/tracks/t2/stream`;

type Command = 'load' | 'preload' | 'clearPreload' | 'stop' | 'seek' | 'pause' | 'play' | 'volume' | 'mute';

/**
 * Faux lecteur : enregistre les commandes et met à jour son instantané comme le ferait mpv. Une commande listée
 * dans `failures` échoue (« <commande> ✗ ») sans rien changer, comme MpvPlayer qui annule sa mise à jour optimiste.
 */
class FakePlayer extends PlayerBase {
  snap: PlayerSnapshot = {
    available: true,
    current: null,
    preloaded: null,
    phase: 'idle',
    paused: false,
    buffering: false,
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    muted: false,
    lastDiscontinuityAt: 0,
  };
  readonly calls: string[] = [];
  /** Commande → nombre d'échecs à provoquer. */
  readonly failures = new Map<Command, number>();

  private fails(cmd: Command): void {
    const n = this.failures.get(cmd) ?? 0;
    if (n <= 0) return;
    this.failures.set(cmd, n - 1);
    this.calls.push(`${cmd} ✗`);
    throw new Error(`mpv a refusé « ${cmd} »`);
  }

  snapshot(): PlayerSnapshot {
    return { ...this.snap };
  }
  start(): void {}
  async close(): Promise<void> {}
  async load(entry: PlayerEntry, opts: LoadOptions): Promise<void> {
    this.fails('load');
    this.calls.push(`load ${entry.entryId} ${entry.url} ${Math.round(opts.positionMs / 1000)}s${opts.paused ? ' pause' : ''}`);
    this.snap = {
      ...this.snap,
      current: entry,
      preloaded: null,
      phase: 'loading',
      paused: opts.paused,
      positionMs: opts.positionMs,
      lastDiscontinuityAt: performance.now(),
    };
    this.emit('change');
  }
  async preload(entry: PlayerEntry): Promise<void> {
    this.fails('preload');
    this.calls.push(`preload ${entry.entryId}`);
    this.snap = { ...this.snap, preloaded: entry };
  }
  async clearPreload(): Promise<void> {
    this.fails('clearPreload');
    this.calls.push('clearPreload');
    this.snap = { ...this.snap, preloaded: null };
  }
  async stop(): Promise<void> {
    this.fails('stop');
    this.calls.push('stop');
    this.snap = { ...this.snap, current: null, preloaded: null, phase: 'idle', positionMs: 0 };
  }
  async seek(positionMs: number): Promise<void> {
    this.fails('seek');
    this.calls.push(`seek ${Math.round(positionMs / 1000)}s`);
    this.snap = { ...this.snap, positionMs };
  }
  async setPaused(paused: boolean): Promise<void> {
    this.fails(paused ? 'pause' : 'play');
    this.calls.push(paused ? 'pause' : 'play');
    this.snap = { ...this.snap, paused };
    this.emit('change');
  }
  async setVolume(volume: number): Promise<void> {
    this.fails('volume');
    this.calls.push(`volume ${volume}`);
    this.snap = { ...this.snap, volume };
  }
  async setMuted(muted: boolean): Promise<void> {
    this.fails('mute');
    this.calls.push(muted ? 'mute' : 'unmute');
    this.snap = { ...this.snap, muted };
  }

  /* simulation */
  opened(durationMs = 180_000): void {
    const cur = this.snap.current;
    if (!cur) throw new Error('rien de chargé');
    this.snap = { ...this.snap, phase: 'ready', durationMs };
    this.emit('started', cur.entryId);
    this.emit('change');
  }
  /** Fin de fichier ; `chainTo` : mpv enchaîne sur l'entrée préchargée. */
  finish(positionMs: number, chainTo: PlayerEntry | null = null): void {
    const cur = this.snap.current;
    if (!cur) throw new Error('rien de chargé');
    this.snap = chainTo
      ? { ...this.snap, current: chainTo, preloaded: null, phase: 'loading', positionMs: 0 }
      : { ...this.snap, current: null, phase: 'idle', positionMs: 0 };
    this.emit('ended', { entryId: cur.entryId, startedNext: chainTo?.entryId ?? null, positionMs, durationMs: 180_000 });
    this.emit('change');
  }
  fail(message: string, chainTo: PlayerEntry | null = null): void {
    const cur = this.snap.current;
    if (!cur) throw new Error('rien de chargé');
    this.snap = chainTo
      ? { ...this.snap, current: chainTo, preloaded: null, phase: 'loading' }
      : { ...this.snap, current: null, phase: 'idle' };
    this.emit('error', { entryId: cur.entryId, message });
    this.emit('change');
  }
  /** mpv perdu (planté, introuvable) : état vierge. */
  lose(reason: string): void {
    this.snap = { ...this.snap, available: false, current: null, preloaded: null, phase: 'idle', positionMs: 0 };
    this.emit('unavailable', reason);
    this.emit('change');
  }
  regain(): void {
    this.snap = { ...this.snap, available: true };
    this.emit('available');
    this.emit('change');
  }
}

let controller: OutputController | null = null;

function setup(timings: Partial<ControllerTimings> = {}) {
  const player = new FakePlayer();
  const sent: ClientMessage[] = [];
  const ctl = new OutputController({
    player,
    send: (m) => {
      sent.push(m);
      return true;
    },
    serverNow: () => Date.now(),
    serverUrl: SERVER,
    log: silentLogger,
    timings: { statusIntervalMs: 20, loadRetryDelayMs: 40, commandRetryMinMs: 10, commandRetryMaxMs: 40, ...timings },
  });
  controller = ctl;
  const statuses = () => sent.filter((m): m is OutputStatusMessage => m.t === 'output.status');
  const ended = () => sent.filter((m): m is OutputEndedMessage => m.t === 'output.ended');
  return { player, sent, ctl, statuses, ended };
}

const track1 = makeTrack('t1', 'Premier');
const track2 = makeTrack('t2', 'Second');
const next2 = { entryId: 'e2', track: track2, url: '/api/tracks/t2/stream' };
const e2: PlayerEntry = { entryId: 'e2', url: URL2 };
const sync1 = (p: Partial<Parameters<typeof makeSync>[0]> & { seq: number }) =>
  makeSync({ entryId: 'e1', track: track1, url: '/api/tracks/t1/stream', ...p });

afterEach(() => {
  controller?.close();
  controller = null;
});

describe('OutputController', () => {
  it("n'applique rien avant d'être connecté, puis charge et précharge", async () => {
    const { player, ctl, statuses } = setup();
    ctl.onSync(sync1({ seq: 1, next: next2, volume: 0.5 }));
    await flush();
    expect(player.calls).toEqual([]);

    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 2, next: next2, volume: 0.5, positionMs: 0 }));
    await waitUntil(() => player.calls.includes('preload e2'));
    expect(player.calls).toEqual(['volume 0.5', `load e1 ${URL1} 0s`, 'preload e2']);
    player.opened();
    const s = await waitUntil(() => statuses().find((m) => m.state === 'playing'));
    expect(s).toMatchObject({ seq: 2, entryId: 'e1', durationMs: 180_000, volume: 0.5, muted: false, error: null });
  });

  it('envoie output.ended (avec startedNext) puis laisse jouer l’entrée enchaînée', async () => {
    const { player, ctl, ended } = setup();
    ctl.onConnected(1);
    const at = Date.now();
    ctl.onSync(sync1({ seq: 5, next: next2, at }));
    await waitUntil(() => player.calls.includes('preload e2'));
    player.opened();
    await flush();
    player.finish(179_500, e2);
    const msg = await waitUntil(() => ended()[0]);
    expect(msg).toEqual({ t: 'output.ended', seq: 5, entryId: 'e1', startedNext: 'e2' });
    await flush();
    const before = player.calls.length;

    // Le serveur renvoie un état pour e1 (ex. changement de volume) : pas de rechargement, fin renvoyée avec le nouveau seq.
    ctl.onSync(sync1({ seq: 6, next: next2, at, volume: 0.9 }));
    await waitUntil(() => ended().length === 2);
    expect(ended()[1]).toEqual({ t: 'output.ended', seq: 6, entryId: 'e1', startedNext: 'e2' });
    expect(player.calls.slice(before)).toEqual(['volume 0.9']);

    // Même seq de nouveau : pas de renvoi.
    ctl.onSync(sync1({ seq: 6, next: next2, at, volume: 0.9 }));
    await flush();
    expect(ended()).toHaveLength(2);

    // Le serveur avance sur e2 : rien à recharger.
    ctl.onSync(makeSync({ seq: 7, entryId: 'e2', track: track2, url: '/api/tracks/t2/stream', at: Date.now(), volume: 0.9, seekSeq: 3 }));
    await flush();
    expect(player.calls.slice(before)).toEqual(['volume 0.9']);
    expect(ctl.state.memory.ended).toBeNull();
  });

  it('reprend après une coupure du flux au lieu de signaler une fin', async () => {
    const { player, ctl, ended } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1, positionMs: 30_000, at: Date.now() }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    await flush();
    player.finish(31_000);
    await waitUntil(() => player.calls.length === 2);
    expect(player.calls[1]).toBe(`load e1 ${URL1} 30s`);
    expect(ended()).toHaveLength(0);

    // Deuxième coupure : reprise encore ; troisième : fin signalée.
    player.opened();
    player.finish(31_000);
    await waitUntil(() => player.calls.length === 3);
    player.opened();
    player.finish(31_000);
    await waitUntil(() => ended().length === 1);
    expect(ended()[0]).toMatchObject({ entryId: 'e1', startedNext: null });
  });

  it("réessaie un chargement en échec, arrête ce que mpv a enchaîné, puis signale l'erreur", async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1, next: next2 }));
    await waitUntil(() => player.calls.includes('preload e2'));
    player.fail('échec du chargement du flux', e2);
    // mpv a sauté tout seul à e2 : arrêté immédiatement.
    await waitUntil(() => player.calls.includes('stop'));
    // Nouvel essai après le délai.
    await waitUntil(() => player.calls.filter((c) => c.startsWith('load e1')).length === 2);
    player.fail('échec du chargement du flux');
    const s = await waitUntil(() => statuses().find((m) => m.state === 'error'));
    expect(s).toMatchObject({ seq: 1, entryId: 'e1' });
    expect(s.error).toContain('échec du chargement du flux');
    await sleep(80);
    expect(player.calls.filter((c) => c.startsWith('load e1'))).toHaveLength(2);
  });

  it('met en pause quand la connexion est perdue, reprend au prochain état', async () => {
    const { player, ctl } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    ctl.onDisconnected();
    await waitUntil(() => player.calls.includes('pause'));
    ctl.onConnected(2);
    await flush();
    expect(player.calls.at(-1)).toBe('pause');
    ctl.onSync(sync1({ seq: 2, at: Date.now() }));
    await waitUntil(() => player.calls.at(-1) === 'play');
  });

  it("arrête la lecture quand le Salon choisit une autre sortie, et cesse d'envoyer des statuts", async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSession(makeSession('agent:moi'), 'agent:moi');
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    await waitUntil(() => statuses().length > 0);
    ctl.onSession(makeSession('cast:jbl', 2), 'agent:moi');
    await waitUntil(() => player.calls.includes('stop'));
    const count = statuses().length;
    await sleep(60);
    expect(statuses()).toHaveLength(count);
    expect(ctl.state.desired).toBeNull();
  });

  it('libération dans l’ordre du serveur (sync en pause puis session) : pause puis arrêt', async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSession(makeSession('agent:moi'), 'agent:moi');
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    ctl.onSync(sync1({ seq: 2, playing: false }));
    ctl.onSession(makeSession('cast:jbl', 2), 'agent:moi');
    await waitUntil(() => player.calls.at(-1) === 'stop');
    const count = statuses().length;
    await sleep(60);
    expect(player.calls.at(-1)).toBe('stop');
    expect(statuses()).toHaveLength(count);
  });

  it('envoie un statut toutes les 2 s (ici 20 ms) pendant la lecture, pas en pause', async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    const n = statuses().length;
    await sleep(120);
    expect(statuses().length).toBeGreaterThanOrEqual(n + 3);

    ctl.onSync(sync1({ seq: 2, playing: false }));
    await waitUntil(() => statuses().at(-1)?.state === 'paused' && statuses().at(-1)?.seq === 2);
    const m = statuses().length;
    await sleep(120);
    expect(statuses().length).toBe(m);
  });

  it("mpv indisponible dès le départ : statut d'erreur immédiat, avec le seq du dernier sync", async () => {
    // Pas de rapport périodique pendant le test : le statut doit partir de lui-même.
    const { player, ctl, statuses } = setup({ statusIntervalMs: 60_000 });
    player.snap = { ...player.snap, available: false };
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 3 }));
    const s = await waitUntil(() => statuses()[0]);
    expect(s).toMatchObject({ seq: 3, entryId: 'e1', state: 'error', error: 'Lecteur mpv indisponible', durationMs: 180_000 });

    // Pause demandée depuis un téléphone (nouveau seq, seuil du serveur relevé) : l'erreur suit ce seq.
    ctl.onSync(sync1({ seq: 4, playing: false }));
    await waitUntil(() => statuses().some((m) => m.seq === 4 && m.state === 'error'));
    expect(player.calls).toEqual([]);

    // mpv revient : chargement en pause à la bonne position, statut avec le même seq.
    player.regain();
    await waitUntil(() => player.calls.length === 1);
    expect(player.calls[0]).toBe(`load e1 ${URL1} 0s pause`);
    player.opened();
    await waitUntil(() => statuses().some((m) => m.seq === 4 && m.state === 'paused'));
  });

  it('signale un lecteur perdu en cours de lecture, avec le seq du dernier sync', async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.lose('mpv introuvable');
    const s = await waitUntil(() => statuses().find((m) => m.state === 'error'));
    expect(s).toMatchObject({ seq: 1, entryId: 'e1', error: 'Lecteur mpv indisponible : mpv introuvable' });
    ctl.onSync(sync1({ seq: 2, positionMs: 0, at: Date.now(), seekSeq: 1 }));
    const s2 = await waitUntil(() => statuses().find((m) => m.seq === 2));
    expect(s2).toMatchObject({ state: 'error', entryId: 'e1' });
  });

  it('une commande refusée est retentée jusqu’à être appliquée (pause depuis un téléphone)', async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    player.failures.set('pause', 2);
    ctl.onSync(sync1({ seq: 2, playing: false }));
    await waitUntil(() => player.snap.paused, { message: 'pause appliquée' });
    expect(player.calls.filter((c) => c.startsWith('pause'))).toEqual(['pause ✗', 'pause ✗', 'pause']);
    // Tant que la pause n'était pas appliquée, aucun statut ne s'est réclamé du seq 2.
    const firstSeq2 = statuses().findIndex((m) => m.seq === 2);
    expect(statuses()[firstSeq2]).toMatchObject({ state: 'paused' });
  });

  it('un seek refusé est refait (le seek explicite ne compte pas comme fait)', async () => {
    const { player, ctl } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 1, playing: false, positionMs: 10_000, at: Date.now() }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    await flush();
    player.failures.set('seek', 1);
    ctl.onSync(sync1({ seq: 2, playing: false, positionMs: 63_000, at: Date.now(), seekSeq: 1 }));
    await waitUntil(() => player.calls.filter((c) => c.startsWith('seek')).length === 2);
    expect(player.calls.filter((c) => c.startsWith('seek'))).toEqual(['seek ✗', 'seek 63s']);
    expect(player.snap.positionMs).toBe(63_000);
    expect(ctl.state.memory.seek).toEqual({ entryId: 'e1', seekSeq: 1 });
    await sleep(60);
    expect(player.calls.filter((c) => c.startsWith('seek'))).toHaveLength(2);
  });

  it('un chargement refusé est retenté', async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    player.failures.set('load', 1);
    ctl.onSync(sync1({ seq: 1, next: next2 }));
    await waitUntil(() => player.calls.includes('preload e2'));
    expect(player.calls).toEqual(['load ✗', `load e1 ${URL1} 0s`, 'preload e2']);
    player.opened();
    await waitUntil(() => statuses().some((m) => m.seq === 1 && m.state === 'playing'));
  });

  it('un arrêt refusé à la libération est retenté', async () => {
    const { player, ctl } = setup();
    ctl.onConnected(1);
    ctl.onSession(makeSession('agent:moi'), 'agent:moi');
    ctl.onSync(sync1({ seq: 1 }));
    await waitUntil(() => player.calls.length === 1);
    player.opened();
    player.failures.set('stop', 1);
    ctl.onSession(makeSession('cast:jbl', 2), 'agent:moi');
    await waitUntil(() => player.calls.includes('stop'), { message: 'arrêt retenté' });
    expect(player.calls.slice(-2)).toEqual(['stop ✗', 'stop']);
    expect(player.snap.current).toBeNull();
  });

  it("adresse de flux non http(s) : rien n'est chargé, l'erreur est signalée", async () => {
    const { player, ctl, statuses } = setup();
    ctl.onConnected(1);
    ctl.onSync(sync1({ seq: 2, url: 'file:///etc/passwd' }));
    const s = await waitUntil(() => statuses().find((m) => m.state === 'error'));
    expect(s).toMatchObject({ seq: 2, entryId: 'e1', error: 'Adresse de flux invalide' });
    expect(player.calls).toEqual([]);
  });
});
