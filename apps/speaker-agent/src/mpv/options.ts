/** Lancement de mpv : arguments, chemin du socket IPC, environnement. */
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface MpvLaunchOptions {
  ipcPath: string;
  audioDevice?: string | null;
  verbose?: boolean;
  extraArgs?: readonly string[];
}

/**
 * Arguments de mpv. Uniquement des options présentes de mpv 0.33 à 0.40 : une option inconnue empêcherait
 * mpv de démarrer.
 */
export function buildMpvArgs(o: MpvLaunchOptions): string[] {
  const args = [
    '--idle=yes',
    '--no-video',
    // Ni mpv.conf, ni input.conf, ni scripts (système ou utilisateur) : une option comme loop-playlist, loop-file
    // ou shuffle casserait le suivi de la playlist. Et pas de youtube-dl pour les adresses http.
    '--no-config',
    '--ytdl=no',
    `--input-ipc-server=${o.ipcPath}`,
    '--input-terminal=no',
    '--quiet',
    `--msg-level=all=${o.verbose ? 'warn' : 'error'}`,
    // Fin de fichier = fin du morceau (pas de maintien sur la dernière image).
    '--keep-open=no',
    '--force-window=no',
    '--audio-display=no',
    // Enchaînement sans blanc : ouvrir l'entrée suivante avant la fin, garder la sortie audio ouverte.
    '--prefetch-playlist=yes',
    '--gapless-audio=weak',
    '--save-position-on-quit=no',
    '--resume-playback=no',
    '--network-timeout=15',
    '--audio-client-name=eundem-speaker',
  ];
  if (o.audioDevice) args.push(`--audio-device=${o.audioDevice}`);
  if (o.extraArgs) args.push(...o.extraArgs);
  return args;
}

/** Socket Unix dans le dossier temporaire, ou tube nommé sous Windows. */
export function defaultIpcPath(
  platform: NodeJS.Platform = process.platform,
  pid: number = process.pid,
  dir: string = tmpdir(),
  tag: string = randomBytes(4).toString('hex'),
): string {
  if (platform === 'win32') return `\\\\.\\pipe\\eundem-speaker-${pid}-${tag}`;
  return path.posix.join(dir, `eundem-speaker-${pid}-${tag}.sock`);
}

/**
 * Environnement de mpv. Lancé par un service systemd (utilisateur dédié), l'agent n'a pas toujours
 * XDG_RUNTIME_DIR : sans lui, mpv ne trouve pas PipeWire / PulseAudio (/run/user/<uid>/…).
 * Posé même si le dossier n'existe pas encore (agent démarré avant la session « linger » de l'utilisateur) :
 * mpv rejoint PipeWire à chaque ouverture de la sortie audio, le son passera dès que le dossier existera.
 */
export function mpvEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  uid: number | undefined = process.getuid?.(),
): NodeJS.ProcessEnv {
  if (platform !== 'linux' || env.XDG_RUNTIME_DIR || uid === undefined) return env;
  return { ...env, XDG_RUNTIME_DIR: `/run/user/${uid}` };
}
