/**
 * Validation des messages client → serveur du protocole WebSocket (packages/shared/src/protocol.ts).
 * Un message invalide lève ProtocolError (le serveur répond `error` sans couper la connexion).
 */
import type {
  CastDeviceReport,
  ClientMessage,
  ClientPlatform,
  HelloMessage,
  OutputStatusMessage,
  PlaybackStatus,
  SessionCommand,
} from '@eundem/shared';

export class ProtocolError extends Error {
  constructor(
    message: string,
    readonly code = 'bad_request',
  ) {
    super(message);
    this.name = 'ProtocolError';
  }
}

type Obj = Record<string, unknown>;

const PLATFORMS: ReadonlySet<string> = new Set<ClientPlatform>(['windows', 'mac', 'linux', 'web', 'mobile', 'agent']);
const APPS: ReadonlySet<string> = new Set<HelloMessage['app']>(['desktop', 'web', 'agent']);
const STATUSES: ReadonlySet<string> = new Set<PlaybackStatus>(['idle', 'loading', 'playing', 'paused', 'buffering', 'error']);

function fail(message: string): never {
  throw new ProtocolError(message);
}

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(`${what} : objet attendu.`);
  return v as Obj;
}

function str(v: unknown, what: string, max: number, allowEmpty = false): string {
  if (typeof v !== 'string' || (!allowEmpty && v.length === 0) || v.length > max) fail(`${what} invalide.`);
  return v;
}

function strOrNull(v: unknown, what: string, max: number): string | null {
  if (v === null || v === undefined) return null;
  return str(v, what, max);
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(`${what} invalide.`);
  return v;
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') fail(`${what} invalide.`);
  return v;
}

/** Décode un message texte (JSON). */
export function decodeClientMessage(text: string): ClientMessage {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    fail('Message illisible (JSON attendu).');
  }
  return parseClientMessage(raw);
}

export function parseClientMessage(raw: unknown): ClientMessage {
  const m = obj(raw, 'Message');
  if (typeof m.t !== 'string') fail('Message sans type « t ».');
  switch (m.t) {
    case 'hello': {
      const platform = str(m.platform, 'Plateforme', 20);
      if (!PLATFORMS.has(platform)) fail('Plateforme inconnue.');
      const app = str(m.app, 'Application', 20);
      if (!APPS.has(app)) fail('Application inconnue.');
      return {
        t: 'hello',
        protocol: num(m.protocol, 'Version de protocole'),
        deviceId: str(m.deviceId, "Identifiant d'appareil", 128),
        profileId: strOrNull(m.profileId, 'Profil', 128),
        deviceName: str(m.deviceName ?? '', "Nom de l'appareil", 100, true),
        platform: platform as ClientPlatform,
        app: app as HelloMessage['app'],
        appVersion: str(m.appVersion ?? '', "Version de l'appli", 40, true),
        adminToken: strOrNull(m.adminToken, 'Jeton admin', 512),
        context: m.context === 'local' ? 'local' : 'salon',
      };
    }
    case 'context':
      if (m.context !== 'local' && m.context !== 'salon') fail("Contexte d'écoute inconnu.");
      return { t: 'context', context: m.context };
    case 'ping':
      return { t: 'ping', id: num(m.id, 'Identifiant de ping'), clientTime: num(m.clientTime, 'Heure client') };
    case 'cmd':
      return {
        t: 'cmd',
        id: str(m.id, 'Identifiant de commande', 100),
        // La commande elle-même (objet ou non) est validée par parseSessionCommand : le client reçoit alors un
        // `ack` d'erreur pour son id, jamais un simple `error` qui le laisserait attendre.
        cmd: m.cmd as SessionCommand,
      };
    case 'profile':
      return {
        t: 'profile',
        profileId: strOrNull(m.profileId, 'Profil', 128),
        adminToken: strOrNull(m.adminToken, 'Jeton admin', 512),
      };
    case 'output.register':
      return {
        t: 'output.register',
        name: str(m.name ?? '', 'Nom de sortie', 100, true),
        supportsVolume: m.supportsVolume === undefined ? true : bool(m.supportsVolume, 'supportsVolume'),
      };
    case 'output.unregister':
      return { t: 'output.unregister' };
    case 'output.status': {
      const state = str(m.state, 'État de lecture', 20);
      if (!STATUSES.has(state)) fail('État de lecture inconnu.');
      const status: OutputStatusMessage = {
        t: 'output.status',
        seq: num(m.seq, 'seq'),
        entryId: strOrNull(m.entryId, 'Entrée', 128),
        state: state as PlaybackStatus,
        positionMs: num(m.positionMs ?? 0, 'Position'),
        durationMs: num(m.durationMs ?? 0, 'Durée'),
        volume: num(m.volume ?? 1, 'Volume'),
        muted: m.muted === undefined ? false : bool(m.muted, 'Muet'),
        error: strOrNull(m.error, 'Erreur', 500),
        errorKind: m.errorKind === 'output' ? 'output' : m.errorKind === 'track' ? 'track' : null,
      };
      return status;
    }
    case 'output.ended':
      return {
        t: 'output.ended',
        seq: num(m.seq, 'seq'),
        entryId: str(m.entryId, 'Entrée', 128),
        startedNext: strOrNull(m.startedNext, 'Entrée suivante', 128),
      };
    case 'devices.report': {
      if (!Array.isArray(m.devices)) fail("Liste d'enceintes invalide.");
      const devices: CastDeviceReport[] = [];
      for (const d of m.devices.slice(0, 50)) {
        if (typeof d !== 'object' || d === null) continue;
        const r = d as Obj;
        if (typeof r.uuid !== 'string' || typeof r.host !== 'string') continue;
        devices.push({
          uuid: r.uuid.slice(0, 64),
          name: typeof r.name === 'string' ? r.name.slice(0, 100) : '',
          host: r.host.slice(0, 253),
          port: typeof r.port === 'number' && Number.isFinite(r.port) ? r.port : 8009,
          model: typeof r.model === 'string' ? r.model.slice(0, 100) : null,
        });
      }
      return { t: 'devices.report', devices };
    }
    case 'react':
      return { t: 'react', emoji: str(m.emoji, 'Réaction', 64) };
    default:
      fail(`Type de message inconnu : ${m.t.slice(0, 40)}.`);
  }
}
