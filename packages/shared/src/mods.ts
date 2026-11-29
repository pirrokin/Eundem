/**
 * Mods : dossiers installés dans %APPDATA%/Eundem/mods/<id>/ avec un manifest.json.
 *  - kind 'theme' : un thème (options + variables CSS) + CSS facultatif ; sans code.
 *  - kind 'mod'   : CSS et/ou script JS exécuté dans le renderer (sans accès Node), via l'API `EundemModAPI`.
 * Rechargement à chaud : toute modification du dossier est poussée au renderer.
 * Les mods avec script ne s'activent qu'après confirmation explicite de l'utilisateur.
 */
import type { ThemeDefinition } from './theme.js';

export const MOD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/;
export const MOD_MANIFEST_FILE = 'manifest.json';

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  author?: string;
  description?: string;
  kind: 'theme' | 'mod';
  /** Pour kind 'theme' (l'id du thème = id du mod). */
  theme?: Omit<ThemeDefinition, 'id'>;
  /** Fichiers CSS relatifs au dossier du mod. */
  styles?: string[];
  /** Fichier JS relatif au dossier du mod. */
  script?: string;
  /** Image d'aperçu relative au dossier du mod. */
  preview?: string;
  minAppVersion?: string;
  homepage?: string;
}

export interface ModInfo {
  manifest: ModManifest;
  /** Chemin absolu du dossier. */
  path: string;
  enabled: boolean;
  hasScript: boolean;
  /** Erreur de chargement (manifest invalide, fichier manquant…). */
  error: string | null;
  updatedAt: number;
}

export interface ModContent {
  id: string;
  manifest: ModManifest;
  /** CSS concaténé de `styles`. */
  css: string;
  script: string | null;
  previewDataUrl: string | null;
}

/** Sous-ensemble d'AnalyserNode (le paquet partagé reste sans dépendance au DOM). */
export interface AnalyserLike {
  fftSize: number;
  readonly frequencyBinCount: number;
  getByteFrequencyData(array: Uint8Array): void;
  getByteTimeDomainData(array: Uint8Array): void;
}

/** Événements auxquels un mod peut s'abonner. */
export interface ModEvents {
  /** Le morceau en cours a changé (contexte actif : perso ou Salon). */
  trackchange: { trackId: string | null; title: string | null; artist: string | null; coverUrl: string | null };
  playstate: { playing: boolean; positionMs: number; durationMs: number; context: 'local' | 'salon' };
  queuechange: { context: 'local' | 'salon'; length: number };
  themechange: { themeId: string };
  route: { path: string };
}

/** API passée aux scripts de mods : `export default (api) => { … ; return () => cleanup }` ou via window.Eundem. */
export interface EundemModAPI {
  readonly version: string;
  readonly modId: string;
  on<K extends keyof ModEvents>(event: K, cb: (payload: ModEvents[K]) => void): () => void;
  player: {
    play(): void;
    pause(): void;
    toggle(): void;
    next(): void;
    previous(): void;
    getState(): ModEvents['playstate'] & ModEvents['trackchange'];
  };
  theme: {
    /** Surcharge des variables CSS (clés sans --eu-). Retourne une fonction d'annulation. */
    setVars(vars: Record<string, string>): () => void;
    getVars(): Record<string, string>;
    registerTheme(theme: ThemeDefinition): () => void;
  };
  ui: {
    /** Ajoute du CSS ; retourne une fonction de retrait. */
    addStyle(css: string): () => void;
    toast(message: string, kind?: 'info' | 'success' | 'error'): void;
    /** Ajoute un lien dans la barre latérale (icône = nom d'icône lucide, ex. « sparkles »). */
    addSidebarItem(item: { id: string; label: string; icon?: string; onClick: () => void }): () => void;
    navigate(path: string): void;
  };
  audio: {
    /** Analyseur Web Audio (AnalyserNode) de la lecture LOCALE (null en mode Salon ou si indisponible). */
    getAnalyser(): AnalyserLike | null;
  };
  storage: {
    get<T = unknown>(key: string): T | undefined;
    set(key: string, value: unknown): void;
  };
}
