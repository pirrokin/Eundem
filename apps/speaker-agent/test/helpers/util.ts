import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Tube nommé Windows ou socket Unix unique. */
export function uniqueIpcPath(prefix = 'eundem-test'): string {
  const tag = `${process.pid}-${randomBytes(4).toString('hex')}`;
  return process.platform === 'win32' ? `\\\\.\\pipe\\${prefix}-${tag}` : path.join(tmpdir(), `${prefix}-${tag}.sock`);
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Attend qu'une condition renvoie une valeur « vraie » (horloge monotone : insensible aux faux sauts de Date.now). */
export async function waitUntil<T>(
  fn: () => T | null | undefined | false,
  opts: { timeoutMs?: number; intervalMs?: number; message?: string } = {},
): Promise<T> {
  const deadline = performance.now() + (opts.timeoutMs ?? 3000);
  for (;;) {
    const value = fn();
    if (value) return value;
    if (performance.now() > deadline) throw new Error(`Délai dépassé en attendant : ${opts.message ?? 'condition'}`);
    await sleep(opts.intervalMs ?? 5);
  }
}

/** Laisse s'exécuter les promesses et rappels en attente. */
export async function flush(rounds = 5): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}
