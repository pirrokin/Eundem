// Faux exécutable mpv (tests de supervision) : sert un protocole JSON IPC minimal sur --input-ipc-server=…
// et quitte sur la commande « quit ». Avec --fake-freeze : ne répond plus à set_property ni à quit et ignore
// SIGTERM (mpv figé : seul SIGKILL l'arrête).
import { createServer } from 'node:net';

const arg = process.argv.find((a) => a.startsWith('--input-ipc-server='));
if (!arg) {
  process.stderr.write('--input-ipc-server manquant\n');
  process.exit(2);
}
const ipcPath = arg.slice('--input-ipc-server='.length);
const frozen = process.argv.includes('--fake-freeze');
const props = { 'mpv-version': 'mpv 0.40.0 (faux processus)', pause: false, volume: 100, mute: false, 'idle-active': true };

const server = createServer((socket) => {
  socket.setEncoding('utf8');
  let buffer = '';
  socket.on('data', (chunk) => {
    buffer += chunk;
    let nl = buffer.indexOf('\n');
    while (nl >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      nl = buffer.indexOf('\n');
      if (!line) continue;
      const msg = JSON.parse(line);
      const [name, ...args] = Array.isArray(msg.command) ? msg.command : [msg.command.name];
      const send = (o) => socket.write(`${JSON.stringify({ request_id: msg.request_id, ...o })}\n`);
      if (frozen && (name === 'set_property' || name === 'quit')) continue;
      if (name === 'quit') {
        send({ error: 'success' });
        setTimeout(() => process.exit(0), 10);
      } else if (name === 'get_property') {
        const v = props[args[0]];
        send(v === undefined ? { error: 'property unavailable' } : { error: 'success', data: v });
      } else {
        send({ error: 'success' });
      }
    }
  });
  socket.on('error', () => undefined);
});
server.listen(ipcPath);
process.on('SIGTERM', () => {
  if (!frozen) process.exit(0);
});
