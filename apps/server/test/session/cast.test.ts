import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import websocket from '@fastify/websocket';
import { HEADER_ADMIN, HEADER_PROFILE } from '@eundem/shared';
import { kvGet, kvSet } from '../../src/db/kv.js';
import { isEundemError } from '../../src/errors.js';
import { CastChannel, NS } from '../../src/outputs/cast/channel.js';
import {
  fetchEurekaInfo,
  normalizeCastId,
  parseEurekaInfo,
  scanForCastDevices,
  scanPrefixes,
} from '../../src/outputs/cast/discovery.js';
import { CastDriver, mimeForCodec, type CastTiming } from '../../src/outputs/cast/driver.js';
import {
  FrameDecoder,
  MAX_FRAME_BYTES,
  decodeCastMessage,
  encodeCastMessage,
  encodeFrame,
  jsonMessage,
  type CastMessage,
} from '../../src/outputs/cast/protobuf.js';
import { MAX_CAST_DEVICES, OutputManager } from '../../src/outputs/manager.js';
import type { DesiredOutputState, KnownCastDevice, OutputSignal } from '../../src/outputs/types.js';
import { createOutputService, createSessionService, registerSessionRoutes } from '../../src/session/index.js';
import type { SessionRuntime } from '../../src/session/service.js';
import { FakeCastDevice } from './fake-cast-device.js';
import { ADMIN_TOKEN, FakeLibrary, actor, makeTrack, profile, silentLogger, testContext, waitUntil } from './helpers.js';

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

/** Identifiant Cast du faux appareil (ssdp_udn de son eureka_info, normalisé). */
const FAKE_UUID = '1234567890abcdef1234567890abcdef';

const isPlaying = (signals: OutputSignal[], entryId: string, from = 0) =>
  signals.slice(from).some((s) => s.type === 'status' && s.report.entryId === entryId && s.report.state === 'playing');

const endedEntries = (signals: OutputSignal[]) =>
  signals.flatMap((s) => (s.type === 'ended' ? [s.report.entryId] : []));

/* ------------------------------------------------------------------ Codec */

describe('CASTV2 : codec protobuf CastMessage', () => {
  it('encode exactement les octets attendus (champs 1 à 6)', () => {
    const msg = jsonMessage(NS.heartbeat, 'sender-0', 'receiver-0', { type: 'PING' });
    const expected = Buffer.concat([
      Buffer.from([0x08, 0x00]),
      Buffer.from([0x12, 0x08]),
      Buffer.from('sender-0'),
      Buffer.from([0x1a, 0x0a]),
      Buffer.from('receiver-0'),
      Buffer.from([0x22, 0x27]),
      Buffer.from('urn:x-cast:com.google.cast.tp.heartbeat'),
      Buffer.from([0x28, 0x00]),
      Buffer.from([0x32, 0x0f]),
      Buffer.from('{"type":"PING"}'),
    ]);
    expect(encodeCastMessage(msg)).toEqual(expected);
    const frame = encodeFrame(msg);
    expect(frame.readUInt32BE(0)).toBe(expected.length);
    expect(frame.subarray(4)).toEqual(expected);
    expect(decodeCastMessage(expected)).toEqual(msg);
  });

  it('longueurs varint sur plusieurs octets, UTF-8 et charge binaire', () => {
    const payload = JSON.stringify({ type: 'LOAD', title: 'Été indien — « Joe »', pad: 'x'.repeat(300) });
    const msg = jsonMessage(NS.media, 'sender-eundem', 'transport-1', JSON.parse(payload));
    const decoded = decodeCastMessage(encodeCastMessage(msg));
    expect(decoded).toEqual(msg);
    const bin: CastMessage = {
      protocolVersion: 0,
      sourceId: 'a',
      destinationId: 'b',
      namespace: 'urn:x-cast:test',
      payloadType: 1,
      payloadBinary: Uint8Array.from([0, 1, 2, 255]),
    };
    expect(decodeCastMessage(encodeCastMessage(bin))).toEqual(bin);
  });

  it('ignore les champs inconnus (varint, longueur, fixed32, fixed64)', () => {
    const msg = jsonMessage(NS.receiver, 'sender-0', 'receiver-0', { type: 'GET_STATUS', requestId: 1 });
    const extra = Buffer.from([
      0x48, 0x96, 0x01, // champ 9, varint 150
      0x52, 0x03, 0x61, 0x62, 0x63, // champ 10, « abc »
      0x5d, 1, 2, 3, 4, // champ 11, fixed32
      0x61, 1, 2, 3, 4, 5, 6, 7, 8, // champ 12, fixed64
    ]);
    expect(decodeCastMessage(Buffer.concat([encodeCastMessage(msg), extra]))).toEqual(msg);
  });

  it('message tronqué → erreur ; trame trop grande → erreur', () => {
    const enc = encodeCastMessage(jsonMessage(NS.receiver, 's', 'r', { type: 'GET_STATUS' }));
    expect(() => decodeCastMessage(enc.subarray(0, enc.length - 3))).toThrow();
    const header = Buffer.alloc(4);
    header.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(() => new FrameDecoder().push(header)).toThrow(/trop grande/);
  });

  it('réassemble des trames découpées arbitrairement', () => {
    const a = jsonMessage(NS.heartbeat, 'receiver-0', 'sender-0', { type: 'PONG' });
    const b = jsonMessage(NS.receiver, 'receiver-0', '*', { type: 'RECEIVER_STATUS', requestId: 0, status: { applications: [] } });
    const stream = Buffer.concat([encodeFrame(a), encodeFrame(b)]);
    const dec = new FrameDecoder();
    const out: CastMessage[] = [];
    for (let i = 0; i < stream.length; i++) out.push(...dec.push(stream.subarray(i, i + 1)));
    expect(out).toEqual([a, b]);
    expect(dec.pending).toBe(0);
    expect(new FrameDecoder().push(stream)).toEqual([a, b]);
  });
});

/* -------------------------------------------------------- Faux appareil TLS */

describe('CASTV2 : canal et pilote contre un faux appareil TLS', () => {
  let fake: FakeCastDevice;
  const drivers: CastDriver[] = [];

  beforeEach(async () => {
    fake = new FakeCastDevice();
    await fake.start();
  });

  afterEach(async () => {
    for (const d of drivers.splice(0)) d.dispose();
    await fake.close();
  });

  function known(): KnownCastDevice {
    return { uuid: 'fake', name: 'Enceinte Test', host: '127.0.0.1', port: fake.port, model: 'Fake Cast', addedAt: 0, lastSeenAt: 0 };
  }

  function makeDriver(timing: Partial<CastTiming> = {}) {
    const signals: OutputSignal[] = [];
    const driver = new CastDriver({
      device: known(),
      publicUrl: () => 'http://192.168.1.67:4747',
      log: silentLogger,
      signal: (s) => signals.push(s),
      onDeviceChange: () => undefined,
      timing: { ...FAST, ...timing },
    });
    drivers.push(driver);
    const states = () => signals.filter((s) => s.type === 'state').map((s) => (s as { state: string }).state);
    return { driver, signals, states };
  }

  const track = makeTrack('t1', {
    title: 'Chanson',
    artist: 'Groupe',
    album: 'Disque',
    albumArtist: 'Groupe',
    coverId: 'c1',
    codec: 'flac',
    durationMs: 180_000,
    trackNo: 4,
  });

  function desired(over: Partial<DesiredOutputState> = {}): DesiredOutputState {
    return {
      seq: 1,
      entryId: 'e1',
      track,
      url: '/api/tracks/t1/stream',
      playing: true,
      positionMs: 15_000,
      at: Date.now(),
      seekSeq: 0,
      volume: 1,
      muted: false,
      next: null,
      crossfadeMs: 0,
      ...over,
    };
  }

  it('canal : TLS (certificat auto-signé), CONNECT, GET_STATUS corrélé, PING/PONG', async () => {
    const ch = new CastChannel({ host: '127.0.0.1', port: fake.port, heartbeatMs: 50 });
    await ch.connect();
    const res = await ch.request(NS.receiver, { type: 'GET_STATUS' });
    expect(res.data).toMatchObject({ type: 'RECEIVER_STATUS', status: { volume: { level: 0.35 } } });
    expect(fake.received[0]).toMatchObject({ namespace: NS.connection, destinationId: 'receiver-0', data: { type: 'CONNECT' } });
    await waitUntil(() => fake.ofType('PING').length >= 2, 2000, 'PING');
    ch.close();
    await waitUntil(() => fake.ofType('CLOSE').length === 1, 2000, 'CLOSE');
  });

  it('pilote : LAUNCH du Default Media Receiver puis LOAD avec MusicTrackMediaMetadata et URL absolues', async () => {
    const { driver, signals, states } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD');
    expect(fake.ofType('LAUNCH')[0]!.data.appId).toBe('CC1AD845');
    expect(fake.received.some((m) => m.data.type === 'CONNECT' && m.destinationId === 'transport-1')).toBe(true);
    const load = fake.ofType('LOAD')[0]!;
    expect(load.destinationId).toBe('transport-1');
    expect(load.data).toMatchObject({
      autoplay: true,
      sessionId: 'session-1',
      media: {
        contentId: 'http://192.168.1.67:4747/api/tracks/t1/stream',
        contentType: 'audio/flac',
        streamType: 'BUFFERED',
        duration: 180,
        metadata: {
          metadataType: 3,
          title: 'Chanson',
          artist: 'Groupe',
          albumName: 'Disque',
          trackNumber: 4,
          images: [{ url: 'http://192.168.1.67:4747/api/covers/c1?size=600' }],
        },
      },
    });
    expect(load.data.currentTime as number).toBeGreaterThanOrEqual(15);
    expect(load.data.currentTime as number).toBeLessThan(17);
    await waitUntil(() => signals.some((s) => s.type === 'status' && s.report.state === 'playing'), 2000, 'statut playing');
    expect(states()).toEqual(['connecting', 'ready']);
    // Le volume de l'enceinte fait foi : remonté, jamais imposé à l'activation.
    expect(signals.some((s) => s.type === 'volume' && s.volume === 0.35)).toBe(true);
    expect(fake.ofType('SET_VOLUME')).toHaveLength(0);
  });

  it('pilote : PAUSE / SEEK / PLAY / volume puis fin naturelle (IDLE + FINISHED) et morceau suivant', async () => {
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => signals.some((s) => s.type === 'status' && s.report.state === 'playing'), 3000, 'lecture');
    driver.apply(desired({ seq: 2, playing: false, positionMs: 20_000 }));
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(1);
    driver.apply(desired({ seq: 3, playing: false, seekSeq: 1, positionMs: 60_000 }));
    await waitUntil(() => fake.ofType('SEEK').length === 1, 2000, 'SEEK');
    expect(fake.ofType('SEEK')[0]!.data).toMatchObject({ currentTime: 60, resumeState: 'PLAYBACK_PAUSE' });
    driver.apply(desired({ seq: 4, playing: true, seekSeq: 1, positionMs: 60_000, at: Date.now(), volume: 0.5 }));
    await waitUntil(() => fake.ofType('PLAY').length === 1 && fake.ofType('SET_VOLUME').length === 1, 2000, 'PLAY');
    expect(fake.ofType('SET_VOLUME')[0]!.data.volume).toEqual({ level: 0.5 });

    fake.finish();
    await waitUntil(() => signals.some((s) => s.type === 'ended'), 2000, 'fin');
    expect(signals.find((s) => s.type === 'ended')).toMatchObject({ report: { entryId: 'e1', startedNext: null } });

    driver.apply(desired({ seq: 5, entryId: 'e2', url: '/api/tracks/t2/stream', positionMs: 0, at: Date.now(), seekSeq: 1, volume: 0.5 }));
    await waitUntil(() => fake.ofType('LOAD').length === 2, 2000, '2e LOAD');
    expect(fake.ofType('LAUNCH')).toHaveLength(1);
    expect((fake.ofType('LOAD')[1]!.data.media as { contentId: string }).contentId).toBe(
      'http://192.168.1.67:4747/api/tracks/t2/stream',
    );
  });

  it('pilote : autre appli lancée → « busy », sans reprendre la main tant que personne ne relance', async () => {
    const { driver, states } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD');
    fake.launchOtherApp();
    await waitUntil(() => states().at(-1) === 'busy', 2000, 'busy');
    driver.apply(desired({ seq: 2 })); // toujours « playing » (le Salon n'a pas encore pris la pause en compte)
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.ofType('LAUNCH')).toHaveLength(1);
    driver.apply(desired({ seq: 3, playing: false })); // le Salon passe en pause
    driver.apply(desired({ seq: 4, playing: true, at: Date.now() })); // quelqu'un relance : on reprend l'enceinte
    await waitUntil(() => fake.ofType('LAUNCH').length === 2, 2000, '2e LAUNCH');
    await waitUntil(() => states().at(-1) === 'ready', 2000, 'ready');
  });

  it('pilote : URL publique invalide → erreur remontée au Salon, sans planter ni LOAD', async () => {
    const signals: OutputSignal[] = [];
    const driver = new CastDriver({
      device: known(),
      publicUrl: () => 'pas-une-url',
      log: silentLogger,
      signal: (s) => signals.push(s),
      onDeviceChange: () => undefined,
      timing: FAST,
    });
    drivers.push(driver);
    driver.activate(desired());
    await waitUntil(() => signals.some((s) => s.type === 'status' && s.report.state === 'error'), 3000, 'erreur');
    const err = signals.find((s) => s.type === 'status' && s.report.state === 'error');
    expect(err?.type === 'status' && err.report.error).toMatch(/URL publique/);
    expect(fake.ofType('LOAD')).toHaveLength(0);
  });

  it('pilote : jamais de LAUNCH tant que le Salon est en pause', async () => {
    const { driver, states } = makeDriver();
    driver.activate(desired({ playing: false }));
    await waitUntil(() => states().at(-1) === 'ready', 2000, 'ready');
    await new Promise((r) => setTimeout(r, 150));
    expect(fake.ofType('LAUNCH')).toHaveLength(0);
  });

  it('pilote : pause appuyée sur l’enceinte → signal « remote »', async () => {
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => signals.some((s) => s.type === 'status' && s.report.state === 'playing'), 3000, 'lecture');
    await new Promise((r) => setTimeout(r, 250)); // au-delà du délai de grâce des commandes
    fake.pressPause();
    await waitUntil(() => signals.some((s) => s.type === 'remote' && s.action === 'pause'), 2000, 'remote pause');
  });

  it('pilote : le LOAD démarre à la position annoncée au LAUNCH (pas de début de morceau mangé)', async () => {
    fake.launchDelayMs = 400;
    const { driver, signals } = makeDriver();
    driver.activate(desired({ positionMs: 0, at: Date.now() }));
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD');
    const loading = signals.find((s) => s.type === 'status' && s.report.state === 'loading');
    if (loading?.type !== 'status') throw new Error('pas de statut « chargement »');
    expect(loading.report.entryId).toBe('e1');
    const loadMs = (fake.ofType('LOAD')[0]!.data.currentTime as number) * 1000;
    // Même position que celle annoncée (le Salon a figé son horloge dessus), pas +400 ms de LAUNCH.
    expect(Math.abs(loadMs - loading.report.positionMs)).toBeLessThanOrEqual(1);
    expect(loadMs).toBeLessThan(100);
  });

  it('pilote : reprend une session Eundem laissée sur l’enceinte (redémarrage), sinon « busy »', async () => {
    fake.app = { appId: 'CC1AD845', displayName: 'Default Media Receiver', sessionId: 'old', transportId: 'transport-old', isIdleScreen: false };
    fake.media = {
      mediaSessionId: 7,
      playerState: 'PAUSED',
      currentTime: 42,
      media: { contentId: 'http://192.168.1.67:4747/api/tracks/t1/stream' },
    };
    const { driver, states } = makeDriver();
    driver.activate(desired({ playing: false, positionMs: 42_000 }));
    await waitUntil(() => fake.received.some((m) => m.data.type === 'GET_STATUS' && m.destinationId === 'transport-old'), 2000, 'examen');
    await new Promise((r) => setTimeout(r, 100));
    expect(states().at(-1)).toBe('ready');
    driver.apply(desired({ seq: 2, playing: true, positionMs: 42_000, at: Date.now() }));
    await waitUntil(() => fake.ofType('PLAY').length === 1, 2000, 'PLAY');
    expect(fake.ofType('PLAY')[0]!.data.mediaSessionId).toBe(7);
    expect(fake.ofType('LAUNCH')).toHaveLength(0);
    expect(fake.ofType('LOAD')).toHaveLength(0);
  });

  it('pilote : une session Default Media Receiver étrangère → « busy » tant que le Salon est en pause', async () => {
    fake.app = { appId: 'CC1AD845', displayName: 'Default Media Receiver', sessionId: 'foreign', transportId: 'transport-x', isIdleScreen: false };
    fake.media = { mediaSessionId: 3, playerState: 'PLAYING', currentTime: 10, media: { contentId: 'https://exemple.org/video.mp4' } };
    const { driver, states } = makeDriver();
    driver.activate(desired({ playing: false }));
    await waitUntil(() => states().at(-1) === 'busy', 2000, 'busy');
    expect(fake.ofType('PAUSE')).toHaveLength(0);
  });

  it('pilote : reconnexion avec backoff, hors ligne après 3 échecs consécutifs', async () => {
    const { driver, states } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD');
    fake.dropConnections();
    await waitUntil(() => states().filter((s) => s === 'ready').length === 2, 3000, 'reconnexion');
    expect(states()).toEqual(['connecting', 'ready', 'connecting', 'ready']);
    // L'appli tourne toujours sur l'enceinte : pas de nouveau LAUNCH, la session média est retrouvée.
    expect(fake.ofType('LAUNCH')).toHaveLength(1);
    await fake.stopTls();
    await waitUntil(() => states().at(-1) === 'offline', 3000, 'offline');
    expect(driver.device().online).toBe(false);
  });

  /* ---------------------------------------------- Fenêtre d'un LOAD (régressions) */

  const others = { e2: makeTrack('t2', { durationMs: 180_000 }), e3: makeTrack('t3', { durationMs: 180_000 }) };

  /** État désiré pour une autre entrée (e2 → piste t2, e3 → piste t3), au début du morceau. */
  function entry(entryId: 'e2' | 'e3', over: Partial<DesiredOutputState> = {}): DesiredOutputState {
    const t = others[entryId];
    return desired({ entryId, track: t, url: `/api/tracks/${t.id}/stream`, positionMs: 0, at: Date.now(), ...over });
  }

  it('LOAD : une réponse de l’ancienne session encore en vol (SEEK, double « Précédent ») n’est jamais prise pour le nouveau morceau', async () => {
    fake.holdRepliesOf.add('SEEK');
    fake.releaseHeldBeforeLoad = true; // la réponse au SEEK part juste avant le traitement du LOAD
    fake.interruptOnLoad = false; // pas d'IDLE/INTERRUPTED pour « sauver » le pilote : seule la règle du LOAD joue
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    driver.apply(desired({ seq: 2, seekSeq: 1, positionMs: 0, at: Date.now() }));
    await waitUntil(() => fake.ofType('SEEK').length === 1, 2000, 'SEEK');
    driver.apply(entry('e2', { seq: 3, seekSeq: 2 }));
    await waitUntil(() => isPlaying(signals, 'e2'), 2000, 'lecture e2');
    expect(fake.media?.mediaSessionId).toBe(2);

    driver.apply(entry('e2', { seq: 4, seekSeq: 2, playing: false, positionMs: 1000 }));
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(2);
    expect(fake.media?.playerState).toBe('PAUSED');
    driver.apply(entry('e2', { seq: 5, seekSeq: 2, playing: true, positionMs: 1000 }));
    await waitUntil(() => fake.media?.playerState === 'PLAYING', 2000, 'PLAY');

    fake.finish();
    await waitUntil(() => endedEntries(signals).length > 0, 2000, 'fin de e2');
    expect(endedEntries(signals)).toEqual(['e2']);
  });

  it('LOAD : diffusion de l’ancienne session juste avant, BUFFERING puis PLAYING abrégé : le nouveau morceau est suivi', async () => {
    fake.staleStatusBeforeLoad = true;
    fake.interruptOnLoad = false;
    fake.bufferingOnLoad = true;
    fake.delayMs.LOAD = 100;
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    driver.apply(entry('e2', { seq: 2, seekSeq: 1 }));
    await waitUntil(() => isPlaying(signals, 'e2'), 3000, 'lecture e2 (après BUFFERING)');
    driver.apply(entry('e2', { seq: 3, seekSeq: 1, playing: false }));
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(fake.media?.mediaSessionId);
    expect(fake.media?.playerState).toBe('PAUSED');
  });

  it('LOAD : « Suivant » deux fois pendant le chargement → seule la réponse au dernier LOAD compte', async () => {
    fake.delayMs.LOAD = 150;
    fake.interruptOnLoad = false;
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    driver.apply(entry('e2', { seq: 2, seekSeq: 1 }));
    driver.apply(entry('e3', { seq: 3, seekSeq: 2 }));
    await waitUntil(() => fake.ofType('LOAD').length === 3, 2000, '3 LOAD');
    await waitUntil(() => isPlaying(signals, 'e3'), 2000, 'lecture e3');
    expect(isPlaying(signals, 'e2')).toBe(false);
    driver.apply(entry('e3', { seq: 4, seekSeq: 2, playing: false }));
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(3);
    fake.finish();
    await waitUntil(() => endedEntries(signals).length > 0, 2000, 'fin');
    expect(endedEntries(signals)).toEqual(['e3']);
  });

  it('LOAD : Suivant puis Précédent pendant le chargement (A → B → A) → l’enceinte finit sur A', async () => {
    fake.delayMs.LOAD = 150; // (avec IDLE/INTERRUPTED de chaque session remplacée, comme un vrai récepteur)
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    const from = signals.length;
    driver.apply(entry('e2', { seq: 2, seekSeq: 1 }));
    driver.apply(desired({ seq: 3, seekSeq: 2, positionMs: 0, at: Date.now() })); // retour à e1
    await waitUntil(() => fake.ofType('LOAD').length === 3, 2000, 'LOAD de A');
    await waitUntil(() => isPlaying(signals, 'e1', from), 2000, 'A rejoué');
    await new Promise((r) => setTimeout(r, 100));
    expect((fake.media?.media as { contentId: string }).contentId).toBe('http://192.168.1.67:4747/api/tracks/t1/stream');
    expect(isPlaying(signals, 'e2')).toBe(false);
  });

  it('libérée pendant un LOAD → pause dès la réponse, puis connexion fermée (jamais deux enceintes à la fois)', async () => {
    fake.delayMs.LOAD = 300;
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD envoyé');
    driver.release(); // bascule sur une autre sortie pendant le chargement
    const count = signals.length;
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE à la réponse du LOAD');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(fake.media?.mediaSessionId);
    expect(fake.media?.playerState).toBe('PAUSED');
    await waitUntil(() => fake.connectionCount === 0, 2000, 'connexion fermée');
    expect(signals.length).toBe(count); // plus la sortie active : plus aucun signal
  });

  it('oubliée ou serveur arrêté pendant un LOAD → appli de réception arrêtée, rien ne joue', async () => {
    fake.delayMs.LOAD = 300;
    const { driver } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD envoyé');
    driver.dispose();
    await waitUntil(() => fake.ofType('STOP', NS.receiver).length === 1, 2000, 'STOP du récepteur');
    expect(fake.ofType('STOP', NS.receiver)[0]!.data.sessionId).toBe('session-1');
    await new Promise((r) => setTimeout(r, 400));
    expect(fake.app).toBeNull();
    expect(fake.media).toBeNull();
  });

  it('libérée pendant le lancement de l’appli → l’appli lancée est refermée, aucun LOAD', async () => {
    fake.launchDelayMs = 300;
    const { driver } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => fake.ofType('LAUNCH').length === 1, 3000, 'LAUNCH');
    driver.release();
    await waitUntil(() => fake.ofType('STOP', NS.receiver).length === 1, 2000, 'STOP de l’appli lancée');
    expect(fake.app).toBeNull();
    expect(fake.ofType('LOAD')).toHaveLength(0);
    await waitUntil(() => fake.connectionCount === 0, 2000, 'connexion fermée');
  });

  it('commande refusée (session média inconnue) → état complet redemandé, session recalée, commande rejouée', async () => {
    const { driver, signals } = makeDriver({ pollMs: 60_000 }); // pas de sondage : seul le refus déclenche le recalage
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    const statusRequests = () => fake.ofType('GET_STATUS', NS.media).filter((m) => m.data.mediaSessionId === undefined).length;
    const before = statusRequests();
    fake.renumberMedia(); // l'enceinte passe en session 2 sans rien diffuser
    driver.apply(desired({ seq: 2, playing: false, positionMs: 20_000 }));
    await waitUntil(() => fake.ofType('PAUSE').length === 2, 2000, 'PAUSE rejoué');
    expect(fake.ofType('PAUSE').map((m) => m.data.mediaSessionId)).toEqual([1, 2]);
    expect(fake.media?.playerState).toBe('PAUSED');
    expect(statusRequests()).toBeGreaterThan(before);
    fake.finish();
    await waitUntil(() => endedEntries(signals).length > 0, 2000, 'fin');
    expect(endedEntries(signals)).toEqual(['e1']);
  });

  it('sondage : session média remplacée sans diffusion → recalage, les commandes suivantes visent la bonne session', async () => {
    const { driver, signals } = makeDriver();
    driver.activate(desired());
    await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
    fake.renumberMedia();
    const polls = fake.ofType('GET_STATUS', NS.media).length;
    await waitUntil(() => fake.ofType('GET_STATUS', NS.media).length >= polls + 2, 2000, 'deux sondages');
    driver.apply(desired({ seq: 2, playing: false, positionMs: 20_000 }));
    await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    expect(fake.ofType('PAUSE')[0]!.data.mediaSessionId).toBe(2);
    expect(fake.media?.playerState).toBe('PAUSED');
  });

  it('nouvelle adresse (updateDevice) → connexion coupée, « connecting » remonté, reprise sur la nouvelle adresse', async () => {
    const other = new FakeCastDevice();
    await other.start();
    try {
      const { driver, signals, states } = makeDriver();
      driver.activate(desired());
      await waitUntil(() => isPlaying(signals, 'e1'), 3000, 'lecture e1');
      driver.updateDevice({ ...known(), port: other.port });
      await waitUntil(() => other.ofType('LOAD').length === 1, 3000, 'LOAD sur la nouvelle adresse');
      expect(states()).toEqual(['connecting', 'ready', 'connecting', 'ready']);
      expect(other.ofType('LAUNCH')).toHaveLength(1);
      expect(driver.info.port).toBe(other.port);
      await waitUntil(() => fake.connectionCount === 0, 2000, 'ancienne connexion fermée');
    } finally {
      await other.close();
    }
  });
});

/* -------------------------------------------------------------- Découverte */

describe('Cast : découverte et registre des enceintes', () => {
  let fake: FakeCastDevice;
  beforeEach(async () => {
    fake = new FakeCastDevice();
    await fake.start();
  });
  afterEach(async () => {
    await fake.close();
  });

  it('eureka_info : nom, identifiant normalisé, modèle (formats de firmware variés)', async () => {
    expect(await fetchEurekaInfo('127.0.0.1', { port: fake.httpPort, tlsPort: null })).toEqual({
      name: 'Enceinte Test',
      uuid: '1234567890abcdef1234567890abcdef',
      model: 'Fake Cast',
    });
    expect(parseEurekaInfo({ name: 'Salon', ssdp_udn: 'AAAA1111-2222-3333-4444-555566667777' })).toEqual({
      name: 'Salon',
      uuid: 'aaaa1111222233334444555566667777',
      model: null,
    });
    expect(parseEurekaInfo({})).toBeNull();
    expect(normalizeCastId('uuid:12345678-90AB-cdef-1234-567890abcdef')).toBe('1234567890abcdef1234567890abcdef');
    // Seuls les identifiants Cast (32 chiffres hexadécimaux) : pas de nom de service mDNS ni de chaîne quelconque.
    expect(normalizeCastId('JBL-Link-Music-1234567890abcdef1234567890abcdef')).toBeNull();
    expect(normalizeCastId('deadbeef00000001')).toBeNull();
    expect(normalizeCastId('zz34567890abcdef1234567890abcdef')).toBeNull();
  });

  it('balayage : port 8009 ouvert puis identification', async () => {
    const found = await scanForCastDevices({
      hosts: ['127.0.0.1'],
      port: fake.port,
      eurekaPort: fake.httpPort,
      eurekaTlsPort: null,
      timeoutMs: 300,
    });
    expect(found).toEqual([
      { host: '127.0.0.1', port: fake.port, info: { name: 'Enceinte Test', uuid: '1234567890abcdef1234567890abcdef', model: 'Fake Cast' } },
    ]);
  });

  it('préfixes balayés : /24 privés locaux + celui de l’URL publique (jamais une IP publique)', async () => {
    expect(await scanPrefixes('http://192.168.1.67:4747')).toContain('192.168.1');
    expect(await scanPrefixes('http://8.8.8.8:4747')).not.toContain('8.8.8');
  });

  it('registre : ajout manuel, persistance kv, fusion des devices.report, suppression', async () => {
    const ctx = testContext();
    const opts = {
      probeIntervalMs: 0,
      castTiming: FAST,
      discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, hosts: () => ['127.0.0.1'], allowLoopback: true },
    };
    const m = new OutputManager(ctx, opts);
    const dev = await m.addCast('127.0.0.1');
    expect(dev).toMatchObject({
      id: 'cast:1234567890abcdef1234567890abcdef',
      kind: 'cast',
      name: 'Enceinte Test',
      model: 'Fake Cast',
      host: '127.0.0.1',
      online: true,
      supportsVolume: true,
    });
    expect(kvGet<KnownCastDevice[]>(ctx.db, 'outputs.cast')).toMatchObject([{ uuid: '1234567890abcdef1234567890abcdef', port: fake.port }]);

    const reloaded = new OutputManager(ctx, opts);
    expect(reloaded.list().map((d) => d.id)).toEqual([dev.id]);

    await m.reportCastDevices([{ uuid: '1234567890ABCDEF1234567890ABCDEF', name: 'Bureau', host: '127.0.0.1', port: fake.port, model: 'JBL Link Music' }]);
    expect(m.list()).toHaveLength(1);
    // Nom de l'appareil rafraîchi ; le modèle identifié par le serveur (eureka_info) n'est pas remplacé par un client.
    expect(m.list()[0]).toMatchObject({ name: 'Bureau', model: 'Fake Cast', online: true });

    const scanned = await m.scan();
    expect(scanned.map((d) => d.id)).toEqual([dev.id]);

    await expect(m.addCast('pas une adresse !')).rejects.toMatchObject({ code: 'bad_request' });
    m.remove(dev.id);
    expect(m.list()).toEqual([]);
    expect(kvGet(ctx.db, 'outputs.cast')).toEqual([]);
    await m.stop();
    await reloaded.stop();
  });

  it('devices.report : identifiant invalide, adresse publique ou boucle refusés ; nouvelle enceinte seulement si elle répond et s’identifie ; plafond', async () => {
    const ctx = testContext();
    const discovery = { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, allowLoopback: true };
    const m = new OutputManager(ctx, { probeIntervalMs: 0, castTiming: FAST, discovery });
    const report = (over: Record<string, unknown>) =>
      m.reportCastDevices([{ uuid: FAKE_UUID, name: 'Vue en mDNS', host: '127.0.0.1', port: fake.port, model: null, ...over } as never]);
    try {
      await report({ uuid: `JBL-Link-Music-${FAKE_UUID}` }); // repli « service.name » du client : refusé
      await report({ uuid: 'deadbeef00000001' });
      await report({ host: '8.8.8.8' });
      await report({ host: 'enceinte.local' });
      expect(m.list()).toEqual([]);
      // Identifiant valide mais contredit par l'appareil lui-même (eureka_info) : refusé.
      await report({ uuid: 'aaaaaaaabbbbbbbbccccccccdddddddd' });
      expect(m.list()).toEqual([]);
      await report({});
      expect(m.list()).toEqual([expect.objectContaining({ id: `cast:${FAKE_UUID}`, name: 'Vue en mDNS', online: true })]);
      expect(kvGet<KnownCastDevice[]>(ctx.db, 'outputs.cast')).toHaveLength(1);

      // Sans l'option de test, la boucle locale n'est jamais une adresse d'enceinte.
      const strict = new OutputManager(testContext(), { probeIntervalMs: 0, castTiming: FAST, discovery: { ...discovery, allowLoopback: false } });
      await strict.reportCastDevices([{ uuid: FAKE_UUID, name: 'x', host: '127.0.0.1', port: fake.port, model: null }]);
      expect(strict.list()).toEqual([]);
      await strict.stop();

      // Une enceinte annoncée mais qui ne répond pas n'est pas ajoutée.
      const closed = new FakeCastDevice();
      await closed.start();
      const closedPort = closed.port;
      await closed.close();
      const m2 = new OutputManager(testContext(), { probeIntervalMs: 0, castTiming: FAST, discovery: { ...discovery, eurekaPort: closedPort } });
      await m2.reportCastDevices([{ uuid: 'aaaaaaaabbbbbbbbccccccccdddddddd', name: 'Fantôme', host: '127.0.0.1', port: closedPort, model: null }]);
      expect(m2.list()).toEqual([]);
      await m2.stop();

      // Registre plein : rien de plus.
      const ctx3 = testContext();
      kvSet(
        ctx3.db,
        'outputs.cast',
        Array.from({ length: MAX_CAST_DEVICES }, (_, i) => ({
          uuid: `${String(i).padStart(2, '0')}${'0'.repeat(30)}`,
          name: `Enceinte ${i}`,
          host: `192.168.1.${i + 100}`,
          port: 8009,
          model: null,
          addedAt: 0,
          lastSeenAt: 0,
        })),
      );
      const m3 = new OutputManager(ctx3, { probeIntervalMs: 0, castTiming: FAST, discovery });
      expect(m3.list()).toHaveLength(MAX_CAST_DEVICES);
      await m3.reportCastDevices([{ uuid: FAKE_UUID, name: 'En trop', host: '127.0.0.1', port: fake.port, model: null }]);
      expect(m3.list()).toHaveLength(MAX_CAST_DEVICES);
      await expect(m3.addCast('127.0.0.1')).rejects.toMatchObject({ code: 'conflict' });
      await m3.stop();
    } finally {
      await m.stop();
    }
  });

  it('devices.report : changement d’adresse seulement si l’ancienne ne s’identifie plus et que la nouvelle confirme l’identité ; nom choisi conservé', async () => {
    const ctx = testContext();
    // Connue à une ancienne adresse (127.0.0.2 : plus rien n'y répond), avec un nom choisi par l'utilisateur.
    kvSet(ctx.db, 'outputs.cast', [
      { uuid: FAKE_UUID, name: 'Ma JBL', nameSource: 'user', host: '127.0.0.2', port: fake.port, model: null, addedAt: 1, lastSeenAt: 1 },
    ]);
    const discovery = { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, allowLoopback: true };
    const m = new OutputManager(ctx, { probeIntervalMs: 0, castTiming: FAST, discovery });
    try {
      await m.reportCastDevices([{ uuid: FAKE_UUID, name: 'Nom mDNS', host: '127.0.0.1', port: fake.port, model: 'JBL Link Music' }]);
      const d = m.castDriver(`cast:${FAKE_UUID}`)!;
      expect(d.info).toMatchObject({ host: '127.0.0.1', port: fake.port, name: 'Ma JBL', nameSource: 'user', model: 'JBL Link Music' });
      expect(kvGet<KnownCastDevice[]>(ctx.db, 'outputs.cast')).toMatchObject([{ host: '127.0.0.1', name: 'Ma JBL' }]);
      // L'adresse actuelle s'identifie toujours comme cette enceinte : un rapport vers une autre adresse est ignoré.
      await m.reportCastDevices([{ uuid: FAKE_UUID, name: 'Nom mDNS', host: '10.255.255.1', port: 8009, model: null }]);
      expect(d.info).toMatchObject({ host: '127.0.0.1', port: fake.port });
    } finally {
      await m.stop();
    }
  });

  it('ajout manuel : seulement une IPv4 du réseau local ; port non standard sans identification Cast refusé ; même message port ouvert ou fermé', async () => {
    const strict = new OutputManager(testContext(), { probeIntervalMs: 0, discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null } });
    await expect(strict.addCast('127.0.0.1')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(strict.addCast('localhost')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(strict.addCast('8.8.8.8')).rejects.toMatchObject({ code: 'bad_request' });
    await expect(strict.addCast('169.254.10.20')).rejects.toMatchObject({ code: 'bad_request' });
    await strict.stop();

    // Aucun service eureka_info à l'adresse : un port non standard n'est même pas sondé, et la réponse est la même
    // que le port soit ouvert (ici le serveur HTTP du faux appareil) ou fermé.
    const closed = new FakeCastDevice();
    await closed.start();
    const closedPort = closed.port;
    await closed.close();
    const m = new OutputManager(testContext(), {
      probeIntervalMs: 0,
      discovery: { castPort: fake.port, eurekaPort: closedPort, eurekaTlsPort: null, allowLoopback: true },
    });
    const open = await m.addCast(`127.0.0.1:${fake.httpPort}`).catch((e: unknown) => e);
    const shut = await m.addCast(`127.0.0.1:${closedPort}`).catch((e: unknown) => e);
    expect(open).toMatchObject({ code: 'unavailable', message: "Aucune enceinte Cast ne répond à l'adresse 127.0.0.1." });
    expect(shut).toMatchObject({ code: 'unavailable', message: "Aucune enceinte Cast ne répond à l'adresse 127.0.0.1." });
    expect(m.list()).toEqual([]);
    await m.stop();

    // Nom choisi à l'ajout : jamais écrasé par la découverte.
    const named = new OutputManager(testContext(), {
      probeIntervalMs: 0,
      castTiming: FAST,
      discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, hosts: () => ['127.0.0.1'], allowLoopback: true },
    });
    const dev = await named.addCast('127.0.0.1', 'Ma JBL');
    expect(dev).toMatchObject({ id: `cast:${FAKE_UUID}`, name: 'Ma JBL' });
    await named.scan();
    expect(named.list()[0]).toMatchObject({ name: 'Ma JBL' });
    await named.stop();
  });

  it('URL publique : réglage serveur sinon configuration', () => {
    const ctx = testContext();
    const m = new OutputManager(ctx, { probeIntervalMs: 0 });
    expect(m.publicUrl()).toBe('http://192.168.1.67:4747');
    kvSet(ctx.db, 'server.settings', { publicUrl: 'http://10.0.0.5:4747/' });
    expect(m.publicUrl()).toBe('http://10.0.0.5:4747');
  });

  it('types MIME annoncés selon le codec', () => {
    expect(mimeForCodec('mp3')).toBe('audio/mpeg');
    expect(mimeForCodec('FLAC')).toBe('audio/flac');
    expect(mimeForCodec('aac')).toBe('audio/mp4');
    expect(mimeForCodec('alac')).toBe('audio/mp4');
    expect(mimeForCodec('opus')).toBe('audio/ogg');
    expect(mimeForCodec('vorbis')).toBe('audio/ogg');
    expect(mimeForCodec('wav')).toBe('audio/wav');
  });
});

/* ------------------------------------------------- Salon + Cast, bout à bout */

describe('Salon → enceinte Cast (faux appareil), bout à bout', () => {
  it('transfert vers la Cast, lecture, enchaînement à la fin naturelle, pause', async () => {
    const fake = new FakeCastDevice();
    await fake.start();
    const lea = profile('p-lea', 'Léa');
    const lib = new FakeLibrary([makeTrack('t1'), makeTrack('t2')]);
    const ctx = testContext({ library: lib, profiles: [lea] });
    const outputs = createOutputService(ctx, {
      probeIntervalMs: 0,
      castTiming: FAST,
      discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, allowLoopback: true },
    }) as OutputManager;
    ctx.outputs = outputs;
    const session = createSessionService(ctx, { leaveGraceMs: 0 }) as SessionRuntime;
    ctx.session = session;
    try {
      await outputs.start();
      await session.start();
      const dev = await outputs.addCast('127.0.0.1');
      await session.command(actor(lea), { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' });
      expect(session.getState().playback.status).toBe('loading'); // aucune sortie encore
      await session.command(actor(lea), { type: 'output', outputId: dev.id });
      await waitUntil(() => fake.ofType('LOAD').length === 1, 3000, 'LOAD');
      const load = fake.ofType('LOAD')[0]!.data as { media: { contentId: string }; currentTime: number };
      expect(load.media.contentId).toBe('http://192.168.1.67:4747/api/tracks/t1/stream');
      expect(load.currentTime).toBeLessThan(1);
      await waitUntil(() => session.getState().playback.status === 'playing', 2000, 'Salon en lecture');
      expect(session.getState()).toMatchObject({ outputId: dev.id, outputState: 'ready' });
      expect(session.getState().playback.volume).toBe(0.35);

      fake.finish();
      await waitUntil(() => fake.ofType('LOAD').length === 2, 3000, '2e LOAD');
      expect((fake.ofType('LOAD')[1]!.data.media as { contentId: string }).contentId).toBe(
        'http://192.168.1.67:4747/api/tracks/t2/stream',
      );
      expect(session.getState().current?.track.id).toBe('t2');
      expect(lib.plays).toEqual([{ trackId: 't1', profileId: 'p-lea', source: 'session', context: null }]);

      await session.command(actor(lea), { type: 'pause' });
      await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE');
    } finally {
      await session.stop();
      await outputs.stop();
      await fake.close();
    }
  });

  it('DELETE /api/devices/:id sur l’enceinte active : Salon sans sortie et en pause, enceinte mise en pause, registre à jour', async () => {
    const fake = new FakeCastDevice();
    await fake.start();
    const lea = profile('p-lea', 'Léa');
    const lib = new FakeLibrary([makeTrack('t1'), makeTrack('t2')]);
    const ctx = testContext({ library: lib, profiles: [lea] });
    const outputs = createOutputService(ctx, {
      probeIntervalMs: 0,
      castTiming: FAST,
      discovery: { castPort: fake.port, eurekaPort: fake.httpPort, eurekaTlsPort: null, allowLoopback: true },
    }) as OutputManager;
    ctx.outputs = outputs;
    const session = createSessionService(ctx, { leaveGraceMs: 0 }) as SessionRuntime;
    ctx.session = session;
    const app = Fastify({ logger: false });
    await app.register(websocket);
    app.setErrorHandler((err: unknown, _req, reply) => {
      if (isEundemError(err)) return reply.status(err.status).send(err.toJSON());
      return reply.status(500).send({ error: { code: 'internal', message: String(err) } });
    });
    await registerSessionRoutes(app, ctx);
    try {
      await outputs.start();
      await session.start();
      const dev = await outputs.addCast('127.0.0.1');
      await session.command(actor(lea), { type: 'enqueue', trackIds: ['t1', 't2'], position: 'last' });
      await session.command(actor(lea), { type: 'output', outputId: dev.id });
      await waitUntil(() => session.getState().playback.status === 'playing', 3000, 'Salon en lecture');
      const url = `/api/devices/${encodeURIComponent(dev.id)}`;
      expect((await app.inject({ method: 'DELETE', url })).statusCode).toBe(401);
      const res = await app.inject({ method: 'DELETE', url, headers: { [HEADER_ADMIN]: ADMIN_TOKEN, [HEADER_PROFILE]: 'p-lea' } });
      expect(res.statusCode).toBe(200);
      expect(session.getState()).toMatchObject({ outputId: null, outputState: 'none' });
      expect(session.getState().playback.status).toBe('paused');
      await waitUntil(() => fake.ofType('PAUSE').length === 1, 2000, 'PAUSE envoyé à l’enceinte');
      expect(fake.media?.playerState).toBe('PAUSED');
      expect(outputs.list()).toEqual([]);
      expect(kvGet(ctx.db, 'outputs.cast')).toEqual([]);
      expect(session.events().at(-1)?.text).toBe('Léa a coupé la sortie du Salon');
    } finally {
      await session.stop();
      await outputs.stop();
      await app.close();
      await fake.close();
    }
  });
});
