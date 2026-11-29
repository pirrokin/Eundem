/**
 * Découverte des enceintes Chromecast du réseau local en mDNS (_googlecast._tcp) avec bonjour-service.
 * Le serveur, derrière le NAT du conteneur, ne les voit pas toujours : le renderer relaie cette liste
 * (message devices.report). Chaque balayage recrée le navigateur mDNS pour obtenir des réponses fraîches ;
 * un appareil disparaît après deux balayages sans réponse (ou à son message d'au revoir).
 */
import { EventEmitter } from 'node:events';
import { Bonjour, type Browser, type Service } from 'bonjour-service';
import type { CastDeviceReport } from '@eundem/shared';
import { createLogger, errorMessage } from './log';

const log = createLogger('découverte');

const RESCAN_INTERVAL_MS = 5 * 60_000;
const PRUNE_DELAY_MS = 10_000;
const EMIT_DELAY_MS = 200;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

interface Seen {
  report: CastDeviceReport;
  seenAt: number;
}

function txtValue(service: Service, key: string): string | null {
  const txt: unknown = service.txt;
  if (typeof txt !== 'object' || txt === null) return null;
  const value = (txt as Record<string, unknown>)[key];
  if (typeof value === 'string') return value.trim() || null;
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8').trim() || null;
  return null;
}

/**
 * Émetteur multicast-dns interne de bonjour-service (`server.mdns`). La bibliothèque n'y pose aucun écouteur
 * « error » et n'appelle son errorCallback que pour les réponses publiées : une liaison impossible sur UDP 5353 (port
 * exclu par Hyper-V/WinNAT, socket exclusif d'un autre logiciel) deviendrait une exception non gérée.
 */
function mdnsEmitter(bonjour: Bonjour): EventEmitter | null {
  const server: unknown = (bonjour as unknown as { server?: unknown }).server;
  const mdns: unknown = typeof server === 'object' && server !== null ? (server as { mdns?: unknown }).mdns : null;
  return mdns instanceof EventEmitter ? mdns : null;
}

export function toCastReport(service: Service): CastDeviceReport | null {
  const host = service.addresses?.find((address) => IPV4.test(address)) ?? service.referer?.address ?? service.host;
  if (!host || !service.port) return null;
  const uuid = txtValue(service, 'id') ?? service.name;
  if (!uuid) return null;
  return {
    uuid,
    name: txtValue(service, 'fn') ?? service.name ?? 'Enceinte Cast',
    host,
    port: service.port,
    model: txtValue(service, 'md'),
  };
}

export class CastDiscovery {
  private bonjour: Bonjour | null = null;
  private browser: Browser | null = null;
  private readonly devices = new Map<string, Seen>();
  private scanStartedAt = 0;
  private previousScanAt = 0;
  private rescanTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private emitTimer: NodeJS.Timeout | null = null;
  private lastEmitted = '';
  private forceNext = false;
  private failed = false;
  /** Avertissements mDNS déjà journalisés (multicast-dns en répète certains toutes les 5 s, par interface). */
  private readonly warnings = new Set<string>();

  constructor(private readonly onDevices: (devices: CastDeviceReport[]) => void) {}

  /** La découverte a été coupée (socket mDNS inutilisable). */
  get disabled(): boolean {
    return this.failed;
  }

  get list(): CastDeviceReport[] {
    return [...this.devices.values()]
      .map((seen) => seen.report)
      .sort((a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' }));
  }

  start(): void {
    if (this.bonjour || this.failed) return;
    try {
      const bonjour = new Bonjour({}, (err: unknown) => this.onSocketError(err));
      this.bonjour = bonjour;
      // La liaison du socket est asynchrone : ses erreurs arrivent après ce constructeur, sur l'émetteur interne.
      const mdns = mdnsEmitter(bonjour);
      if (mdns) {
        mdns.on('error', (err: unknown) => this.onSocketError(err));
        mdns.on('warning', (err: unknown) => this.onSocketWarning(err));
      } else {
        log.warn('bonjour-service a changé de structure : erreurs du socket mDNS non surveillées');
      }
    } catch (err) {
      this.onSocketError(err);
      return;
    }
    if (this.failed) return;
    this.scan();
    this.rescanTimer = setInterval(() => this.scan(), RESCAN_INTERVAL_MS);
    this.rescanTimer.unref();
  }

  /** Relance une recherche et renvoie tout de suite la liste connue (pour un renderer qui vient de s'abonner). */
  refresh(): void {
    this.emit(true);
    if (!this.bonjour && !this.failed) this.start();
    else this.scan();
  }

  stop(): void {
    for (const timer of [this.rescanTimer, this.pruneTimer, this.emitTimer]) if (timer) clearTimeout(timer);
    this.rescanTimer = this.pruneTimer = this.emitTimer = null;
    try {
      this.browser?.stop();
      this.bonjour?.destroy();
    } catch {
      /* fermeture best effort */
    }
    this.browser = null;
    this.bonjour = null;
  }

  private onSocketError(err: unknown): void {
    if (this.failed) return;
    log.warn('mDNS indisponible : découverte Chromecast désactivée', err);
    this.failed = true;
    this.stop();
  }

  private onSocketWarning(err: unknown): void {
    const message = errorMessage(err);
    if (this.warnings.has(message)) return;
    this.warnings.add(message);
    log.warn(`mDNS : ${message}`);
  }

  private scan(): void {
    const bonjour = this.bonjour;
    if (!bonjour) return;
    // Évite de reconstruire le navigateur en rafale si l'interface appelle refresh() à chaque affichage.
    if (this.browser && Date.now() - this.scanStartedAt < 3000) return;
    try {
      this.browser?.stop();
      this.previousScanAt = this.scanStartedAt;
      this.scanStartedAt = Date.now();
      const browser = bonjour.find({ type: 'googlecast', protocol: 'tcp' });
      browser.on('up', (service) => this.upsert(service));
      browser.on('srv-update', (service) => this.upsert(service));
      browser.on('txt-update', (service) => this.upsert(service));
      browser.on('down', (service) => this.removeService(service));
      this.browser = browser;
    } catch (err) {
      log.warn('recherche mDNS impossible', err);
      return;
    }
    if (this.pruneTimer) clearTimeout(this.pruneTimer);
    this.pruneTimer = setTimeout(() => this.prune(), PRUNE_DELAY_MS);
    this.pruneTimer.unref();
  }

  private upsert(service: Service): void {
    const report = toCastReport(service);
    if (!report) return;
    this.devices.set(report.uuid, { report, seenAt: Date.now() });
    this.emit();
  }

  private removeService(service: Service): void {
    const report = toCastReport(service);
    if (report && this.devices.delete(report.uuid)) this.emit();
  }

  /** Retire ce qui n'a répondu ni à ce balayage ni au précédent. */
  private prune(): void {
    const threshold = this.previousScanAt || this.scanStartedAt;
    let removed = false;
    for (const [uuid, seen] of this.devices) {
      if (seen.seenAt < threshold) {
        this.devices.delete(uuid);
        removed = true;
      }
    }
    if (removed) this.emit();
  }

  private emit(force = false): void {
    this.forceNext ||= force;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      const list = this.list;
      const signature = JSON.stringify(list);
      if (!this.forceNext && signature === this.lastEmitted) return;
      this.forceNext = false;
      this.lastEmitted = signature;
      this.onDevices(list);
    }, force ? 0 : EMIT_DELAY_MS);
  }
}
