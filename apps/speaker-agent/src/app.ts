/** Assemblage : connexion au serveur + contrôleur de sortie + lecteur. */
import type { ClockSync } from './clock.js';
import { EundemConnection, type ConnectionTimings, type SocketFactory } from './connection.js';
import { OutputController, type ControllerTimings } from './controller.js';
import type { Logger } from './log.js';
import type { PlayerBase } from './player.js';
import type { ReconcileOptions } from './reconcile.js';
import { AGENT_VERSION } from './version.js';

export interface SpeakerAgentOptions {
  serverUrl: string;
  /** Nom de la sortie (et de l'appareil) affiché dans l'appli. */
  name: string;
  deviceId: string;
  log: Logger;
  player: PlayerBase;
  appVersion?: string;
  socketFactory?: SocketFactory;
  clock?: ClockSync;
  connectionTimings?: Partial<ConnectionTimings>;
  controllerTimings?: Partial<ControllerTimings>;
  reconcileOptions?: Partial<ReconcileOptions>;
}

export class SpeakerAgent {
  /** Identifiant de sortie côté serveur. */
  readonly outputId: string;
  readonly connection: EundemConnection;
  readonly controller: OutputController;
  readonly player: PlayerBase;
  private started = false;

  constructor(opts: SpeakerAgentOptions) {
    this.outputId = `agent:${opts.deviceId}`;
    this.player = opts.player;
    this.connection = new EundemConnection({
      serverUrl: opts.serverUrl,
      deviceId: opts.deviceId,
      deviceName: opts.name,
      appVersion: opts.appVersion ?? AGENT_VERSION,
      output: { name: opts.name, supportsVolume: true },
      log: opts.log,
      socketFactory: opts.socketFactory,
      timings: opts.connectionTimings,
      clock: opts.clock,
    });
    this.controller = new OutputController({
      player: opts.player,
      send: (msg) => this.connection.send(msg),
      serverNow: () => this.connection.serverNow(),
      serverUrl: opts.serverUrl,
      log: opts.log,
      timings: opts.controllerTimings,
      reconcileOptions: opts.reconcileOptions,
    });
    this.connection.on('connected', (welcome, generation) => {
      this.controller.onConnected(generation);
      this.controller.onSession(welcome.session, this.outputId);
    });
    this.connection.on('disconnected', () => this.controller.onDisconnected());
    this.connection.on('message', (msg) => {
      if (msg.t === 'output.sync') this.controller.onSync(msg);
      else if (msg.t === 'session') this.controller.onSession(msg.state, this.outputId);
    });
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.player.start();
    this.connection.start();
  }

  async stop(): Promise<void> {
    this.controller.close();
    this.connection.stop();
    await this.player.close();
  }
}
