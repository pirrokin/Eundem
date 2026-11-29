/**
 * Découverte des enceintes Cast sans mDNS (le conteneur de prod est derrière un NAT) :
 * balayage TCP du port 8009 sur les /24 locaux et celui de l'URL publique, puis identification par
 * http://<ip>:8008/setup/eureka_info?params=name,device_info (repli https://<ip>:8443).
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { lookup } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { CAST_PORT } from './channel.js';

export const EUREKA_PORT = 8008;
export const EUREKA_TLS_PORT = 8443;

export interface EurekaInfo {
  name: string | null;
  /** Identifiant Cast normalisé (minuscules, sans tirets). */
  uuid: string | null;
  model: string | null;
}

export interface FoundCastDevice {
  host: string;
  port: number;
  info: EurekaInfo | null;
}

/**
 * « D4F2A1B2-… » (ssdp_udn d'eureka_info) ou « d4f2a1b2… » (TXT « id » mDNS) → « d4f2a1b2… » (32 chiffres hexadécimaux).
 * Tout le reste (nom de service mDNS, chaîne arbitraire) est refusé : sinon une même enceinte apparaîtrait en double.
 */
export function normalizeCastId(id: string | null | undefined): string | null {
  if (typeof id !== 'string') return null;
  const n = id
    .trim()
    .toLowerCase()
    .replace(/^uuid:/, '')
    .replace(/[{}\-\s]/g, '');
  return /^[0-9a-f]{32}$/.test(n) ? n : null;
}

export function isIPv4(host: string): boolean {
  return net.isIPv4(host);
}

/** Plages privées (RFC 1918) : on ne balaie jamais autre chose. */
export function isPrivateIPv4(ip: string): boolean {
  if (!net.isIPv4(ip)) return false;
  const [a, b] = ip.split('.').map(Number) as [number, number, number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * Adresse acceptable pour une enceinte : IPv4 privée (RFC 1918). Jamais la boucle locale (le serveur lui-même),
 * le lien local (169.254/16), ni une adresse publique. `allowLoopback` : tests (faux appareil sur 127.0.0.1).
 */
export function isSpeakerIPv4(ip: string, allowLoopback = false): boolean {
  if (isPrivateIPv4(ip)) return true;
  return allowLoopback && net.isIPv4(ip) && ip.startsWith('127.');
}

/** Résout un nom d'hôte en IPv4 (délai borné) ; une IPv4 est renvoyée telle quelle, null si introuvable. */
export async function resolveIPv4(host: string, timeoutMs = 1500): Promise<string | null> {
  if (net.isIPv4(host)) return host;
  let timer: NodeJS.Timeout | undefined;
  try {
    const res = await Promise.race([
      lookup(host, { family: 4 }),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    return res && net.isIPv4(res.address) ? res.address : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Connexion TCP simple : le port répond-il ? */
export function probeTcp(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.removeAllListeners();
      socket.on('error', () => undefined);
      socket.destroy();
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

function getJson(url: string, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith('https:');
    const req = (isHttps ? https : http).get(
      url,
      { timeout: timeoutMs, ...(isHttps ? { rejectUnauthorized: false } : {}) },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > 256 * 1024) req.destroy(new Error('Réponse trop grande'));
          else chunks.push(c);
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err as Error);
          }
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('Délai dépassé')));
    req.on('error', reject);
  });
}

/** Extrait nom / identifiant / modèle d'une réponse eureka_info (le format varie selon les firmwares). */
export function parseEurekaInfo(raw: unknown): EurekaInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const di = (r.device_info && typeof r.device_info === 'object' ? r.device_info : {}) as Record<string, unknown>;
  const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : null;
  const uuid = normalizeCastId(
    (typeof r.ssdp_udn === 'string' && r.ssdp_udn) || (typeof di.ssdp_udn === 'string' && di.ssdp_udn) || null,
  );
  const model =
    (typeof di.model_name === 'string' && di.model_name.trim()) ||
    (typeof r.model_name === 'string' && r.model_name.trim()) ||
    null;
  if (!name && !uuid && !model) return null;
  return { name, uuid, model };
}

/** Identifie une enceinte Cast par son API locale ; null si elle ne répond pas. */
export async function fetchEurekaInfo(
  host: string,
  opts: { port?: number; tlsPort?: number | null; timeoutMs?: number } = {},
): Promise<EurekaInfo | null> {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const hostPart = net.isIPv6(host) ? `[${host}]` : host;
  const candidates = [`http://${hostPart}:${opts.port ?? EUREKA_PORT}/setup/eureka_info?params=name,device_info`];
  if (opts.tlsPort !== null) {
    candidates.push(`https://${hostPart}:${opts.tlsPort ?? EUREKA_TLS_PORT}/setup/eureka_info?params=name,device_info`);
  }
  for (const url of candidates) {
    try {
      const info = parseEurekaInfo(await getJson(url, timeoutMs));
      if (info) return info;
    } catch {
      /* essai suivant */
    }
  }
  return null;
}

/** Préfixes /24 à balayer : interfaces IPv4 locales + hôte de l'URL publique (plages privées seulement). */
export async function scanPrefixes(publicUrl: string | null): Promise<string[]> {
  const prefixes = new Set<string>();
  const add = (ip: string) => {
    if (isPrivateIPv4(ip)) prefixes.add(ip.split('.').slice(0, 3).join('.'));
  };
  for (const list of Object.values(networkInterfaces())) {
    for (const addr of list ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) add(addr.address);
    }
  }
  if (publicUrl) {
    try {
      const host = new URL(publicUrl).hostname;
      if (net.isIPv4(host)) add(host);
      else if (host) {
        const res = await Promise.race([
          lookup(host, { family: 4 }),
          new Promise<null>((r) => setTimeout(() => r(null), 1500)),
        ]);
        if (res) add(res.address);
      }
    } catch {
      /* URL publique invalide : ignorée */
    }
  }
  return [...prefixes];
}

export function hostsOfPrefix(prefix: string): string[] {
  return Array.from({ length: 254 }, (_, i) => `${prefix}.${i + 1}`);
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export interface ScanOptions {
  hosts: string[];
  port?: number;
  timeoutMs?: number;
  concurrency?: number;
  eurekaPort?: number;
  eurekaTlsPort?: number | null;
  identifyTimeoutMs?: number;
}

/** Balaye les hôtes donnés (port 8009, 64 en parallèle, 400 ms) puis identifie ceux qui répondent. */
export async function scanForCastDevices(opts: ScanOptions): Promise<FoundCastDevice[]> {
  const port = opts.port ?? CAST_PORT;
  const open = await mapLimit(unique(opts.hosts), opts.concurrency ?? 64, async (host) =>
    (await probeTcp(host, port, opts.timeoutMs ?? 400)) ? host : null,
  );
  const hosts = open.filter((h): h is string => h !== null);
  return Promise.all(
    hosts.map(async (host) => ({
      host,
      port,
      info: await fetchEurekaInfo(host, {
        ...(opts.eurekaPort !== undefined ? { port: opts.eurekaPort } : {}),
        ...(opts.eurekaTlsPort !== undefined ? { tlsPort: opts.eurekaTlsPort } : {}),
        timeoutMs: opts.identifyTimeoutMs ?? 2000,
      }),
    })),
  );
}

function unique<T>(items: T[]): T[] {
  return [...new Set(items)];
}
