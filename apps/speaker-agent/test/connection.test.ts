import { PROTOCOL_VERSION, type ClientMessage } from '@eundem/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EundemConnection, type SocketFactory, type SocketHandlers } from '../src/connection.js';
import { silentLogger } from '../src/log.js';
import { makeSession } from './helpers/fake-eundem.js';
import { sleep, waitUntil } from './helpers/util.js';

const realNow = Date.now.bind(Date);
/** Horloge du faux serveur : 5 s d'avance sur l'heure réelle, jamais affectée par les faux sauts de Date.now. */
const serverClock = (): number => realNow() + 5000;

interface FakeSocket {
  handlers: SocketHandlers;
  sent: ClientMessage[];
  closed: boolean;
}

/** Transport en mémoire : répond au hello (welcome) et aux pings (pong, avec un clientTime faussé exprès). */
function fakeTransport(): { factory: SocketFactory; sockets: FakeSocket[] } {
  const sockets: FakeSocket[] = [];
  const factory: SocketFactory = (_url, handlers) => {
    const s: FakeSocket = { handlers, sent: [], closed: false };
    sockets.push(s);
    const reply = (msg: object): void => {
      setTimeout(() => {
        if (!s.closed) handlers.onMessage(JSON.stringify(msg));
      }, 2);
    };
    setTimeout(() => handlers.onOpen(), 1);
    return {
      send(data: string) {
        const msg = JSON.parse(data) as ClientMessage;
        s.sent.push(msg);
        if (msg.t === 'hello') {
          reply({
            t: 'welcome',
            protocol: PROTOCOL_VERSION,
            serverVersion: 'test',
            serverTime: serverClock(),
            clientId: 'c1',
            profile: null,
            session: makeSession(null),
            devices: [],
            events: [],
            libraryStats: { tracks: 0, albums: 0, artists: 0, genres: 0, playlists: 0, durationMs: 0, sizeBytes: 0 },
          });
        } else if (msg.t === 'ping') {
          reply({ t: 'pong', id: msg.id, clientTime: 0, serverTime: serverClock() });
        }
      },
      close() {
        s.closed = true;
      },
    };
  };
  return { factory, sockets };
}

let conn: EundemConnection | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  conn?.stop();
  conn = null;
});

function start() {
  const { factory, sockets } = fakeTransport();
  const c = new EundemConnection({
    serverUrl: 'http://srv:4747',
    deviceId: 'rpi-test',
    deviceName: 'Raspberry du salon',
    appVersion: 'test',
    output: { name: 'Raspberry du salon', supportsVolume: true },
    log: silentLogger,
    socketFactory: factory,
    timings: { pingIntervalMs: 20, startupPings: 3, startupPingSpacingMs: 5, livenessTimeoutMs: 400, connectTimeoutMs: 1000 },
  });
  conn = c;
  const disconnects: string[] = [];
  c.on('disconnected', (reason) => disconnects.push(reason));
  c.start();
  return { c, sockets, disconnects };
}

describe('EundemConnection — horloge', () => {
  it('mesure le décalage via l’identifiant du ping, sur l’horloge monotone (clientTime renvoyé ignoré)', async () => {
    const { c } = start();
    await waitUntil(() => c.connected && c.clock.sampleCount >= 3, { message: 'mesures' });
    expect(Math.abs(c.serverNow() - serverClock())).toBeLessThan(30);
  });

  it("un saut de l'heure système ne fausse ni l'heure serveur estimée ni la détection de connexion morte", async () => {
    const { c, sockets, disconnects } = start();
    await waitUntil(() => c.connected && c.clock.sampleCount >= 3, { message: 'mesures' });
    for (const jump of [3 * 86_400_000, -2 * 3_600_000]) {
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + jump);
      // Juste après le saut, avant toute nouvelle mesure : l'heure serveur estimée n'a pas bougé.
      expect(Math.abs(c.serverNow() - serverClock())).toBeLessThan(30);
      await sleep(120); // plusieurs pings et vérifications de connexion morte
      expect(Math.abs(c.serverNow() - serverClock())).toBeLessThan(30);
      vi.restoreAllMocks();
    }
    expect(disconnects).toEqual([]);
    expect(sockets).toHaveLength(1);
    expect(c.connected).toBe(true);
  });

  it('serveur réellement muet : connexion abandonnée puis rétablie', async () => {
    const { c, sockets, disconnects } = start();
    await waitUntil(() => c.connected, { message: 'connexion' });
    // Le serveur ne répond plus à rien.
    sockets[0]!.closed = true;
    await waitUntil(() => disconnects.length === 1, { timeoutMs: 2000, message: 'abandon' });
    expect(disconnects[0]).toBe('serveur muet');
    await waitUntil(() => sockets.length === 2 && c.connected, { timeoutMs: 3000, message: 'reconnexion' });
  });
});
