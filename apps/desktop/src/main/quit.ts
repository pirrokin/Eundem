/**
 * « Quitter » depuis l'icône de notification, ou la croix quand la fenêtre ne peut pas se cacher : sur le PC qui joue
 * le Salon (Mode Enceinte), quitter coupe la musique pour tout le monde. D'où la confirmation de DESIGN §7.7 / §10.5 :
 * « Quitter coupera la musique du Salon pour tout le monde. » [Réduire plutôt] (défaut, Échap) [Quitter quand même].
 */
import type { BrowserWindow } from 'electron';
import { ask } from './dialogs';

export interface QuitGuardOptions {
  /** Ce PC joue le Salon (Mode Enceinte). */
  isSpeakerActive(): boolean;
  getWindow(): BrowserWindow | null;
  quit(): void;
  /** « Réduire plutôt » : cacher dans la zone de notification (ou réduire s'il n'y en a pas). */
  putAway(): void;
}

export class QuitGuard {
  private pending: Promise<void> | null = null;

  constructor(private readonly opts: QuitGuardOptions) {}

  /** Quitte tout de suite, ou après confirmation si ce PC joue le Salon. Un seul dialogue à la fois. */
  request(): Promise<void> {
    if (this.pending) return this.pending;
    if (!this.opts.isSpeakerActive()) {
      this.opts.quit();
      return Promise.resolve();
    }
    this.pending = this.confirm().finally(() => {
      this.pending = null;
    });
    return this.pending;
  }

  private async confirm(): Promise<void> {
    const choice = await ask(this.opts.getWindow(), {
      type: 'warning',
      title: 'Quitter Eundem ?',
      message: 'Quitter Eundem ?',
      detail: 'Quitter coupera la musique du Salon pour tout le monde.',
      buttons: ['Réduire plutôt', 'Quitter quand même'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) this.opts.quit();
    else this.opts.putAway();
  }
}
