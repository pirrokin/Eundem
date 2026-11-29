/** Ligne de commande : options, variables d'environnement équivalentes, validation. */
import { hostname as osHostname } from 'node:os';
import { parseArgs } from 'node:util';
import { DEFAULT_PORT } from '@eundem/shared';
import { DEVICE_ID_PATTERN } from './device-id.js';
import { errorMessage } from './util.js';

export interface AgentConfig {
  /** Origine du serveur, sans « / » final, ex. http://192.168.1.67:4747. */
  serverUrl: string;
  /** Nom de la sortie affiché dans l'appli. */
  name: string;
  mpvPath: string;
  /** Identifiant imposé (sinon : fichier device-id). */
  deviceId: string | null;
  /** Valeur de --audio-device pour mpv. */
  audioDevice: string | null;
  verbose: boolean;
}

export type CliResult =
  | { kind: 'run'; config: AgentConfig }
  | { kind: 'help' }
  | { kind: 'version' }
  | { kind: 'error'; message: string };

export const USAGE = `Eundem — agent enceinte : lecteur sans écran (mpv) qui devient une sortie du Salon.

Usage :
  eundem-speaker --server http://192.168.1.67:4747 --name "Raspberry du salon" [options]

Options :
  --server <url>         Adresse du serveur Eundem                      (EUNDEM_SERVER)
                         « 192.168.1.67 » seul équivaut à http://192.168.1.67:${DEFAULT_PORT}
  --name <nom>           Nom de la sortie affiché dans l'appli           (EUNDEM_SPEAKER_NAME)
                         Par défaut : « Enceinte <nom de la machine> ». 100 caractères au maximum.
  --mpv <chemin>         Exécutable mpv, par défaut « mpv » (PATH)       (EUNDEM_MPV)
  --audio-device <id>    Sortie audio de mpv                             (EUNDEM_AUDIO_DEVICE)
                         ex. pipewire/bluez_output.XX_XX_XX_XX_XX_XX.1 ou alsa/plughw:CARD=Headphones,DEV=0
                         Liste des sorties : mpv --audio-device=help
  --device-id <id>       Identifiant stable de l'appareil                (EUNDEM_DEVICE_ID)
                         Par défaut : généré une fois et conservé dans ~/.config/eundem-speaker/device-id
                         (%APPDATA%\\eundem-speaker\\device-id sous Windows).
  -v, --verbose          Journal détaillé                                (EUNDEM_VERBOSE=1)
  -h, --help             Affiche cette aide
  -V, --version          Affiche la version
`;

const OPTIONS = {
  server: { type: 'string' },
  name: { type: 'string' },
  mpv: { type: 'string' },
  'device-id': { type: 'string' },
  'audio-device': { type: 'string' },
  verbose: { type: 'boolean', short: 'v' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean', short: 'V' },
} as const;

const TRUTHY = new Set(['1', 'true', 'yes', 'oui', 'on']);

/** Longueur maximale (unités UTF-16, comme le serveur) du nom d'appareil et du nom de sortie. */
export const MAX_NAME_LENGTH = 100;

function nonEmpty(v: string | undefined): string | null {
  const t = v?.trim();
  return t ? t : null;
}

/** Espaces réduits comme le fait le serveur (suites d'espaces → une seule, bords retirés). */
function normalizeName(v: string | undefined): string | null {
  const t = v?.replace(/\s+/g, ' ').trim();
  return t ? t : null;
}

/**
 * Normalise l'adresse du serveur. Sans schéma, http:// est ajouté (et le port ${DEFAULT_PORT} s'il manque).
 * Retourne l'origine (schéma + hôte + port) ou null si l'adresse est invalide.
 */
export function normalizeServerUrl(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  let url: URL;
  try {
    url = new URL(hasScheme ? s : `http://${s}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  if (!hasScheme && !url.port) url.port = String(DEFAULT_PORT);
  return url.origin;
}

function cliErrorMessage(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  const raw = errorMessage(err);
  const quoted = /'([^']+)'/.exec(raw)?.[1];
  switch (code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return `Option inconnue : ${quoted ?? raw}`;
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return `Valeur manquante ou invalide pour l'option ${quoted ?? ''}`.trim();
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return `Argument inattendu : « ${quoted ?? raw} ». Mettez entre guillemets les valeurs qui contiennent des espaces (ex. --name "Raspberry du salon").`;
    default:
      return `Arguments invalides : ${raw}`;
  }
}

export function parseCli(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
  hostname: string = osHostname(),
): CliResult {
  let values;
  try {
    values = parseArgs({ args: [...argv], options: OPTIONS, strict: true, allowPositionals: false }).values;
  } catch (err) {
    return { kind: 'error', message: cliErrorMessage(err) };
  }
  if (values.help) return { kind: 'help' };
  if (values.version) return { kind: 'version' };

  const rawServer = nonEmpty(values.server) ?? nonEmpty(env.EUNDEM_SERVER);
  if (!rawServer) {
    return { kind: 'error', message: 'Adresse du serveur manquante : --server http://192.168.1.67:4747 (ou variable EUNDEM_SERVER).' };
  }
  const serverUrl = normalizeServerUrl(rawServer);
  if (!serverUrl) {
    return { kind: 'error', message: `Adresse de serveur invalide : « ${rawServer} » (attendu : http://hôte:port).` };
  }

  const deviceId = nonEmpty(values['device-id']) ?? nonEmpty(env.EUNDEM_DEVICE_ID);
  if (deviceId !== null && !DEVICE_ID_PATTERN.test(deviceId)) {
    return {
      kind: 'error',
      message: `Identifiant d'appareil invalide : « ${deviceId} » (3 à 64 caractères parmi lettres, chiffres, « . », « _ », « - »).`,
    };
  }

  const host = normalizeName(hostname);
  const chosenName = normalizeName(values.name) ?? normalizeName(env.EUNDEM_SPEAKER_NAME);
  // Le serveur refuse un nom plus long (hello puis output.register rejetés) : l'agent ne serait jamais accepté.
  if (chosenName !== null && chosenName.length > MAX_NAME_LENGTH) {
    return {
      kind: 'error',
      message: `Nom de sortie trop long : ${chosenName.length} caractères (${MAX_NAME_LENGTH} au maximum) — option --name ou variable EUNDEM_SPEAKER_NAME.`,
    };
  }
  return {
    kind: 'run',
    config: {
      serverUrl,
      name: chosenName ?? (host ? `Enceinte ${host}` : 'Enceinte Eundem').slice(0, MAX_NAME_LENGTH),
      mpvPath: nonEmpty(values.mpv) ?? nonEmpty(env.EUNDEM_MPV) ?? 'mpv',
      deviceId,
      audioDevice: nonEmpty(values['audio-device']) ?? nonEmpty(env.EUNDEM_AUDIO_DEVICE),
      verbose: values.verbose === true || TRUTHY.has((env.EUNDEM_VERBOSE ?? '').trim().toLowerCase()),
    },
  };
}
