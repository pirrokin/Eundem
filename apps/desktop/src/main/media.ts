/**
 * Commandes multimédia : touches du clavier (globalShortcut), boutons de miniature de la barre des tâches,
 * titre de la fenêtre « Titre — Artiste ».
 *
 * Touches multimédia : la gestion de Chromium (HardwareMediaKeyHandling) reste active, pour que l'appli apparaisse
 * dans les contrôles média de Windows (SMTC : volet du volume, écran de verrouillage) via navigator.mediaSession.
 * Mais SMTC ne voit que l'audio joué sur ce PC : pour qu'un PC télécommande du Salon réponde aussi aux touches, on les
 * prend en plus avec globalShortcut (RegisterHotKey), seulement tant qu'Eundem a quelque chose à piloter (lecture,
 * morceau chargé, Mode Enceinte) : le reste du temps, elles restent aux autres lecteurs du PC. RegisterHotKey consomme
 * la touche avant qu'elle ne parvienne à SMTC : pas de commande en double.
 */
import { globalShortcut, nativeImage, type BrowserWindow, type NativeImage, type ThumbarButton } from 'electron';
import type { MediaCommand, NowPlayingInfo } from '../shared/bridge';
import { createLogger } from './log';
import { resourcePath } from './paths';
import { describeTrack } from './tray';

const log = createLogger('multimédia');

const MEDIA_KEYS: ReadonlyArray<readonly [accelerator: string, command: MediaCommand]> = [
  ['MediaPlayPause', 'toggle'],
  ['MediaNextTrack', 'next'],
  ['MediaPreviousTrack', 'previous'],
  ['MediaStop', 'stop'],
];

const COMMANDS = new Set<MediaCommand>(['play', 'pause', 'toggle', 'next', 'previous', 'stop']);

export function isMediaCommand(value: unknown): value is MediaCommand {
  return typeof value === 'string' && COMMANDS.has(value as MediaCommand);
}

const clean = (value: unknown, max: number): string | null =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null;

/** Eundem a-t-il quelque chose à piloter avec les touches multimédia ? */
export function wantsMediaKeys(info: NowPlayingInfo, speakerActive: boolean): boolean {
  return speakerActive || info.playing || info.title !== null;
}

/** Valide ce qu'envoie le renderer (on ne fait confiance à aucune forme). */
export function parseNowPlaying(raw: unknown): NowPlayingInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  return {
    playing: r['playing'] === true,
    title: clean(r['title'], 300),
    artist: clean(r['artist'], 300),
    context: r['context'] === 'salon' ? 'salon' : 'local',
    canPrevious: r['canPrevious'] !== false,
    canNext: r['canNext'] !== false,
  };
}

export class MediaController {
  private nowPlaying: NowPlayingInfo = {
    playing: false,
    title: null,
    artist: null,
    context: 'local',
    canPrevious: true,
    canNext: true,
  };
  private registered: string[] = [];
  /** Les touches ont été demandées (même si certaines étaient déjà prises par une autre appli). */
  private holding = false;
  private shortcutsAllowed = false;
  /** Touches déjà signalées comme prises ailleurs : on ne le répète pas à chaque reprise. */
  private readonly warned = new Set<string>();
  private icons: Record<'prev' | 'play' | 'pause' | 'next', NativeImage> | null = null;

  constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly dispatch: (cmd: MediaCommand) => void,
    private readonly isSpeakerActive: () => boolean = () => false,
  ) {}

  get current(): NowPlayingInfo {
    return this.nowPlaying;
  }

  /** Touches multimédia actuellement prises par Eundem. */
  get shortcuts(): readonly string[] {
    return this.registered;
  }

  /** Autorise la prise des touches (pas pendant une visite pour captures) ; false les rend aussitôt. */
  allowShortcuts(on: boolean): void {
    this.shortcutsAllowed = on;
    this.refreshShortcuts();
  }

  /** Prend ou rend les touches selon ce qu'il y a à piloter (appelé à chaque changement de lecture ou de Mode Enceinte). */
  refreshShortcuts(): void {
    const want = this.shortcutsAllowed && wantsMediaKeys(this.nowPlaying, this.isSpeakerActive());
    if (want && !this.holding) this.registerShortcuts();
    else if (!want && this.holding) this.unregisterShortcuts();
  }

  private registerShortcuts(): void {
    this.holding = true;
    for (const [accelerator, command] of MEDIA_KEYS) {
      try {
        if (globalShortcut.register(accelerator, () => this.dispatch(command))) this.registered.push(accelerator);
        else if (!this.warned.has(accelerator)) {
          this.warned.add(accelerator);
          log.warn(`touche ${accelerator} déjà prise par une autre application`);
        }
      } catch (err) {
        log.warn(`touche ${accelerator} non enregistrée`, err);
      }
    }
  }

  private unregisterShortcuts(): void {
    this.holding = false;
    for (const accelerator of this.registered.splice(0)) globalShortcut.unregister(accelerator);
  }

  setNowPlaying(info: NowPlayingInfo): void {
    this.nowPlaying = info;
    this.apply();
    this.refreshShortcuts();
  }

  /** Réapplique titre et boutons (à chaque affichage : Windows recrée le bouton de la barre des tâches). */
  apply(): void {
    const win = this.getWindow();
    if (!win) return;
    const track = describeTrack(this.nowPlaying);
    win.setTitle(track ?? 'Eundem');
    if (process.platform !== 'win32' || !win.isVisible()) return;
    const icons = this.loadIcons();
    const { playing, canPrevious, canNext } = this.nowPlaying;
    // Electron 45 refuse tout le jeu de boutons si un drapeau vaut 'enabled' : on n'indique que 'disabled'.
    const state = (enabled: boolean): Pick<ThumbarButton, 'flags'> => (enabled ? {} : { flags: ['disabled'] });
    const buttons: ThumbarButton[] = [
      { tooltip: 'Précédent', icon: icons.prev, ...state(canPrevious), click: () => this.dispatch('previous') },
      {
        tooltip: playing ? 'Pause' : 'Lecture',
        icon: playing ? icons.pause : icons.play,
        click: () => this.dispatch('toggle'),
      },
      { tooltip: 'Suivant', icon: icons.next, ...state(canNext), click: () => this.dispatch('next') },
    ];
    if (!win.setThumbarButtons(buttons)) log.warn('boutons de miniature refusés par Windows');
  }

  private loadIcons(): Record<'prev' | 'play' | 'pause' | 'next', NativeImage> {
    if (!this.icons) {
      // thumb-*@2x.png est pris automatiquement sur les écrans à 200 %.
      const load = (name: string): NativeImage => nativeImage.createFromPath(resourcePath(`thumb-${name}.png`));
      this.icons = { prev: load('prev'), play: load('play'), pause: load('pause'), next: load('next') };
      if (Object.values(this.icons).some((icon) => icon.isEmpty())) log.warn('icônes de miniature introuvables');
    }
    return this.icons;
  }
}
