/**
 * Identité de l'appareil : identifiant stable (généré une fois, conservé dans les réglages) et nom lisible.
 * L'identifiant sert d'id de sortie côté serveur (« client:<deviceId> ») : il ne doit jamais changer.
 */
import { getSetting, setSetting } from './storage';
import { clientPlatform, deviceKindLabel } from './env';

/** Identifiant aléatoire base64url (crypto.getRandomValues : disponible aussi hors contexte sécurisé, ex. http://192.168.1.67). */
export function randomId(bytes = 12): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function getDeviceId(): string {
  const existing = getSetting('device.id');
  if (typeof existing === 'string' && existing.length >= 8) return existing;
  const id = randomId(12);
  setSetting('device.id', id);
  return id;
}

/** Nom annoncé au serveur : réglage explicite, sinon « PC de Kinam » / « Téléphone de Léa ». */
export function deviceName(profileName: string | null): string {
  const custom = getSetting('device.name');
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  const kind = deviceKindLabel();
  return profileName ? `${kind} de ${profileName}` : kind;
}

export function isPhone(): boolean {
  return clientPlatform() === 'mobile';
}
