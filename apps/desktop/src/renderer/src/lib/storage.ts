/**
 * Réglages persistants du renderer.
 *  - Desktop : `bridge.settings` (userData/settings.json, partagé avec le processus principal).
 *  - Web : `localStorage`, clés préfixées « eundem. » (valeurs JSON ; une chaîne brute est aussi acceptée).
 * Les valeurs sont chargées UNE fois au démarrage (`initSettings`) dans un cache mémoire : les lectures sont synchrones,
 * les écritures mettent le cache à jour tout de suite puis persistent en arrière-plan.
 */
import { useCallback, useSyncExternalStore } from 'react';
import type { ThemeDefinition } from '@eundem/shared';
import { bridge } from './env';

/** Préfixe des clés en version web (ex. « eundem.profile.id »). */
export const WEB_STORAGE_PREFIX = 'eundem.';

export type PanelTab = 'queue' | 'history' | 'lyrics' | 'activity';
export type PlaybackContext = 'local' | 'salon';
export type RepeatMode = 'off' | 'all' | 'one';

export interface AdminTokenRecord {
  profileId: string;
  token: string;
  expiresAt: number;
}

/** Réglages de l'éditeur de thème (appliqués par-dessus le thème actif, couche eu.user). */
export interface UserThemeSettings {
  /** Accent fixe (#rrggbb) ; null = celui du thème. */
  accent?: string | null;
  /** L'accent suit la pochette (prioritaire sur `accent`). */
  dynamicAccent?: boolean;
  /** Palette : 'single' = une seule couleur (le Salon prend la couleur d'accent, comme le reste). */
  palette?: 'full' | 'single';
  /** Couleur du Salon (#rrggbb) ; ignorée en palette 'single'. */
  salon?: string;
  /** Couleur des boutons principaux (#rrggbb) ; défaut : celle du thème. */
  buttons?: string;
  /** Part de transparence de la fenêtre, 0–0,4 (0 = opaque) : le bureau se devine derrière, flouté. */
  windowAlpha?: number;
  background?: 'artwork' | 'gradient' | 'solid' | 'image';
  /** Image de fond (data:/https:) pour background = 'image'. */
  backgroundImage?: string | null;
  /** Flou du fond, px (0–120). */
  blur?: number;
  /** Assombrissement du fond, 0–0,8. */
  dim?: number;
  /** Intensité du verre, 0–1. */
  glass?: number;
  /** Économie d'effets : aucun backdrop-filter. */
  saveEffects?: boolean;
  /** Facteur des rayons, 0–1,5. */
  radiusK?: number;
  density?: 'compact' | 'comfortable';
  /** Police du texte : 'inter' | 'system' | nom d'une police fournie par un mod. */
  fontText?: string;
  /** Police des titres : 'bricolage' | 'inter'. */
  fontDisplay?: string;
  sidebar?: 'full' | 'rail';
  playerPosition?: 'bottom' | 'top';
  /** Animations : système / complètes / réduites. */
  motion?: 'system' | 'full' | 'reduced';
  /** Mouvement (dérive) du fond. */
  backgroundMotion?: boolean;
  /** Flou de profondeur des paroles. */
  lyricsBlur?: boolean;
  /** Le fond suit la page affichée ou le morceau en cours. */
  backgroundFollows?: 'page' | 'track';
}

/** Schéma typé de toutes les clés (ajoute ici toute nouvelle clé). */
export interface SettingsSchema {
  /** Desktop : adresse du serveur choisie à l'accueil (ex. http://192.168.1.67:4747). */
  'server.url': string;
  /** Identifiant stable de l'appareil (généré une fois). */
  'device.id': string;
  /** Nom de l'appareil annoncé au serveur (vide = automatique). */
  'device.name': string;
  'profile.id': string | null;
  /** Dernier profil connu (affichage hors ligne). */
  'profile.cache': { id: string; name: string; color: string; emoji: string | null; avatarId?: string | null; isAdmin: boolean } | null;
  'profile.lastId': string | null;
  'admin.token': AdminTokenRecord | null;
  /** Demander « Qui écoute ? » à chaque démarrage. */
  'profile.askOnStartup': boolean;

  'player.context': PlaybackContext;
  'player.volume': number;
  'player.muted': boolean;
  'player.shuffle': boolean;
  'player.repeat': RepeatMode;
  /** Fondu enchaîné perso, ms (0–12000). */
  'player.crossfadeMs': number;
  /** Lecture automatique quand la file perso est vide. */
  'player.autoplay': boolean;
  /** Périphérique de sortie de l'écoute perso (setSinkId ; '' = défaut système). */
  'player.sinkId': string;
  /** Touches multimédia : « ma lecture perso » ou « le contexte actif ». */
  'player.mediaKeys': 'local' | 'active';
  /** Morceaux du Salon : volume avant la coupure du son (Ctrl+M). */
  'salon.lastVolume': number;
  /** Mode Discret : toasts d'activité réduits à ce qui te concerne. */
  'salon.discreet': boolean;
  /** « Écouter aussi ici » : cet appareil suit le Salon en plus de l'enceinte (casque…). */
  'salon.listenHere': boolean;
  /** Avance de cette écoute, ms (−500 à 500) : positive pour un casque en retard (Bluetooth), négative s'il est en avance. */
  'salon.listenLatencyMs': number;
  /** Volume de cette écoute (0–1), indépendant du volume du Salon. */
  'salon.listenVolume': number;
  /** Décalage des paroles synchronisées, ms, par identifiant de morceau (DESIGN §6.14, pas de 100 ms). */
  'lyrics.offsets': Record<string, number>;

  'speaker.enabled': boolean;
  'speaker.autoStart': boolean;
  'speaker.name': string;
  'speaker.sinkId': string;
  'speaker.sinkLabel': string | null;
  /** Latence de l'enceinte retranchée de la position rapportée, ms (0–500). */
  'speaker.latencyMs': number;
  /** Volume max. de l'enceinte, 0–1. */
  'speaker.maxVolume': number;
  'speaker.keepAwake': boolean;
  'speaker.pinProtect': boolean;

  'theme.id': string;
  'theme.user': UserThemeSettings;
  /** Web : thèmes perso enregistrés localement (desktop : enregistrés comme mods). */
  'theme.custom': ThemeDefinition[];
  /** Fond du dernier thème (desktop : évite le flash au démarrage). */
  'theme.lastBg': string;

  'ui.panelOpen': boolean;
  'ui.panelTab': PanelTab;
  'ui.panelWidth': number;
  'ui.sidebarWidth': number;
  /** Bulles d'aide déjà vues. */
  'ui.tipsSeen': string[];
  'search.recent': string[];
  /** Vues bibliothèque : préférences d'affichage mémorisées (tri, grille/liste, colonnes). */
  'library.albumsSort': 'added' | 'title' | 'artist' | 'year';
  'library.albumsLayout': 'grid' | 'list';
  'library.artistsLayout': 'list' | 'grid';
  'library.recentMode': 'albums' | 'tracks';
  'library.songsColumns': string[];

  'mods.hotReload': boolean;
  /** Web : CSS perso injecté dans @layer eu.mods. */
  'mods.webCss': string;
  /** Stockage des scripts de mods (`api.storage`), par identifiant de mod. */
  'mods.storage': Record<string, Record<string, unknown>>;
  /** Mods dont le script a été confirmé (dialogue « Activer « X » ? ») : sans cela, un script n'est jamais exécuté. */
  'mods.scriptConfirmed': Record<string, true>;

  /** Étape « Ce PC et l'enceinte » déjà proposée. */
  'onboarding.speakerAsked': boolean;

  /** Tenu par le processus principal (lecture seule ici ; écrire via bridge.app.setCloseToTray). Défaut true. */
  'app.closeToTray': boolean;
}

export type SettingKey = keyof SettingsSchema;

let cache: Record<string, unknown> = {};
let initialized = false;
const listeners = new Map<string, Set<() => void>>();

function parseStored(raw: string | null): unknown {
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Charge tous les réglages (à appeler avant le premier rendu). */
export async function initSettings(): Promise<void> {
  if (initialized) return;
  initialized = true;
  if (bridge) {
    try {
      cache = { ...(await bridge.settings.getAll()) };
    } catch (err) {
      console.error('[eundem] lecture des réglages impossible', err);
      cache = {};
    }
    return;
  }
  cache = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(WEB_STORAGE_PREFIX)) continue;
      cache[key.slice(WEB_STORAGE_PREFIX.length)] = parseStored(localStorage.getItem(key));
    }
  } catch {
    /* stockage indisponible (navigation privée) : réglages en mémoire seulement */
  }
}

export function getSetting<K extends SettingKey>(key: K): SettingsSchema[K] | undefined {
  const v = cache[key];
  return v === null && !nullableKeys.has(key) ? undefined : (v as SettingsSchema[K] | undefined);
}

export function getSettingOr<K extends SettingKey>(key: K, fallback: SettingsSchema[K]): SettingsSchema[K] {
  const v = getSetting(key);
  return v === undefined ? fallback : v;
}

/** Clés dont `null` est une valeur légitime (sinon null = absent). */
const nullableKeys = new Set<string>(['profile.id', 'profile.cache', 'profile.lastId', 'admin.token', 'speaker.sinkLabel']);

export function setSetting<K extends SettingKey>(key: K, value: SettingsSchema[K] | undefined): void {
  if (value === undefined) delete cache[key];
  else cache[key] = value;
  if (bridge) {
    bridge.settings.set(key, value === undefined ? null : value).catch((err: unknown) => {
      console.error(`[eundem] enregistrement du réglage ${key} impossible`, err);
    });
  } else {
    try {
      if (value === undefined) localStorage.removeItem(WEB_STORAGE_PREFIX + key);
      else localStorage.setItem(WEB_STORAGE_PREFIX + key, JSON.stringify(value));
    } catch {
      /* quota ou stockage indisponible */
    }
  }
  const set = listeners.get(key);
  if (set) for (const cb of [...set]) cb();
}

export function subscribeSetting(key: SettingKey, cb: () => void): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(cb);
  return () => {
    set.delete(cb);
  };
}

/** Lit un réglage et se réabonne à ses changements : `const [v, setV] = useSetting('player.crossfadeMs', 0)`. */
export function useSetting<K extends SettingKey>(
  key: K,
  fallback: SettingsSchema[K],
): [SettingsSchema[K], (value: SettingsSchema[K]) => void] {
  const subscribe = useCallback((cb: () => void) => subscribeSetting(key, cb), [key]);
  const raw = useSyncExternalStore(subscribe, () => getSetting(key));
  const set = useCallback((value: SettingsSchema[K]) => setSetting(key, value), [key]);
  return [raw === undefined ? fallback : raw, set];
}

/** Tous les réglages connus (diagnostic, page « À propos »). */
export function dumpSettings(): Record<string, unknown> {
  return { ...cache };
}
