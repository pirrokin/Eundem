/**
 * Journal sobre : une ligne par événement, en français.
 *  - terminal : « 2026-11-29 14:03:12 info  Connecté au serveur … » ;
 *  - journald (variable JOURNAL_STREAM posée par systemd) : préfixe de niveau syslog « <6> », sans horodatage
 *    (journald horodate déjà).
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export interface LoggerOptions {
  /** Affiche les messages de niveau debug. */
  verbose?: boolean;
  /** Format journald ; détecté par défaut via JOURNAL_STREAM. */
  journald?: boolean;
  /** Sortie (par défaut : stdout pour debug/info, stderr pour warn/error). */
  write?: (level: LogLevel, line: string) => void;
}

const SYSLOG_LEVEL: Record<LogLevel, number> = { debug: 7, info: 6, warn: 4, error: 3 };
const LABEL: Record<LogLevel, string> = { debug: 'debug ', info: 'info  ', warn: 'alerte', error: 'erreur' };

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

function timestamp(d = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function defaultWrite(level: LogLevel, line: string): void {
  (level === 'warn' || level === 'error' ? process.stderr : process.stdout).write(`${line}\n`);
}

export function createLogger(opts: LoggerOptions = {}): Logger {
  const verbose = opts.verbose ?? false;
  const journald = opts.journald ?? Boolean(process.env.JOURNAL_STREAM);
  const write = opts.write ?? defaultWrite;
  const emit = (level: LogLevel, message: string): void => {
    if (level === 'debug' && !verbose) return;
    write(level, journald ? `<${SYSLOG_LEVEL[level]}>${message}` : `${timestamp()} ${LABEL[level]} ${message}`);
  };
  return {
    debug: (m) => emit('debug', m),
    info: (m) => emit('info', m),
    warn: (m) => emit('warn', m),
    error: (m) => emit('error', m),
  };
}

export const silentLogger: Logger = {
  debug() {},
  info() {},
  warn() {},
  error() {},
};
