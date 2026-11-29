/**
 * Mode Enceinte (ce PC joue le Salon) : réglages mémorisés + état d'exécution (enregistrement comme sortie,
 * périphérique perdu…). Le contrôleur audio/speaker.ts réagit à ce store (démarrage, arrêt, options) et l'annonce au
 * processus principal (bridge.speaker).
 * `setEnabled(false)` applique « Protéger la sortie du Mode Enceinte par le PIN admin » (DESIGN §6.15) : sans droits
 * admin, le code est demandé (garde enregistrée au démarrage par app/adminCode.tsx) ; refus → le mode reste actif.
 */
import { create } from 'zustand';
import type { PlaybackStatus } from '@eundem/shared';
import { getDeviceId } from '../lib/device';
import { getSettingOr, setSetting } from '../lib/storage';
import { isAdminNow } from './profiles';
import { useSalon } from './salon';

export interface SpeakerOptions {
  /** Activer automatiquement au démarrage de l'appli. */
  autoStart: boolean;
  /** Nom de sortie affiché aux autres (« PC du salon · Hisense »). */
  name: string;
  /** Sortie audio choisie (setSinkId) ; '' = périphérique par défaut. */
  sinkId: string;
  sinkLabel: string | null;
  /** Latence retranchée de la position rapportée, ms (0–500). */
  latencyMs: number;
  /** Volume max. de l'enceinte (0–1) : le volume du Salon est mis à l'échelle sous ce plafond. */
  maxVolume: number;
  /** Empêcher la mise en veille pendant le Salon (forcé pendant la lecture). */
  keepAwake: boolean;
  /** Quitter le Mode Enceinte demande le PIN admin. */
  pinProtect: boolean;
}

interface SpeakerState extends SpeakerOptions {
  enabled: boolean;
  /** output.register envoyé et accepté (connexion ouverte). */
  registered: boolean;
  /** La sortie audio choisie a disparu (Bluetooth perdu, enceinte éteinte). */
  sinkLost: boolean;
  sinkLostAt: number | null;
  /** État du lecteur de l'enceinte. */
  status: PlaybackStatus;
  lastError: string | null;

  /**
   * Active / désactive le Mode Enceinte. Désactiver avec `pinProtect` sans droits admin demande le code admin :
   * résout false si c'est refusé (le mode reste actif). Toute bascule venant de l'interface passe par ici.
   */
  setEnabled(on: boolean): Promise<boolean>;
  setOptions(patch: Partial<SpeakerOptions>): void;
}

/** Vérification du code admin avant de quitter le Mode Enceinte (résout true si la sortie est autorisée). */
export type SpeakerExitGuard = () => Promise<boolean>;

let exitGuard: SpeakerExitGuard | null = null;

/** Enregistre la vérification du code admin (pavé de code) utilisée quand `pinProtect` est actif. */
export function registerSpeakerExitGuard(guard: SpeakerExitGuard | null): void {
  exitGuard = guard;
}

const KEYS: Record<keyof SpeakerOptions, Parameters<typeof setSetting>[0]> = {
  autoStart: 'speaker.autoStart',
  name: 'speaker.name',
  sinkId: 'speaker.sinkId',
  sinkLabel: 'speaker.sinkLabel',
  latencyMs: 'speaker.latencyMs',
  maxVolume: 'speaker.maxVolume',
  keepAwake: 'speaker.keepAwake',
  pinProtect: 'speaker.pinProtect',
};

export const DEFAULT_SPEAKER_NAME = 'PC du salon · Hisense';

export const useSpeaker = create<SpeakerState>()((set, get) => ({
  enabled: false,
  autoStart: getSettingOr('speaker.autoStart', false),
  name: getSettingOr('speaker.name', DEFAULT_SPEAKER_NAME),
  sinkId: getSettingOr('speaker.sinkId', ''),
  sinkLabel: getSettingOr('speaker.sinkLabel', null),
  latencyMs: getSettingOr('speaker.latencyMs', 0),
  maxVolume: getSettingOr('speaker.maxVolume', 1),
  keepAwake: getSettingOr('speaker.keepAwake', true),
  pinProtect: getSettingOr('speaker.pinProtect', false),
  registered: false,
  sinkLost: false,
  sinkLostAt: null,
  status: 'idle',
  lastError: null,

  async setEnabled(on) {
    if (on === get().enabled) return true;
    if (!on && get().pinProtect && !isAdminNow()) {
      // Sans garde enregistrée (ne devrait pas arriver), la protection l'emporte.
      const allowed = exitGuard ? await exitGuard().catch(() => false) : false;
      if (!allowed) return false;
      if (!get().enabled) return true;
    }
    set({ enabled: on, ...(on ? {} : { registered: false, sinkLost: false, sinkLostAt: null, status: 'idle' as const }) });
    setSetting('speaker.enabled', on);
    return true;
  },

  setOptions(patch) {
    set(patch);
    for (const [k, v] of Object.entries(patch) as Array<[keyof SpeakerOptions, unknown]>) {
      setSetting(KEYS[k], v as never);
    }
  },
}));

/** Identifiant de sortie de ce PC côté serveur. */
export function speakerOutputId(): string {
  return `client:${getDeviceId()}`;
}

/** Ce PC est-il la sortie active du Salon ? */
export function useIsActiveSpeaker(): boolean {
  const enabled = useSpeaker((s) => s.enabled);
  const outputId = useSalon((s) => s.session?.outputId ?? null);
  return enabled && outputId === speakerOutputId();
}

/** Le Mode Enceinte était actif à la fermeture (pour « activer au démarrage »). */
export function speakerWasEnabled(): boolean {
  return getSettingOr('speaker.enabled', false);
}
