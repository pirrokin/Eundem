/**
 * Validation manuelle des commandes du Salon reçues en JSON (REST et WebSocket) → SessionCommand typée.
 * Lève EundemError('bad_request') avec un message en français.
 */
import type {
  EnqueuePosition,
  QueueContext,
  SessionCommand,
  SessionPermissions,
  SessionSettingsPatch,
  Who,
  WhoOwn,
} from '@eundem/shared';
import { badRequest } from '../errors.js';
import { MAX_CROSSFADE_MS, MAX_TRACKS_PER_COMMAND } from './engine.js';

type Obj = Record<string, unknown>;

const CONTEXT_TYPES: ReadonlySet<QueueContext['type']> = new Set([
  'album',
  'playlist',
  'artist',
  'search',
  'library',
  'favorites',
  'genre',
  'home',
]);

export function isObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown, what: string, max = 256): string {
  if (typeof v !== 'string' || v.length === 0 || v.length > max) throw badRequest(`${what} invalide.`);
  return v;
}

function num(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw badRequest(`${what} invalide.`);
  return v;
}

function bool(v: unknown, what: string): boolean {
  if (typeof v !== 'boolean') throw badRequest(`${what} invalide.`);
  return v;
}

function ids(v: unknown, what: string, max = MAX_TRACKS_PER_COMMAND): string[] {
  if (!Array.isArray(v) || v.length === 0) throw badRequest(`${what} : liste vide ou invalide.`);
  if (v.length > max) throw badRequest(`${what} : ${max} au maximum.`);
  return v.map((id) => str(id, what));
}

function context(v: unknown): QueueContext | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObject(v) || typeof v.type !== 'string' || !CONTEXT_TYPES.has(v.type as QueueContext['type'])) {
    throw badRequest('Contexte invalide.');
  }
  const ctx: QueueContext = { type: v.type as QueueContext['type'] };
  if (v.id !== undefined) ctx.id = str(v.id, 'Contexte');
  if (v.name !== undefined) {
    if (typeof v.name !== 'string' || v.name.length > 500) throw badRequest('Contexte invalide.');
    ctx.name = v.name;
  }
  return ctx;
}

const WHO: ReadonlySet<string> = new Set<Who>(['everyone', 'admins']);
const WHO_OWN: ReadonlySet<string> = new Set<WhoOwn>(['everyone', 'own', 'admins']);
const PERMISSION_KEYS: ReadonlyArray<keyof SessionPermissions> = [
  'playback',
  'playNow',
  'enqueue',
  'reorder',
  'remove',
  'clear',
  'output',
];

function settingsPatch(v: unknown): SessionSettingsPatch {
  if (!isObject(v)) throw badRequest('Réglages invalides.');
  const patch: SessionSettingsPatch = {};
  if (v.repeat !== undefined) {
    if (v.repeat !== 'off' && v.repeat !== 'all' && v.repeat !== 'one') throw badRequest('Mode de répétition invalide.');
    patch.repeat = v.repeat;
  }
  if (v.autoplay !== undefined) patch.autoplay = bool(v.autoplay, 'Lecture automatique');
  if (v.fairQueue !== undefined) patch.fairQueue = bool(v.fairQueue, 'File équitable');
  if (v.crossfadeMs !== undefined) {
    const ms = num(v.crossfadeMs, 'Fondu enchaîné');
    if (ms < 0 || ms > MAX_CROSSFADE_MS) throw badRequest(`Fondu enchaîné : entre 0 et ${MAX_CROSSFADE_MS / 1000} s.`);
    patch.crossfadeMs = Math.round(ms);
  }
  if (v.permissions !== undefined) {
    if (!isObject(v.permissions)) throw badRequest('Permissions invalides.');
    const perms: Partial<SessionPermissions> = {};
    for (const [k, val] of Object.entries(v.permissions)) {
      const key = k as keyof SessionPermissions;
      if (!PERMISSION_KEYS.includes(key)) throw badRequest(`Permission inconnue : ${k}.`);
      const allowed = key === 'reorder' || key === 'remove' ? WHO_OWN : WHO;
      if (typeof val !== 'string' || !allowed.has(val)) throw badRequest(`Valeur invalide pour la permission ${k}.`);
      (perms as Record<string, string>)[key] = val;
    }
    patch.permissions = perms;
  }
  if (v.voteSkip !== undefined) {
    if (!isObject(v.voteSkip)) throw badRequest('Vote pour passer : réglage invalide.');
    const vs: Partial<SessionSettingsPatch['voteSkip'] & object> = {};
    if (v.voteSkip.enabled !== undefined) vs.enabled = bool(v.voteSkip.enabled, 'Vote pour passer');
    if (v.voteSkip.threshold !== undefined) {
      const t = num(v.voteSkip.threshold, 'Seuil du vote');
      if (t < 0 || t > 1) throw badRequest('Seuil du vote : entre 0 et 1.');
      vs.threshold = t;
    }
    patch.voteSkip = vs;
  }
  return patch;
}

/** Valide une commande brute ; lève bad_request si elle est mal formée. */
export function parseSessionCommand(raw: unknown): SessionCommand {
  if (!isObject(raw) || typeof raw.type !== 'string') throw badRequest('Commande invalide.');
  switch (raw.type) {
    case 'play':
    case 'pause':
    case 'toggle':
    case 'next':
    case 'previous':
    case 'clear':
    case 'stop':
    case 'shuffleQueue':
      return { type: raw.type };
    case 'seek':
      return { type: 'seek', positionMs: num(raw.positionMs, 'Position') };
    case 'volume': {
      const volume = num(raw.volume, 'Volume');
      if (volume < 0 || volume > 1) throw badRequest('Volume : entre 0 et 1.');
      return { type: 'volume', volume };
    }
    case 'mute':
      return { type: 'mute', muted: bool(raw.muted, 'Muet') };
    case 'enqueue': {
      const position = raw.position ?? 'last';
      if (position !== 'next' && position !== 'last') throw badRequest('Position invalide (next ou last).');
      const cmd: SessionCommand = {
        type: 'enqueue',
        trackIds: ids(raw.trackIds, 'Titres'),
        position: position as EnqueuePosition,
      };
      const ctx = context(raw.context);
      if (ctx) cmd.context = ctx;
      return cmd;
    }
    case 'playNow': {
      const trackIds = ids(raw.trackIds, 'Titres');
      const cmd: SessionCommand = { type: 'playNow', trackIds };
      if (raw.startIndex !== undefined) {
        const i = num(raw.startIndex, 'Index de départ');
        if (!Number.isInteger(i) || i < 0 || i >= trackIds.length) throw badRequest('Index de départ invalide.');
        cmd.startIndex = i;
      }
      const ctx = context(raw.context);
      if (ctx) cmd.context = ctx;
      return cmd;
    }
    case 'remove':
      return { type: 'remove', entryIds: ids(raw.entryIds, 'Entrées', 5000) };
    case 'move': {
      const toIndex = num(raw.toIndex, 'Position');
      if (!Number.isInteger(toIndex) || toIndex < 0) throw badRequest('Position invalide.');
      return { type: 'move', entryId: str(raw.entryId, 'Entrée'), toIndex };
    }
    case 'jump':
      return { type: 'jump', entryId: str(raw.entryId, 'Entrée') };
    case 'settings':
      return { type: 'settings', patch: settingsPatch(raw.patch) };
    case 'output':
      if (raw.outputId === null) return { type: 'output', outputId: null };
      return { type: 'output', outputId: str(raw.outputId, 'Sortie', 512) };
    case 'voteSkip':
      return { type: 'voteSkip', vote: raw.vote === undefined ? true : bool(raw.vote, 'Vote') };
    default:
      throw badRequest(`Commande inconnue : ${raw.type.slice(0, 40)}.`);
  }
}
