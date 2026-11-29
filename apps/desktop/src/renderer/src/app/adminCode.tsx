/**
 * Code admin demandé hors de « Qui écoute ? » (DESIGN §6.15, §6.16, §8.1) : pavé de code dans un dialogue.
 *  - `unlockAdminInteractive(profile)` : « Déverrouiller (code admin) » du profil courant (garde le jeton admin) ;
 *  - `verifyAdminCode()` : vérification du code admin (ex. quitter le Mode Enceinte protégé par le PIN admin) ; le jeton
 *    n'est gardé que si le profil courant est lui-même admin ;
 *  - `initAdminCodeGuards()` (une fois, au démarrage) : branche cette vérification sur `useSpeaker.setEnabled(false)`.
 */
import type { Profile } from '@eundem/shared';
import { api } from '../lib/api';
import { bridge } from '../lib/env';
import { errorMessage } from '../lib/errors';
import { useConnection } from '../state/connection';
import { currentProfile, isAdminNow, useProfiles } from '../state/profiles';
import { registerSpeakerExitGuard } from '../state/speaker';
import { customDialog, toast } from '../state/ui';
import { isWindowHidden } from '../theme/apply';
import { PinPad } from '../views/onboarding/OnboardingView';

/** Un code admin est-il défini sur le serveur ? (sans code, le déverrouillage est direct). */
function pinRequired(): boolean {
  return useConnection.getState().info?.adminPinSet ?? true;
}

async function pinDialog(profile: Profile, verify?: (pin: string) => Promise<void>): Promise<boolean> {
  const result = await customDialog<boolean>({
    size: 'sm',
    label: `Code admin de ${profile.name}`,
    render: (close) => <PinPad profile={profile} inDialog verify={verify} onCancel={() => close(false)} onDone={() => close(true)} />,
  });
  return result === true;
}

/** « Déverrouiller (code admin) » : pavé de code du profil admin donné (le jeton est gardé). Résout true si déverrouillé. */
export async function unlockAdminInteractive(profile: Profile): Promise<boolean> {
  if (!profile.isAdmin) return false;
  const s = useProfiles.getState();
  if (s.admin && s.admin.profileId === profile.id && s.admin.expiresAt > Date.now()) return true;
  if (!pinRequired()) {
    try {
      await s.unlock(profile.id);
      return true;
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
      return false;
    }
  }
  return pinDialog(profile);
}

/** Vérifie le code admin (profil courant admin : déverrouillage ; sinon simple vérification). Résout true si correct. */
export async function verifyAdminCode(): Promise<boolean> {
  if (isAdminNow()) return true;
  const me = currentProfile();
  if (me?.isAdmin) return unlockAdminInteractive(me);
  const admin = useProfiles.getState().profiles.find((p) => p.isAdmin);
  if (!admin) {
    toast({ message: 'Impossible de vérifier le code admin : serveur injoignable.', kind: 'error' });
    return false;
  }
  if (!pinRequired()) return true;
  return pinDialog(admin, async (pin) => {
    await api.admin.unlock({ profileId: admin.id, pin });
  });
}

/** Branche la vérification du code admin sur la sortie du Mode Enceinte (réglage « Protéger … par le PIN admin »). */
export function initAdminCodeGuards(): void {
  registerSpeakerExitGuard(async () => {
    if (isWindowHidden()) {
      // Bascule demandée depuis la zone de notification, fenêtre cachée : le pavé de code ne serait pas vu.
      if (bridge && typeof Notification !== 'undefined' && Notification.permission !== 'denied') {
        try {
          new Notification('Eundem', { body: 'Ouvre Eundem pour quitter le Mode Enceinte : le code admin est demandé.' });
        } catch {
          /* notifications indisponibles */
        }
      }
      return false;
    }
    const ok = await verifyAdminCode();
    if (!ok) toast({ message: 'Le Mode Enceinte reste actif : code admin requis.', kind: 'warning' });
    return ok;
  });
}
