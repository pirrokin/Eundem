/**
 * Icône de la zone de notification : clic = afficher la fenêtre ; menu français
 * (morceau en cours, Afficher, Lecture/Pause, Suivant, Précédent, Quitter).
 * « Quitter » passe par actions.quit(), qui demande confirmation sur le PC qui joue le Salon (quit.ts).
 * La case « Mode Enceinte » reflète l'état envoyé par le renderer (bridge.speaker.setState) et lui demande de basculer.
 */
import { Menu, Tray, nativeImage, type MenuItemConstructorOptions } from 'electron';
import type { MediaCommand, NowPlayingInfo, SpeakerModeState } from '../shared/bridge';
import { createLogger } from './log';
import { resourcePath } from './paths';

const log = createLogger('notification');
/** Windows tronque l'infobulle à 127 caractères. */
const TOOLTIP_MAX = 127;

export interface TrayActions {
  show(): void;
  command(cmd: MediaCommand): void;
  quit(): void;
  /** Demande au renderer de basculer le Mode Enceinte. */
  toggleSpeaker(): void;
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export function describeTrack(info: NowPlayingInfo | null): string | null {
  if (!info?.title) return null;
  return info.artist ? `${info.title} — ${info.artist}` : info.title;
}

export class TrayController {
  private tray: Tray | null = null;
  private nowPlaying: NowPlayingInfo | null = null;
  private speaker: SpeakerModeState = { active: false, name: null };

  constructor(private readonly actions: TrayActions) {}

  get available(): boolean {
    return !!this.tray && !this.tray.isDestroyed();
  }

  create(): void {
    if (this.available) return;
    // tray@2x.png est choisi automatiquement sur les écrans à 200 %.
    const image = nativeImage.createFromPath(resourcePath('tray.png'));
    if (image.isEmpty()) log.warn(`icône introuvable : ${resourcePath('tray.png')}`);
    try {
      this.tray = new Tray(image);
    } catch (err) {
      log.error('icône de notification impossible à créer', err);
      this.tray = null;
      return;
    }
    this.tray.on('click', () => this.actions.show());
    this.refresh();
  }

  setNowPlaying(info: NowPlayingInfo): void {
    this.nowPlaying = info;
    this.refresh();
  }

  setSpeaker(state: SpeakerModeState): void {
    this.speaker = state;
    this.refresh();
  }

  /** Bulle d'information affichée la première fois que la croix cache la fenêtre. */
  showBackgroundHint(): void {
    if (!this.available) return;
    this.tray?.displayBalloon({
      iconType: 'info',
      title: 'Eundem reste ouvert',
      content: 'La musique continue en arrière-plan. Clique sur l’icône pour rouvrir Eundem, ou choisis « Quitter » dans son menu.',
      respectQuietTime: true,
    });
  }

  destroy(): void {
    if (this.available) this.tray?.destroy();
    this.tray = null;
  }

  private refresh(): void {
    const tray = this.tray;
    if (!tray || tray.isDestroyed()) return;
    const info = this.nowPlaying;
    const track = describeTrack(info);
    const context = info?.context === 'salon' ? 'Salon' : 'Écoute perso';
    tray.setToolTip(truncate(track ? `Eundem — ${track} (${context})` : 'Eundem', TOOLTIP_MAX));

    const items: MenuItemConstructorOptions[] = [];
    if (track) {
      items.push({ label: truncate(`${info?.playing ? '▶' : '❚❚'}  ${track}`, 64), enabled: false });
      items.push({ label: context, enabled: false });
      items.push({ type: 'separator' });
    }
    items.push(
      { label: 'Afficher', click: () => this.actions.show() },
      { type: 'separator' },
      { label: info?.playing ? 'Pause' : 'Lecture', click: () => this.actions.command('toggle') },
      { label: 'Suivant', enabled: info?.canNext ?? true, click: () => this.actions.command('next') },
      { label: 'Précédent', enabled: info?.canPrevious ?? true, click: () => this.actions.command('previous') },
      { type: 'separator' },
      {
        label: this.speaker.active && this.speaker.name ? `Mode Enceinte (${truncate(this.speaker.name, 40)})` : 'Mode Enceinte',
        type: 'checkbox',
        checked: this.speaker.active,
        click: () => this.actions.toggleSpeaker(),
      },
      { type: 'separator' },
      { label: 'Quitter', click: () => this.actions.quit() },
    );
    tray.setContextMenu(Menu.buildFromTemplate(items));
  }
}
