/**
 * Registre et routage des sorties du Salon (ctx.outputs) :
 *  - client / agent : connexions WebSocket ayant envoyé output.register (id `client:<deviceId>` / `agent:<deviceId>`) ;
 *  - cast : enceintes Chromecast connues (kv['outputs.cast']), pilotées par CastDriver.
 * Le service session désigne la sortie active (setActive) et lui pousse l'état désiré (apply) ; les signaux de la
 * sortie active (connexion, statut, fin…) lui sont relayés via onSignal.
 */
import type { CastDeviceReport, OutputDevice, OutputState, ProfileRef, ServerSettings } from '@eundem/shared';
import type { AppContext, OutputService } from '../context.js';
import { kvGet, kvSet } from '../db/kv.js';
import { badRequest, conflict, notFound, unavailable } from '../errors.js';
import { CAST_PORT } from './cast/channel.js';
import {
  EUREKA_PORT,
  EUREKA_TLS_PORT,
  fetchEurekaInfo,
  hostsOfPrefix,
  isIPv4,
  isSpeakerIPv4,
  normalizeCastId,
  probeTcp,
  resolveIPv4,
  scanForCastDevices,
  scanPrefixes,
  type EurekaInfo,
} from './cast/discovery.js';
import { CastDriver, type CastTiming } from './cast/driver.js';
import type {
  DesiredOutputState,
  DriverState,
  KnownCastDevice,
  OutputEndedReport,
  OutputReport,
  OutputSignal,
  SocketOutputInfo,
  SocketOutputLink,
} from './types.js';

export const CAST_KV_KEY = 'outputs.cast';
/** Plafond du registre des enceintes Cast (chaque enceinte est sondée périodiquement et persistée). */
export const MAX_CAST_DEVICES = 32;
/** Entrées examinées par message devices.report. */
const MAX_REPORT_ENTRIES = 16;
const REPORT_PROBE_MS = 1500;

export interface OutputManagerOptions {
  castTiming?: Partial<CastTiming>;
  /** Sonde de joignabilité des enceintes Cast connues, en ms (0 = désactivée). Défaut 60 s. */
  probeIntervalMs?: number;
  /** Conservation d'une sortie client/agent déconnectée dans la liste (défaut 10 min). */
  offlineRetentionMs?: number;
  /** Réglages de découverte (tests : ports et hôtes de substitution). */
  discovery?: {
    castPort?: number;
    eurekaPort?: number;
    eurekaTlsPort?: number | null;
    timeoutMs?: number;
    concurrency?: number;
    /** Hôtes à balayer à la place des /24 locaux. */
    hosts?: () => Promise<string[]> | string[];
    /** Accepter 127.0.0.0/8 comme adresse d'enceinte (tests : faux appareil local). Défaut : non. */
    allowLoopback?: boolean;
  };
}

interface SocketEntry {
  info: SocketOutputInfo;
  link: SocketOutputLink | null;
  lastSeenAt: number;
}

interface CastCandidate {
  uuid: string | null;
  name: string | null;
  /** Nom saisi par l'utilisateur (ajout manuel) : il ne sera plus écrasé par la découverte. */
  userName?: boolean;
  host: string;
  port: number;
  model: string | null;
}

const HOSTNAME_RE = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)*$/i;

function isValidHost(host: string): boolean {
  return isIPv4(host) || HOSTNAME_RE.test(host);
}

function sanitizeName(name: string | null | undefined, fallback: string): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return n || fallback;
}

export class OutputManager implements OutputService {
  private readonly sockets = new Map<string, SocketEntry>();
  private readonly casts = new Map<string, CastDriver>();
  private activeId: string | null = null;
  private lastDesired: DesiredOutputState | null = null;
  private readonly signalListeners = new Set<(s: OutputSignal) => void>();
  private readonly deviceListeners = new Set<() => void>();
  private devicesNotifyScheduled = false;
  private probeTimer: NodeJS.Timeout | null = null;
  private pruneTimer: NodeJS.Timeout | null = null;
  private scanning: Promise<OutputDevice[]> | null = null;
  /** Identifiants Cast dont un rapport mDNS est en cours de vérification. */
  private readonly reportsInFlight = new Set<string>();
  private stopped = false;

  constructor(
    private readonly ctx: AppContext,
    private readonly opts: OutputManagerOptions = {},
  ) {
    this.loadCastDevices();
  }

  /* ------------------------------------------------------------- OutputService */

  list(): OutputDevice[] {
    const devices: OutputDevice[] = [];
    for (const [id, e] of this.sockets) devices.push(this.socketDevice(id, e));
    for (const d of this.casts.values()) devices.push(d.device());
    const kindOrder: Record<string, number> = { client: 0, agent: 1, cast: 2 };
    return devices.sort(
      (a, b) =>
        Number(b.online) - Number(a.online) ||
        (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9) ||
        a.name.localeCompare(b.name, 'fr'),
    );
  }

  async start(): Promise<void> {
    const probeMs = this.opts.probeIntervalMs ?? 60_000;
    if (probeMs > 0 && !this.probeTimer) {
      void this.probeCasts();
      this.probeTimer = setInterval(() => void this.probeCasts(), probeMs);
      this.probeTimer.unref?.();
    }
    if (!this.pruneTimer) {
      this.pruneTimer = setInterval(() => this.pruneSockets(), 60_000);
      this.pruneTimer.unref?.();
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.probeTimer) clearInterval(this.probeTimer);
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.probeTimer = null;
    this.pruneTimer = null;
    for (const d of this.casts.values()) d.dispose();
  }

  /* --------------------------------------------------------------- Abonnements */

  onSignal(fn: (s: OutputSignal) => void): () => void {
    this.signalListeners.add(fn);
    return () => this.signalListeners.delete(fn);
  }

  onDevicesChanged(fn: () => void): () => void {
    this.deviceListeners.add(fn);
    return () => this.deviceListeners.delete(fn);
  }

  /* ------------------------------------------------------------ Sortie active */

  exists(id: string): boolean {
    return this.sockets.has(id) || this.casts.has(id);
  }

  name(id: string): string | null {
    const s = this.sockets.get(id);
    if (s) return s.info.name;
    return this.casts.get(id)?.info.name ?? null;
  }

  get active(): string | null {
    return this.activeId;
  }

  /** Change la sortie active : l'ancienne est libérée (pause), la nouvelle reçoit l'état désiré. */
  setActive(id: string | null, desired: DesiredOutputState): void {
    this.lastDesired = desired;
    if (id === this.activeId) {
      if (id) this.applyTo(id, desired);
      return;
    }
    const prev = this.activeId;
    this.activeId = id;
    if (prev) this.releaseOutput(prev, desired);
    if (id) {
      const cast = this.casts.get(id);
      if (cast) cast.activate(desired);
      else this.applyTo(id, desired);
    }
  }

  /** Pousse l'état désiré à la sortie active. */
  apply(desired: DesiredOutputState): void {
    this.lastDesired = desired;
    if (this.activeId) this.applyTo(this.activeId, desired);
  }

  /** Réactive la sortie active après release() (« Mettre fin à la lecture » puis nouvelle lecture). */
  reactivate(desired: DesiredOutputState): void {
    this.lastDesired = desired;
    const id = this.activeId;
    if (!id) return;
    const cast = this.casts.get(id);
    if (cast) cast.activate(desired);
    else this.applyTo(id, desired);
  }

  /** Libère la sortie active sans la désélectionner (arrêt du serveur, « Mettre fin à la lecture »). */
  release(): void {
    if (this.activeId && this.lastDesired) this.releaseOutput(this.activeId, this.lastDesired);
  }

  activeState(): OutputState {
    const id = this.activeId;
    if (!id) return 'none';
    const s = this.sockets.get(id);
    if (s) return s.link ? 'ready' : 'offline';
    const c = this.casts.get(id);
    if (c) return c.state();
    return 'offline';
  }

  private applyTo(id: string, desired: DesiredOutputState): void {
    const s = this.sockets.get(id);
    if (s) {
      s.link?.send(this.syncMessage(s, desired));
      return;
    }
    this.casts.get(id)?.apply(desired);
  }

  private releaseOutput(id: string, desired: DesiredOutputState): void {
    const s = this.sockets.get(id);
    if (s) {
      s.link?.send(this.syncMessage(s, { ...desired, playing: false }));
      return;
    }
    this.casts.get(id)?.release();
  }

  private syncMessage(entry: SocketEntry, d: DesiredOutputState): Record<string, unknown> {
    const resolve = (url: string | null): string | null => {
      if (url === null || entry.info.kind === 'client') return url;
      // L'agent reçoit une URL absolue, construite sur l'adresse qu'il a lui-même utilisée pour joindre le serveur.
      const base = entry.link?.baseUrl || this.publicUrl();
      try {
        return new URL(url, `${base.replace(/\/+$/, '')}/`).toString();
      } catch {
        return url;
      }
    };
    return {
      t: 'output.sync',
      ...d,
      url: resolve(d.url),
      next: d.next ? { ...d.next, url: resolve(d.next.url) ?? d.next.url } : null,
    };
  }

  private forward(signal: OutputSignal): void {
    if (signal.outputId !== this.activeId) return;
    for (const fn of this.signalListeners) {
      try {
        fn(signal);
      } catch (err) {
        this.ctx.log.error({ err }, 'Sorties : erreur dans un abonné');
      }
    }
  }

  private devicesChanged(): void {
    if (this.devicesNotifyScheduled) return;
    this.devicesNotifyScheduled = true;
    setImmediate(() => {
      this.devicesNotifyScheduled = false;
      for (const fn of this.deviceListeners) {
        try {
          fn();
        } catch (err) {
          this.ctx.log.error({ err }, 'Sorties : erreur dans un abonné');
        }
      }
    });
  }

  publicUrl(): string {
    const settings = kvGet<ServerSettings>(this.ctx.db, 'server.settings');
    return (settings?.publicUrl || this.ctx.config.publicUrl).replace(/\/+$/, '');
  }

  /* ------------------------------------------------------- Sorties client / agent */

  private socketDevice(id: string, e: SocketEntry): OutputDevice {
    return {
      id,
      kind: e.info.kind,
      name: e.info.name,
      online: e.link !== null,
      host: e.info.host,
      model: null,
      platform: e.info.platform,
      owner: e.info.owner,
      supportsVolume: e.info.supportsVolume,
      volume: null,
      lastSeenAt: e.lastSeenAt,
    };
  }

  /** output.register : la connexion devient (ou redevient) une sortie. Retourne l'id de sortie. */
  registerSocket(link: SocketOutputLink, info: SocketOutputInfo): string {
    const id = `${info.kind}:${info.deviceId}`;
    const name = sanitizeName(info.name, info.kind === 'agent' ? 'Agent enceinte' : 'Appareil Eundem');
    this.sockets.set(id, { info: { ...info, name }, link, lastSeenAt: Date.now() });
    this.devicesChanged();
    if (id === this.activeId) {
      this.forward({ type: 'state', outputId: id, state: 'ready' });
      if (this.lastDesired) link.send(this.syncMessage(this.sockets.get(id)!, this.lastDesired));
    }
    return id;
  }

  /** output.unregister (départ volontaire) ou fermeture de la connexion. */
  unregisterSocket(id: string, connId: string, explicit: boolean): void {
    const e = this.sockets.get(id);
    if (!e || e.link?.connId !== connId) return;
    e.link = null;
    e.lastSeenAt = Date.now();
    if (id === this.activeId) {
      this.forward(
        explicit
          ? { type: 'state', outputId: id, state: 'offline', resume: false }
          : { type: 'state', outputId: id, state: 'offline' },
      );
    } else if (explicit) {
      this.sockets.delete(id);
    }
    this.devicesChanged();
  }

  updateSocketOwner(id: string, connId: string, owner: ProfileRef | null): void {
    const e = this.sockets.get(id);
    if (!e || e.link?.connId !== connId) return;
    e.info = { ...e.info, owner };
    this.devicesChanged();
  }

  socketStatus(id: string, connId: string, report: OutputReport): void {
    const e = this.sockets.get(id);
    if (!e || e.link?.connId !== connId) return;
    this.forward({ type: 'status', outputId: id, report });
  }

  socketEnded(id: string, connId: string, report: OutputEndedReport): void {
    const e = this.sockets.get(id);
    if (!e || e.link?.connId !== connId) return;
    this.forward({ type: 'ended', outputId: id, report });
  }

  private pruneSockets(): void {
    const retention = this.opts.offlineRetentionMs ?? 10 * 60_000;
    const now = Date.now();
    let changed = false;
    for (const [id, e] of this.sockets) {
      if (!e.link && id !== this.activeId && now - e.lastSeenAt > retention) {
        this.sockets.delete(id);
        changed = true;
      }
    }
    if (changed) this.devicesChanged();
  }

  /* ---------------------------------------------------------------- Cast */

  private loadCastDevices(): void {
    let raw: unknown;
    try {
      raw = kvGet<unknown>(this.ctx.db, CAST_KV_KEY);
    } catch {
      raw = undefined;
    }
    if (!Array.isArray(raw)) return;
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue;
      const d = item as Partial<KnownCastDevice>;
      if (typeof d.uuid !== 'string' || !d.uuid || typeof d.host !== 'string' || !isValidHost(d.host)) continue;
      const known: KnownCastDevice = {
        uuid: d.uuid,
        name: sanitizeName(d.name, `Enceinte Cast (${d.host})`),
        nameSource: d.nameSource === 'user' ? 'user' : 'device',
        host: d.host,
        port: typeof d.port === 'number' && d.port > 0 && d.port < 65536 ? d.port : CAST_PORT,
        model: typeof d.model === 'string' ? d.model : null,
        addedAt: typeof d.addedAt === 'number' ? d.addedAt : Date.now(),
        lastSeenAt: typeof d.lastSeenAt === 'number' ? d.lastSeenAt : 0,
      };
      const driver = this.createCastDriver(known);
      this.casts.set(driver.id, driver);
    }
  }

  private saveCastDevices(): void {
    try {
      kvSet(
        this.ctx.db,
        CAST_KV_KEY,
        [...this.casts.values()].map((d) => d.info),
      );
    } catch (err) {
      this.ctx.log.warn({ err }, 'Sorties : enregistrement des enceintes Cast impossible');
    }
  }

  private createCastDriver(known: KnownCastDevice): CastDriver {
    return new CastDriver({
      device: known,
      publicUrl: () => this.publicUrl(),
      log: this.ctx.log,
      signal: (s) => this.forward(s),
      onDeviceChange: () => this.devicesChanged(),
      ...(this.opts.castTiming ? { timing: this.opts.castTiming } : {}),
    });
  }

  /** Port Cast standard (8009 ; substituable pour les tests). */
  private castPort(): number {
    return this.opts.discovery?.castPort ?? CAST_PORT;
  }

  /** Identité « ip-… » d'une enceinte non identifiée (le port en fait partie s'il n'est pas standard : groupes). */
  private ipUuid(host: string, port: number): string {
    return port === this.castPort() ? `ip-${host}` : `ip-${host}-${port}`;
  }

  /** Identifiant Cast annoncé par eureka_info à cette adresse (null si rien ne répond). */
  private async identify(host: string): Promise<string | null> {
    const info = await this.eurekaInfo(host, 2000);
    return info?.uuid ?? null;
  }

  private eurekaInfo(host: string, timeoutMs: number): Promise<EurekaInfo | null> {
    const o = this.opts.discovery ?? {};
    return fetchEurekaInfo(host, {
      port: o.eurekaPort ?? EUREKA_PORT,
      tlsPort: o.eurekaTlsPort === undefined ? EUREKA_TLS_PORT : o.eurekaTlsPort,
      timeoutMs,
    });
  }

  /**
   * Ajoute ou met à jour une enceinte identifiée par le serveur lui-même (balayage, ajout manuel) : fusion par
   * identifiant Cast, à défaut par adresse. Une enceinte active et connectée n'est jamais re-pointée ; un nom choisi
   * par l'utilisateur n'est jamais écrasé. null si le registre est plein.
   */
  private upsertCast(c: CastCandidate): { driver: CastDriver; changed: boolean } | null {
    const now = Date.now();
    const uuid = normalizeCastId(c.uuid);
    const ipKey = `cast:${this.ipUuid(c.host, c.port)}`;
    let driver = uuid ? this.casts.get(`cast:${uuid}`) : undefined;
    if (!driver && !uuid) {
      driver =
        this.casts.get(ipKey) ?? [...this.casts.values()].find((d) => d.info.host === c.host && d.info.port === c.port);
    }
    if (uuid && !driver) {
      // Une enceinte ajoutée par IP faute d'identification : on la remplace par sa vraie identité.
      const byIp = this.casts.get(ipKey);
      if (byIp && byIp.id !== this.activeId) {
        byIp.dispose();
        this.casts.delete(ipKey);
      }
    }
    if (!driver) {
      if (this.casts.size >= MAX_CAST_DEVICES) return null;
      const known: KnownCastDevice = {
        uuid: uuid ?? this.ipUuid(c.host, c.port),
        name: sanitizeName(c.name, `Enceinte Cast (${c.host})`),
        nameSource: c.userName ? 'user' : 'device',
        host: c.host,
        port: c.port,
        model: c.model,
        addedAt: now,
        lastSeenAt: now,
      };
      driver = this.createCastDriver(known);
      this.casts.set(driver.id, driver);
      return { driver, changed: true };
    }
    const info = driver.info;
    const moving = c.host !== info.host || c.port !== info.port;
    const pinned = moving && driver.id === this.activeId && driver.connected;
    const rename = !!c.name && (c.userName === true || info.nameSource !== 'user');
    const next: KnownCastDevice = {
      ...info,
      host: pinned ? info.host : c.host,
      port: pinned ? info.port : c.port,
      name: rename ? sanitizeName(c.name, info.name) : info.name,
      nameSource: c.userName ? 'user' : (info.nameSource ?? 'device'),
      model: c.model ?? info.model,
      lastSeenAt: now,
    };
    const changed =
      next.host !== info.host ||
      next.port !== info.port ||
      next.name !== info.name ||
      next.model !== info.model ||
      next.nameSource !== info.nameSource;
    driver.updateDevice(next);
    return { driver, changed };
  }

  /** POST /api/devices/scan : balayage TCP 8009 des /24 locaux et de celui de l'URL publique. */
  scan(): Promise<OutputDevice[]> {
    if (!this.scanning) {
      this.scanning = this.doScan().finally(() => {
        this.scanning = null;
      });
    }
    return this.scanning;
  }

  private async doScan(): Promise<OutputDevice[]> {
    const o = this.opts.discovery ?? {};
    const hosts = o.hosts ? await o.hosts() : (await scanPrefixes(this.publicUrl())).flatMap(hostsOfPrefix);
    const found = await scanForCastDevices({
      hosts,
      port: o.castPort ?? CAST_PORT,
      timeoutMs: o.timeoutMs ?? 400,
      concurrency: o.concurrency ?? 64,
      eurekaPort: o.eurekaPort ?? EUREKA_PORT,
      eurekaTlsPort: o.eurekaTlsPort === undefined ? EUREKA_TLS_PORT : o.eurekaTlsPort,
    });
    const seen = new Set<string>();
    let changed = false;
    for (const f of found) {
      const r = this.upsertCast({
        uuid: f.info?.uuid ?? null,
        name: f.info?.name ?? null,
        host: f.host,
        port: f.port,
        model: f.info?.model ?? null,
      });
      if (!r) continue; // registre plein
      r.driver.setReachable(true);
      seen.add(r.driver.id);
      changed ||= r.changed;
    }
    // Les enceintes connues hors des sous-réseaux balayés (signalées par mDNS) : simple sonde.
    await Promise.all(
      [...this.casts.values()]
        .filter((d) => !seen.has(d.id) && d.id !== this.activeId)
        .map(async (d) => d.setReachable(await probeTcp(d.info.host, d.info.port, 1500))),
    );
    if (changed) this.saveCastDevices();
    this.devicesChanged();
    this.ctx.log.info({ found: found.length, hosts: hosts.length }, 'Sorties : recherche des enceintes Cast terminée');
    return this.list();
  }

  /**
   * POST /api/devices/cast : ajout manuel par adresse IP (ou nom d'hôte, résolu). Seules les IPv4 privées du réseau
   * de la maison sont acceptées (ni la boucle locale, ni le lien local), et la réponse ne distingue pas un port fermé
   * d'un appareil qui n'est pas une enceinte (pas d'outil de balayage de ports offert à n'importe quel client).
   */
  async addCast(rawHost: string, name?: string): Promise<OutputDevice> {
    const o = this.opts.discovery ?? {};
    const castPort = this.castPort();
    let host = rawHost.trim();
    let port = castPort;
    const m = /^(.+):(\d{1,5})$/.exec(host);
    if (m && !host.includes('::')) {
      host = m[1]!;
      port = Number(m[2]);
    }
    if (!isValidHost(host) || port < 1 || port > 65535) throw badRequest('Adresse invalide (ex. 192.168.1.12).');
    const ip = await resolveIPv4(host);
    if (!ip || !isSpeakerIPv4(ip, o.allowLoopback === true)) {
      throw badRequest("Indique l'adresse IP de l'enceinte sur le réseau de la maison (ex. 192.168.1.12).");
    }
    const nothing = () => unavailable(`Aucune enceinte Cast ne répond à l'adresse ${host}.`);
    let info: EurekaInfo | null;
    if (port !== castPort) {
      // Port non standard (groupe d'enceintes) : l'hôte doit d'abord s'identifier comme appareil Cast, avant toute
      // connexion à ce port. L'identifiant renvoyé est celui de l'appareil hôte, pas du groupe : identité par adresse.
      if (!(await this.eurekaInfo(ip, 2500))) throw nothing();
      if (!(await probeTcp(ip, port, 2000))) throw nothing();
      info = null;
    } else {
      const [found, reachable] = await Promise.all([this.eurekaInfo(ip, 2500), probeTcp(ip, port, 2000)]);
      if (!reachable) throw nothing();
      info = found;
    }
    const chosen = name?.trim() ?? '';
    const r = this.upsertCast({
      uuid: info?.uuid ?? null,
      name: chosen || info?.name || null,
      userName: chosen.length > 0,
      host: ip,
      port,
      model: info?.model ?? null,
    });
    if (!r) {
      throw conflict(`Trop d'enceintes enregistrées (${MAX_CAST_DEVICES} au maximum) : supprime celles qui ne servent plus.`);
    }
    r.driver.setReachable(true);
    this.saveCastDevices();
    this.devicesChanged();
    return r.driver.device();
  }

  /** Vérifie qu'une sortie peut être oubliée (DELETE /api/devices/:id). */
  assertRemovable(id: string): void {
    if (this.casts.has(id)) return;
    const s = this.sockets.get(id);
    if (!s) throw notFound('Sortie inconnue.');
    if (s.link) throw conflict("Cette sortie est connectée : désactive d'abord le Mode Enceinte sur l'appareil.");
  }

  remove(id: string): void {
    this.assertRemovable(id);
    const cast = this.casts.get(id);
    if (cast) {
      if (this.activeId === id) this.activeId = null;
      cast.dispose();
      this.casts.delete(id);
      this.saveCastDevices();
    } else {
      if (this.activeId === id) this.activeId = null;
      this.sockets.delete(id);
    }
    this.devicesChanged();
  }

  /**
   * devices.report : enceintes vues en mDNS par les clients (le serveur, derrière un NAT, ne les voit pas).
   * Rien n'est cru sur parole : identifiant Cast valide (32 chiffres hexadécimaux), IPv4 privée, joignabilité
   * vérifiée par le serveur, registre plafonné. Une enceinte connue ne change d'adresse que si l'ancienne ne
   * s'identifie plus comme elle et que la nouvelle s'identifie avec le même identifiant (eureka_info) — jamais
   * pendant qu'elle est la sortie active et connectée. Un nom choisi par l'utilisateur n'est jamais écrasé.
   */
  async reportCastDevices(reports: CastDeviceReport[]): Promise<void> {
    const allowLoopback = this.opts.discovery?.allowLoopback === true;
    const jobs: Array<Promise<boolean>> = [];
    for (const r of Array.isArray(reports) ? reports.slice(0, MAX_REPORT_ENTRIES) : []) {
      if (!r || typeof r !== 'object' || this.stopped) continue;
      const uuid = normalizeCastId(r.uuid);
      if (!uuid || typeof r.host !== 'string' || !isSpeakerIPv4(r.host, allowLoopback)) continue;
      const port = typeof r.port === 'number' && Number.isInteger(r.port) && r.port > 0 && r.port < 65536 ? r.port : CAST_PORT;
      if (this.reportsInFlight.has(uuid)) continue;
      this.reportsInFlight.add(uuid);
      jobs.push(
        this.applyReport(uuid, r.host, port, typeof r.name === 'string' ? r.name : null, typeof r.model === 'string' ? r.model : null)
          .catch((err: unknown) => {
            this.ctx.log.debug({ err, uuid }, 'Sorties : rapport mDNS ignoré');
            return false;
          })
          .finally(() => this.reportsInFlight.delete(uuid)),
      );
    }
    const changed = (await Promise.all(jobs)).some(Boolean);
    if (changed && !this.stopped) {
      this.saveCastDevices();
      this.devicesChanged();
    }
  }

  private async applyReport(uuid: string, host: string, port: number, name: string | null, model: string | null): Promise<boolean> {
    const id = `cast:${uuid}`;
    const existing = this.casts.get(id);
    if (existing) {
      const info = existing.info;
      if (info.host === host && info.port === port) {
        const next: KnownCastDevice = { ...info };
        if (name && info.nameSource !== 'user') next.name = sanitizeName(name, info.name);
        if (model && !info.model) next.model = model;
        const changed = next.name !== info.name || next.model !== info.model;
        if (changed) existing.updateDevice(next);
        // Vu par un client : c'est le serveur qui vérifie qu'elle répond (sauf si elle est déjà connectée).
        if (!existing.connected) {
          const reachable = await probeTcp(host, port, REPORT_PROBE_MS);
          if (this.casts.get(id) === existing) existing.setReachable(reachable);
        }
        return changed;
      }
      // Autre adresse annoncée : l'ancienne doit ne plus être cette enceinte, et la nouvelle le confirmer.
      if (existing.id === this.activeId && existing.connected) return false;
      if ((await this.identify(info.host)) === uuid) return false;
      if ((await this.identify(host)) !== uuid) return false;
      if (this.stopped || this.casts.get(id) !== existing || (existing.id === this.activeId && existing.connected)) return false;
      const fresh = existing.info;
      const next: KnownCastDevice = { ...fresh, host, port, lastSeenAt: Date.now() };
      if (name && fresh.nameSource !== 'user') next.name = sanitizeName(name, fresh.name);
      if (model && !fresh.model) next.model = model;
      existing.updateDevice(next);
      existing.setReachable(await probeTcp(host, port, REPORT_PROBE_MS));
      return true;
    }
    // Nouvelle enceinte : registre plafonné, joignabilité vérifiée, identité non contredite par l'appareil.
    if (this.casts.size >= MAX_CAST_DEVICES) return false;
    if (!(await probeTcp(host, port, REPORT_PROBE_MS))) return false;
    if (port === this.castPort()) {
      const seen = await this.identify(host);
      if (seen !== null && seen !== uuid) return false;
    }
    if (this.stopped || this.casts.has(id) || this.casts.size >= MAX_CAST_DEVICES) return false;
    const ipKey = `cast:${this.ipUuid(host, port)}`;
    const byIp = this.casts.get(ipKey);
    if (byIp && byIp.id !== this.activeId) {
      byIp.dispose();
      this.casts.delete(ipKey);
    }
    const now = Date.now();
    const driver = this.createCastDriver({
      uuid,
      name: sanitizeName(name, `Enceinte Cast (${host})`),
      nameSource: 'device',
      host,
      port,
      model,
      addedAt: now,
      lastSeenAt: now,
    });
    this.casts.set(driver.id, driver);
    driver.setReachable(true);
    return true;
  }

  private async probeCasts(): Promise<void> {
    await Promise.all(
      [...this.casts.values()]
        .filter((d) => d.id !== this.activeId)
        .map(async (d) => d.setReachable(await probeTcp(d.info.host, d.info.port, 1500))),
    );
  }

  /** Pour les tests et le diagnostic. */
  castDriver(id: string): CastDriver | undefined {
    return this.casts.get(id);
  }

  /** État de connexion d'une sortie donnée (diagnostic). */
  stateOf(id: string): DriverState | null {
    const s = this.sockets.get(id);
    if (s) return s.link ? 'ready' : 'offline';
    return this.casts.get(id)?.state() ?? null;
  }
}
