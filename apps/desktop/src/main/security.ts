/**
 * Permissions web accordées au renderer (qui exécute aussi les scripts des mods) : le strict utile à un lecteur
 * de musique. Le micro et la caméra sont refusés ; la vérification « media/audio » reste vraie pour que
 * enumerateDevices() nomme les sorties audio et que setSinkId() puisse viser l'enceinte (Mode Enceinte).
 */
import type { Session } from 'electron';

const GRANTED = new Set<string>([
  'notifications',
  'fullscreen',
  'clipboard-sanitized-write',
  'speaker-selection',
  'screen-wake-lock',
  'persistent-storage',
]);

export function applyPermissionPolicy(ses: Session): void {
  ses.setPermissionRequestHandler((_webContents, permission, callback) => callback(GRANTED.has(permission)));
  ses.setPermissionCheckHandler(
    (_webContents, permission, _origin, details) =>
      GRANTED.has(permission) || (permission === 'media' && details.mediaType === 'audio'),
  );
}
