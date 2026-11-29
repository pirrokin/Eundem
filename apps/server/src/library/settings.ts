/**
 * Réglages serveur (ServerSettings).
 *
 * kv['server.settings']           = réglages EFFECTIFS complets (lus tels quels par le module session : publicUrl…) ;
 * kv['server.settings.overrides'] = seulement ce que l'admin a modifié. Les autres valeurs suivent la configuration
 *                                   (ex. EUNDEM_PUBLIC_URL) au démarrage suivant.
 */
import type { ServerSettings } from '@eundem/shared';
import type { AppConfig } from '../config.js';
import type { AppContext } from '../context.js';
import { kvGet, kvSet } from '../db/kv.js';
import { badRequest } from '../errors.js';
import { bodyObject, type Json } from './validate.js';

export const SETTINGS_KEY = 'server.settings';
export const SETTINGS_OVERRIDES_KEY = 'server.settings.overrides';

const KEYS = ['serverName', 'publicUrl', 'scanIntervalMinutes', 'uploadsRequireAdmin', 'maxUploadMb'] as const;
type Key = (typeof KEYS)[number];

export interface SettingsStore {
  get(): ServerSettings;
  /** Applique un patch validé (corps de PATCH /api/settings) et renvoie les réglages effectifs. */
  patch(input: unknown): ServerSettings;
  onChange(listener: (next: ServerSettings, prev: ServerSettings) => void): () => void;
}

export function defaultSettings(config: AppConfig): ServerSettings {
  return {
    serverName: 'Eundem',
    publicUrl: config.publicUrl,
    scanIntervalMinutes: 10,
    uploadsRequireAdmin: false,
    maxUploadMb: 1024,
  };
}

/** Valide une valeur ; renvoie `undefined` pour « revenir au défaut » (publicUrl vide). */
function validateValue(key: Key, value: unknown): ServerSettings[Key] | undefined {
  switch (key) {
    case 'serverName': {
      if (typeof value !== 'string') throw badRequest('Le nom du serveur doit être une chaîne de caractères.');
      const s = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!s || s.length > 60) throw badRequest('Le nom du serveur doit faire entre 1 et 60 caractères.');
      return s;
    }
    case 'publicUrl': {
      if (typeof value !== 'string') throw badRequest("L'URL publique doit être une chaîne de caractères.");
      const s = value.trim();
      if (s === '') return undefined;
      let u: URL;
      try {
        u = new URL(s);
      } catch {
        throw badRequest("L'URL publique est invalide (ex. http://192.168.1.67:4747).");
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw badRequest("L'URL publique doit commencer par http:// ou https://.");
      if (u.username || u.password) throw badRequest("L'URL publique ne doit pas contenir d'identifiants.");
      if (s.length > 300) throw badRequest("L'URL publique est trop longue.");
      return `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
    }
    case 'scanIntervalMinutes':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 1440) {
        throw badRequest("L'intervalle de scan doit être un nombre entier de minutes entre 0 et 1440.");
      }
      return value;
    case 'uploadsRequireAdmin':
      if (typeof value !== 'boolean') throw badRequest('« uploadsRequireAdmin » doit être un booléen.');
      return value;
    case 'maxUploadMb':
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 10240) {
        throw badRequest("La taille maximale d'envoi doit être un nombre entier de Mo entre 1 et 10240.");
      }
      return value;
  }
}

function sanitizeOverrides(raw: unknown): Partial<ServerSettings> {
  const out: Partial<ServerSettings> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const key of KEYS) {
    const v = (raw as Json)[key];
    if (v === undefined) continue;
    try {
      const valid = validateValue(key, v);
      if (valid !== undefined) (out as Record<Key, unknown>)[key] = valid;
    } catch {
      /* valeur invalide ignorée */
    }
  }
  return out;
}

export function createSettingsStore(ctx: Pick<AppContext, 'db' | 'config' | 'log'>): SettingsStore {
  const { db } = ctx;
  const defaults = defaultSettings(ctx.config);
  const listeners = new Set<(next: ServerSettings, prev: ServerSettings) => void>();

  let overrides: Partial<ServerSettings>;
  const storedOverrides = kvGet<unknown>(db, SETTINGS_OVERRIDES_KEY);
  if (storedOverrides !== undefined) {
    overrides = sanitizeOverrides(storedOverrides);
  } else {
    // Réglages écrits sans la clé des surcharges : on ne garde que ce qui diffère des défauts.
    const legacy = sanitizeOverrides(kvGet<unknown>(db, SETTINGS_KEY));
    overrides = {};
    for (const key of KEYS) {
      if (legacy[key] !== undefined && legacy[key] !== defaults[key]) (overrides as Record<Key, unknown>)[key] = legacy[key];
    }
  }
  let current: ServerSettings = { ...defaults, ...overrides };

  const persist = () => {
    kvSet(db, SETTINGS_OVERRIDES_KEY, overrides);
    kvSet(db, SETTINGS_KEY, current);
  };
  persist();

  return {
    get: () => ({ ...current }),
    patch(input) {
      const body = bodyObject(input);
      const next: Partial<ServerSettings> = { ...overrides };
      for (const [key, value] of Object.entries(body)) {
        if (!(KEYS as readonly string[]).includes(key)) throw badRequest(`Réglage inconnu : « ${key} ».`);
        const valid = validateValue(key as Key, value);
        if (valid === undefined) delete next[key as Key];
        else (next as Record<Key, unknown>)[key as Key] = valid;
      }
      const prev = current;
      overrides = next;
      current = { ...defaults, ...overrides };
      persist();
      for (const l of listeners) {
        try {
          l({ ...current }, prev);
        } catch (err) {
          ctx.log.warn({ err }, 'Écouteur de réglages en échec');
        }
      }
      return { ...current };
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
