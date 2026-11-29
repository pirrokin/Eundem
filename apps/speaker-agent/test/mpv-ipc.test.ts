import { unlink } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { MpvClosedError, MpvCommandError, MpvIpcClient, type MpvEvent } from '../src/mpv/ipc.js';
import { sleep, uniqueIpcPath, waitUntil } from './helpers/util.js';

interface RawServer {
  path: string;
  server: Server;
  sockets: Socket[];
  lines: unknown[];
  close(): Promise<void>;
}

/** Serveur IPC brut : `onLine` reçoit chaque message JSON du client. */
async function startServer(onLine: (socket: Socket, msg: { command: unknown; request_id: number }) => void, path = uniqueIpcPath('ipc')): Promise<RawServer> {
  const sockets: Socket[] = [];
  const lines: unknown[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    socket.setEncoding('utf8');
    let buffer = '';
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        const msg = JSON.parse(line) as { command: unknown; request_id: number };
        lines.push(msg);
        onLine(socket, msg);
        nl = buffer.indexOf('\n');
      }
    });
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(path, () => resolve()));
  return {
    path,
    server,
    sockets,
    lines,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (process.platform !== 'win32') await unlink(path).catch(() => undefined);
    },
  };
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const reply = (socket: Socket, payload: object): void => {
  socket.write(`${JSON.stringify(payload)}\n`);
};

describe('MpvIpcClient', () => {
  it('envoie des commandes avec request_id et résout avec « data »', async () => {
    const srv = await startServer((socket, msg) => {
      if (Array.isArray(msg.command) && msg.command[0] === 'get_property') reply(socket, { request_id: msg.request_id, error: 'success', data: 42.5 });
      else reply(socket, { request_id: msg.request_id, error: 'success', data: { playlist_entry_id: 7 } });
    });
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path);
    cleanups.push(() => client.close());

    await expect(client.getProperty('time-pos')).resolves.toBe(42.5);
    await expect(client.command({ name: 'loadfile', url: 'http://h/x', flags: 'append' })).resolves.toEqual({ playlist_entry_id: 7 });
    expect(srv.lines).toEqual([
      { command: ['get_property', 'time-pos'], request_id: 1 },
      { command: { name: 'loadfile', url: 'http://h/x', flags: 'append' }, request_id: 2 },
    ]);
  });

  it('associe les réponses aux requêtes même dans le désordre', async () => {
    const pending: Array<{ socket: Socket; id: number }> = [];
    const srv = await startServer((socket, msg) => {
      pending.push({ socket, id: msg.request_id });
      if (pending.length === 2) {
        reply(socket, { request_id: pending[1]!.id, error: 'success', data: 'deux' });
        reply(socket, { request_id: pending[0]!.id, error: 'success', data: 'un' });
      }
    });
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path);
    cleanups.push(() => client.close());
    const [a, b] = await Promise.all([client.getProperty('a'), client.getProperty('b')]);
    expect([a, b]).toEqual(['un', 'deux']);
  });

  it('rejette avec MpvCommandError quand mpv renvoie une erreur', async () => {
    const srv = await startServer((socket, msg) => reply(socket, { request_id: msg.request_id, error: 'property unavailable' }));
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path);
    cleanups.push(() => client.close());
    const err = await client.getProperty('duration').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MpvCommandError);
    expect((err as MpvCommandError).code).toBe('property unavailable');
    expect((err as MpvCommandError).command).toBe('get_property');
  });

  it('émet les événements et changements de propriété, même découpés ou groupés', async () => {
    const srv = await startServer((socket, msg) => reply(socket, { request_id: msg.request_id, error: 'success' }));
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path);
    cleanups.push(() => client.close());
    const events: MpvEvent[] = [];
    const props: Array<[string, unknown, number]> = [];
    client.on('event', (ev) => events.push(ev));
    client.on('property', (name, value, id) => props.push([name, value, id]));

    await expect(client.observe('time-pos')).resolves.toBe(1);
    await expect(client.observe('pause')).resolves.toBe(2);
    expect(srv.lines.slice(-2)).toEqual([
      { command: ['observe_property', 1, 'time-pos'], request_id: 1 },
      { command: ['observe_property', 2, 'pause'], request_id: 2 },
    ]);

    const socket = srv.sockets[0]!;
    const a = JSON.stringify({ event: 'property-change', id: 1, name: 'time-pos', data: 3.25 });
    const b = JSON.stringify({ event: 'start-file', playlist_entry_id: 4 });
    const c = JSON.stringify({ event: 'property-change', id: 1, name: 'time-pos' });
    socket.write(a.slice(0, 10));
    await sleep(10);
    socket.write(`${a.slice(10)}\n${b}\n${c}\n\nceci n'est pas du JSON\n`);
    await waitUntil(() => events.length === 3);
    expect(events.map((e) => e.event)).toEqual(['property-change', 'start-file', 'property-change']);
    expect(events[1]).toEqual({ event: 'start-file', playlist_entry_id: 4 });
    expect(props).toEqual([
      ['time-pos', 3.25, 1],
      ['time-pos', null, 1],
    ]);
  });

  it('rejette les commandes en attente et émet « close » quand mpv se ferme', async () => {
    const srv = await startServer(() => undefined);
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path);
    let closed = false;
    client.on('close', () => {
      closed = true;
    });
    const pending = client.getProperty('pause');
    await waitUntil(() => srv.sockets.length === 1 && srv.lines.length === 1);
    srv.sockets[0]!.destroy();
    await expect(pending).rejects.toBeInstanceOf(MpvClosedError);
    await waitUntil(() => closed);
    expect(client.isOpen).toBe(false);
    await expect(client.getProperty('pause')).rejects.toBeInstanceOf(MpvClosedError);
  });

  it('réessaie la connexion tant que mpv n’a pas créé son socket', async () => {
    const path = uniqueIpcPath('ipc-late');
    let srv: RawServer | null = null;
    setTimeout(() => {
      void startServer((socket, msg) => reply(socket, { request_id: msg.request_id, error: 'success', data: 'ok' }), path).then((s) => {
        srv = s;
      });
    }, 150);
    cleanups.push(async () => {
      await (srv as RawServer | null)?.close();
    });
    const client = await MpvIpcClient.connect(path, { timeoutMs: 3000, retryDelayMs: 20 });
    cleanups.push(() => client.close());
    await expect(client.getProperty('x')).resolves.toBe('ok');
  });

  it('abandonne après le délai de connexion', async () => {
    await expect(MpvIpcClient.connect(uniqueIpcPath('ipc-absent'), { timeoutMs: 120, retryDelayMs: 20 })).rejects.toThrow(/mpv injoignable/);
  });

  it('abandonne une commande sans réponse', async () => {
    const srv = await startServer(() => undefined);
    cleanups.push(() => srv.close());
    const client = await MpvIpcClient.connect(srv.path, { commandTimeoutMs: 50 });
    cleanups.push(() => client.close());
    await expect(client.getProperty('pause')).rejects.toThrow(/ne répond pas/);
  });

  it('peut être annulée pendant les tentatives de connexion', async () => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 50);
    await expect(MpvIpcClient.connect(uniqueIpcPath('ipc-abort'), { timeoutMs: 5000, retryDelayMs: 10, signal: ctrl.signal })).rejects.toThrow(/annulée/);
  });
});
