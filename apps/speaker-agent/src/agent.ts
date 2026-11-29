#!/usr/bin/env node
/**
 * eundem-speaker — agent enceinte sans écran.
 *   eundem-speaker --server http://192.168.1.67:4747 --name "Raspberry du salon" [--mpv /usr/bin/mpv]
 *                  [--device-id …] [--audio-device …] [--verbose]
 * Se déclare comme sortie du Salon auprès du serveur et joue ce que le Salon lui demande via mpv.
 */
import { SpeakerAgent } from './app.js';
import { USAGE, parseCli } from './cli.js';
import { defaultConfigDir, loadOrCreateDeviceId } from './device-id.js';
import { createLogger } from './log.js';
import { MpvPlayer } from './mpv/player.js';
import { errorMessage } from './util.js';
import { AGENT_VERSION } from './version.js';

async function main(): Promise<number> {
  const parsed = parseCli(process.argv.slice(2));
  if (parsed.kind === 'help') {
    process.stdout.write(USAGE);
    return 0;
  }
  if (parsed.kind === 'version') {
    process.stdout.write(`eundem-speaker ${AGENT_VERSION}\n`);
    return 0;
  }
  if (parsed.kind === 'error') {
    process.stderr.write(`${parsed.message}\n\n${USAGE}`);
    return 2;
  }
  const config = parsed.config;
  const log = createLogger({ verbose: config.verbose });

  let deviceId = config.deviceId;
  if (!deviceId) {
    const result = await loadOrCreateDeviceId(defaultConfigDir());
    deviceId = result.deviceId;
    if (result.source === 'created') log.info(`Identifiant d'appareil créé : ${deviceId} (${result.file}).`);
    if (result.source === 'ephemeral') {
      log.warn(`Impossible d'enregistrer l'identifiant d'appareil dans ${result.file} (${result.error}) : il changera au prochain démarrage.`);
    }
  }

  log.info(`Eundem — agent enceinte ${AGENT_VERSION} : « ${config.name} », serveur ${config.serverUrl}.`);
  log.debug(`Identifiant d'appareil : ${deviceId} (sortie agent:${deviceId}).`);

  const player = new MpvPlayer({
    log,
    spawn: true,
    mpvPath: config.mpvPath,
    audioDevice: config.audioDevice,
    verbose: config.verbose,
  });
  const agent = new SpeakerAgent({ serverUrl: config.serverUrl, name: config.name, deviceId, log, player });

  process.on('unhandledRejection', (reason) => log.error(`Erreur inattendue : ${errorMessage(reason)}`));

  const signal = await new Promise<NodeJS.Signals>((resolve) => {
    process.once('SIGINT', () => resolve('SIGINT'));
    process.once('SIGTERM', () => resolve('SIGTERM'));
    agent.start();
  });
  log.info(`Arrêt de l'agent (${signal})…`);
  setTimeout(() => {
    log.warn('Arrêt forcé.');
    process.exit(1);
  }, 5000).unref();
  await agent.stop();
  return 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`Erreur fatale : ${errorMessage(err)}\n`);
    process.exit(1);
  },
);
