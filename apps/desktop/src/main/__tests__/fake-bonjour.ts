/**
 * Doublure de « bonjour-service » : reproduit la structure interne utilisée par discovery.ts (`server.mdns`, l'émetteur
 * multicast-dns sur lequel la vraie bibliothèque ne pose aucun écouteur « error »).
 * Usage : vi.mock('bonjour-service', () => import('./fake-bonjour')).
 */
import { EventEmitter } from 'node:events';

export class FakeBrowser extends EventEmitter {
  stopped = false;
  stop(): void {
    this.stopped = true;
  }
}

export class Bonjour {
  static instances: Bonjour[] = [];
  readonly server = { mdns: new EventEmitter() };
  readonly browsers: FakeBrowser[] = [];
  destroyed = false;

  constructor(
    readonly opts: unknown = {},
    readonly errorCallback?: (err: unknown) => void,
  ) {
    Bonjour.instances.push(this);
  }

  find(): FakeBrowser {
    const browser = new FakeBrowser();
    this.browsers.push(browser);
    return browser;
  }

  destroy(): void {
    this.destroyed = true;
  }
}
