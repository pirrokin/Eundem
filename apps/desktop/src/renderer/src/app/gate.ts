/**
 * Porte d'entrée de l'appli (DESIGN §6.16) : connexion au serveur (desktop, 1er lancement) → première configuration
 * (needsSetup) → « Qui écoute ? » → « Ce PC et l'enceinte » (desktop, une fois) → appli.
 */
import { create } from 'zustand';
import { isDesktop } from '../lib/env';
import { getSettingOr } from '../lib/storage';
import { useConnection } from '../state/connection';
import { askProfileOnStartup, cachedProfile, useProfiles } from '../state/profiles';

export type Gate = 'boot' | 'server' | 'unreachable' | 'setup' | 'profiles' | 'speaker' | 'ready';

interface GateState {
  gate: Gate;
  /** « Qui écoute ? » déjà passé pendant ce lancement (le réglage « demander au démarrage » ne revient pas). */
  pickedThisLaunch: boolean;
  set(gate: Gate): void;
}

export const useGate = create<GateState>()((set) => ({
  gate: 'boot',
  pickedThisLaunch: false,
  set: (gate) => set({ gate }),
}));

// Plus de profil courant dans l'appli (« Changer de profil », profil supprimé ailleurs, jeton refusé…) : retour à
// « Qui écoute ? » (sinon l'appli resterait ouverte sans profil : requêtes anonymes, favoris refusés, WS anonyme).
useProfiles.subscribe((cur, prev) => {
  if (!prev.currentId || cur.currentId || useGate.getState().gate !== 'ready') return;
  useGate.setState({ gate: 'profiles', pickedThisLaunch: false });
  if (!cur.loaded) void useProfiles.getState().load().catch(() => undefined);
});

/** Étape suivante une fois le serveur joint. */
export async function continueAfterServer(): Promise<void> {
  const info = useConnection.getState().info;
  if (info?.needsSetup) {
    useGate.getState().set('setup');
    return;
  }
  try {
    await useProfiles.getState().load();
  } catch {
    useGate.getState().set('unreachable');
    return;
  }
  continueAfterSetup();
}

export function continueAfterSetup(): void {
  const p = useProfiles.getState();
  const known = p.currentId && p.profiles.some((x) => x.id === p.currentId);
  const ask = askProfileOnStartup() && !useGate.getState().pickedThisLaunch;
  if (!known || ask) {
    useGate.getState().set('profiles');
    return;
  }
  continueAfterProfile();
}

export function continueAfterProfile(): void {
  useGate.setState({ pickedThisLaunch: true });
  if (isDesktop && !getSettingOr('onboarding.speakerAsked', false)) {
    useGate.getState().set('speaker');
    return;
  }
  useGate.getState().set('ready');
}

/** Démarrage : décide de la première étape. */
export async function bootGate(): Promise<void> {
  const conn = useConnection.getState();
  if (isDesktop && !conn.configured) {
    useGate.getState().set('server');
    return;
  }
  const info = await conn.refresh();
  if (!info) {
    // Serveur injoignable : si un profil est connu, on ouvre l'appli (le WebSocket réessaie, bandeau affiché).
    if (useProfiles.getState().currentId && cachedProfile()) {
      useGate.getState().set('ready');
      return;
    }
    useGate.getState().set(isDesktop ? 'server' : 'unreachable');
    return;
  }
  await continueAfterServer();
}
