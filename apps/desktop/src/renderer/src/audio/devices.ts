/**
 * Périphériques audio de sortie (enumerateDevices) et leurs changements (devicechange).
 */
export interface AudioOutput {
  deviceId: string;
  label: string;
  groupId: string;
}

export function supportsSinkSelection(): boolean {
  return typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
}

/** Sorties audio connues (« Hisense Party Rocket 160 (Bluetooth) »…). Libellés vides si le navigateur les masque. */
export async function listAudioOutputs(): Promise<AudioOutput[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audiooutput')
      .map((d, i) => ({
        deviceId: d.deviceId,
        groupId: d.groupId,
        label: d.label || (d.deviceId === 'default' ? 'Périphérique par défaut' : `Sortie audio ${i + 1}`),
      }));
  } catch {
    return [];
  }
}

export function onAudioDevicesChange(cb: () => void): () => void {
  const md = navigator.mediaDevices;
  if (!md?.addEventListener) return () => undefined;
  md.addEventListener('devicechange', cb);
  return () => md.removeEventListener('devicechange', cb);
}
