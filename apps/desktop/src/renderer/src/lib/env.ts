/**
 * Environnement d'exécution : appli Windows (Electron, `window.eundem` exposé par le preload) ou version web
 * (servie par le serveur, téléphones et PC sans l'appli). Tout ce qui dépend de la plateforme passe par ici.
 */
import type { ClientPlatform } from '@eundem/shared';
import type { EundemBridge, LaunchArgs } from '../../../shared/bridge';
import { version as packageVersion } from '../../../../package.json';

/** Pont Electron, ou null en version web. */
export const bridge: EundemBridge | null = typeof window !== 'undefined' && window.eundem ? window.eundem : null;

/** true dans l'appli Windows (Electron). */
export const isDesktop: boolean = bridge !== null;

/** Version de l'appli (Electron : celle du paquet installé ; web : celle du build). */
export const appVersion: string = bridge?.appVersion ?? packageVersion;

export const launchArgs: LaunchArgs = bridge?.launch ?? { screenshotTour: false, serverUrl: null, startedHidden: false };

/** Adresse par défaut du serveur sur le desktop (cf. ARCHITECTURE §1). */
export const DEFAULT_SERVER_URL = 'http://192.168.1.67:4747';

const searchParams = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams();

/** Mode sans échec demandé par l'URL (`?safe=1`) ; Maj maintenue au lancement est gérée par le runtime des mods. */
export const safeModeFromUrl = searchParams.get('safe') === '1';

export function isMobileUserAgent(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|iPhone|iPad|iPod|Mobile|Silk/i.test(navigator.userAgent);
}

/** Plateforme annoncée au serveur dans `hello`. */
export function clientPlatform(): ClientPlatform {
  if (bridge) {
    if (bridge.platform === 'win32') return 'windows';
    if (bridge.platform === 'darwin') return 'mac';
    return 'linux';
  }
  return isMobileUserAgent() ? 'mobile' : 'web';
}

/** Petit nom de l'appareil : « PC », « Téléphone » ou « Navigateur ». */
export function deviceKindLabel(): string {
  const p = clientPlatform();
  if (p === 'mobile') return 'Téléphone';
  if (p === 'web') return 'Navigateur';
  return 'PC';
}

/** Libellé de « cet appareil » dans le sélecteur de sortie et la pastille de contexte. */
export function thisDeviceLabel(): string {
  return clientPlatform() === 'mobile' ? 'Ce téléphone' : 'Ce PC';
}

export type Viewport = 'desktop' | 'tablet' | 'mobile';

/** Points de rupture de DESIGN §4 : mobile < 720 px, tablette < 960 px (web). */
export function currentViewport(width = window.innerWidth): Viewport {
  if (width < 720) return 'mobile';
  if (width < 960) return 'tablet';
  return 'desktop';
}

export function prefersReducedMotion(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function prefersReducedTransparency(): boolean {
  return typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-transparency: reduce)').matches;
}
