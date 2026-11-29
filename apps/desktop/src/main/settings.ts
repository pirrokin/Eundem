/**
 * Réglages persistants : userData/settings.json, un objet JSON plat « clé → valeur ».
 * Partagé avec le renderer (bridge.settings) ; le processus principal y range aussi ses propres clés (voir MAIN_KEYS).
 * Écritures regroupées (~120 ms) puis atomiques et synchrones : pas de course possible entre deux écritures,
 * et `flushSync()` à la fermeture garantit qu'aucune modification n'est perdue.
 */
import { readFileSync, renameSync } from 'node:fs';
import { writeFileAtomicSync } from './fsutil';
import { createLogger, errorMessage } from './log';

const log = createLogger('réglages');
const SAVE_DELAY_MS = 120;
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

/** Clés tenues par le processus principal (le renderer peut les lire via settings.getAll()). */
export const MAIN_KEYS = {
  /** boolean, défaut true : la croix cache la fenêtre dans la zone de notification. */
  closeToTray: 'app.closeToTray',
  /** { x, y, width, height, maximized } : dernières bornes de la fenêtre. */
  windowBounds: 'app.windowBounds',
  /** boolean : la bulle « Eundem continue en arrière-plan » a déjà été montrée. */
  trayHintShown: 'app.trayHintShown',
  /** string[] : identifiants des mods activés. */
  modsEnabled: 'mods.enabled',
  /** string[] : exemples de mods déjà copiés une fois (ils ne reviennent pas si on les supprime). */
  modsExamplesSeeded: 'mods.examplesSeeded',
} as const;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class SettingsStore {
  private data: Record<string, unknown>;
  private timer: NodeJS.Timeout | null = null;
  private waiters: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];

  constructor(readonly file: string) {
    this.data = this.load();
  }

  private load(): Record<string, unknown> {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') log.warn('lecture impossible, réglages par défaut', err);
      return {};
    }
    try {
      const parsed: unknown = JSON.parse(raw.replace(/^﻿/, ''));
      if (!isRecord(parsed)) throw new Error('le contenu n’est pas un objet');
      for (const key of FORBIDDEN_KEYS) delete parsed[key];
      return parsed;
    } catch (err) {
      const backup = `${this.file}.corrompu-${Date.now()}`;
      log.error(`settings.json illisible, mis de côté dans ${backup}`, err);
      try {
        renameSync(this.file, backup);
      } catch {
        /* tant pis : il sera écrasé à la prochaine écriture */
      }
      return {};
    }
  }

  get<T = unknown>(key: string): T | undefined {
    return this.data[key] as T | undefined;
  }

  /** Copie profonde (le renderer reçoit de toute façon une copie via l'IPC). */
  getAll(): Record<string, unknown> {
    return JSON.parse(JSON.stringify(this.data)) as Record<string, unknown>;
  }

  /** `undefined` (ou une valeur non sérialisable) supprime la clé. Résolu une fois écrit sur le disque. */
  set(key: string, value: unknown): Promise<void> {
    if (typeof key !== 'string' || key.length === 0 || key.length > 200 || FORBIDDEN_KEYS.has(key)) {
      return Promise.reject(new Error('Clé de réglage invalide.'));
    }
    const json = value === undefined ? undefined : JSON.stringify(value);
    if (json === undefined) delete this.data[key];
    else this.data[key] = JSON.parse(json) as unknown;
    return new Promise<void>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
      this.timer ??= setTimeout(() => this.flushSync(), SAVE_DELAY_MS);
    });
  }

  /** Écrit immédiatement les modifications en attente (appelé aussi à la fermeture de l'appli). */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const waiters = this.waiters.splice(0);
    if (waiters.length === 0) return;
    try {
      writeFileAtomicSync(this.file, `${JSON.stringify(this.data, null, 2)}\n`);
      for (const waiter of waiters) waiter.resolve();
    } catch (err) {
      log.error('écriture impossible', err);
      const error = new Error(`Impossible d’enregistrer les réglages : ${errorMessage(err)}`);
      for (const waiter of waiters) waiter.reject(error);
    }
  }
}
