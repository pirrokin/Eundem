/**
 * Journal du processus principal : console + fichier userData/logs/main.log (rotation simple à 1 Mo),
 * utile pour diagnostiquer l'appli installée (Mode Enceinte du PC du salon) où la console n'est pas visible.
 */
import { appendFile, mkdir, rename, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';

type Level = 'info' | 'warn' | 'error';

export interface Logger {
  info(message: string, detail?: unknown): void;
  warn(message: string, detail?: unknown): void;
  error(message: string, detail?: unknown): void;
}

const MAX_LOG_BYTES = 1024 * 1024;

let logFile: string | null = null;
let fileQueue: Promise<void> = Promise.resolve();

export function enableFileLog(dir: string): void {
  logFile = join(dir, 'main.log');
  fileQueue = fileQueue.then(() => mkdir(dir, { recursive: true }).then(() => undefined)).catch(() => undefined);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function describe(detail: unknown): string {
  if (detail instanceof Error) return detail.stack ?? detail.message;
  return errorMessage(detail);
}

function write(level: Level, scope: string, message: string, detail?: unknown): void {
  const line =
    `[${new Date().toISOString()}] ${level.toUpperCase()} ${scope} : ${message}` +
    (detail === undefined ? '' : ` — ${describe(detail)}`);
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);

  const file = logFile;
  if (!file) return;
  fileQueue = fileQueue
    .then(async () => {
      const size = await stat(file).then((s) => s.size, () => 0);
      if (size > MAX_LOG_BYTES) {
        await rm(`${file}.1`, { force: true });
        await rename(file, `${file}.1`);
      }
      await appendFile(file, `${line}\n`, 'utf8');
    })
    .catch(() => undefined);
}

export function createLogger(scope: string): Logger {
  return {
    info: (message, detail) => write('info', scope, message, detail),
    warn: (message, detail) => write('warn', scope, message, detail),
    error: (message, detail) => write('error', scope, message, detail),
  };
}
