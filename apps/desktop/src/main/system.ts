/** Intégration système : anti-veille (Mode Enceinte) et lancement au démarrage de Windows (avec --hidden). */
import { app, powerSaveBlocker } from 'electron';
import { createLogger } from './log';

const log = createLogger('système');

/**
 * Anti-veille demandé par le renderer quand ce PC joue le Salon (ARCHITECTURE §6 : le Mode Enceinte appelle
 * setKeepAwake(true)). En attendant un canal dédié dans bridge.ts, c'est aussi l'indicateur « Mode Enceinte actif »
 * du processus principal (confirmation avant de quitter, « fermer = réduire » forcé, touches multimédia).
 */
export class KeepAwake {
  private blockerId: number | null = null;

  constructor(private readonly onChange: (active: boolean) => void = () => undefined) {}

  get active(): boolean {
    return this.blockerId !== null && powerSaveBlocker.isStarted(this.blockerId);
  }

  set(on: boolean): void {
    const before = this.active;
    if (on && !before) {
      this.blockerId = powerSaveBlocker.start('prevent-app-suspension');
      log.info('mise en veille bloquée (Mode Enceinte)');
    } else if (!on && this.blockerId !== null) {
      if (powerSaveBlocker.isStarted(this.blockerId)) powerSaveBlocker.stop(this.blockerId);
      this.blockerId = null;
      log.info('mise en veille de nouveau permise');
    }
    if (this.active !== before) this.onChange(this.active);
  }
}

/** Nom de la valeur « Run » du registre pour un profil séparé (le profil par défaut garde l'AppUserModelID). */
export function loginItemName(profile: string): string {
  return `Eundem-${profile}`;
}

/**
 * Arguments de lancement à l'ouverture de session : --hidden, et le profil séparé s'il y en a un (sinon c'est le
 * profil par défaut qui démarrerait). En développement, electron.exe doit recevoir le chemin de l'appli d'abord.
 */
export function loginArgs(profile: string | null): string[] {
  const args = app.isPackaged ? ['--hidden'] : [`"${app.getAppPath()}"`, '--hidden'];
  if (profile) args.push(`--profile=${profile}`);
  return args;
}

/** `profile` : profil séparé (--profile) de l'instance qui demande, chacun ayant sa propre entrée. */
export function getOpenAtLogin(profile: string | null = null): boolean {
  const settings = app.getLoginItemSettings({ args: loginArgs(profile) });
  if (!profile) return settings.openAtLogin;
  // openAtLogin ne lit que la valeur nommée d'après l'AppUserModelID (celle du profil par défaut) : on cherche
  // l'entrée du profil parmi celles qui lancent cet exécutable.
  const name = loginItemName(profile);
  return (settings.launchItems ?? []).some(
    (item) => item.name === name && item.scope === 'user' && item.enabled && item.args.includes(`--profile=${profile}`),
  );
}

export function setOpenAtLogin(on: boolean, profile: string | null = null): void {
  app.setLoginItemSettings({
    openAtLogin: on,
    args: loginArgs(profile),
    ...(profile ? { name: loginItemName(profile) } : {}),
  });
  const which = profile ? ` (profil « ${profile} »)` : '';
  log.info(`lancement au démarrage de Windows ${on ? 'activé' : 'désactivé'}${which}`);
}
