import type { BrowserWindow as ElectronWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuitGuard } from '../quit';
import { KeepAwake, getOpenAtLogin, setOpenAtLogin } from '../system';
import { app, BrowserWindow, dialog, powerSaveBlocker, resetFakes } from './fake-electron';

vi.mock('electron', () => import('./fake-electron'));

describe('« Quitter » sur le PC qui joue le Salon', () => {
  let speaker: boolean;
  let quits: number;
  let putAways: number;
  let win: BrowserWindow;
  let guard: QuitGuard;

  beforeEach(() => {
    resetFakes();
    speaker = false;
    quits = 0;
    putAways = 0;
    win = new BrowserWindow();
    guard = new QuitGuard({
      isSpeakerActive: () => speaker,
      getWindow: () => win as unknown as ElectronWindow,
      quit: () => quits++,
      putAway: () => putAways++,
    });
  });

  it('quitte directement hors Mode Enceinte', async () => {
    await guard.request();
    expect(quits).toBe(1);
    expect(dialog.calls).toEqual([]);
  });

  it('demande confirmation en Mode Enceinte, « Réduire plutôt » par défaut', async () => {
    speaker = true;
    dialog.queue.push(0);
    await guard.request();
    expect(dialog.calls[0]?.options).toMatchObject({
      message: 'Quitter Eundem ?',
      detail: 'Quitter coupera la musique du Salon pour tout le monde.',
      buttons: ['Réduire plutôt', 'Quitter quand même'],
      defaultId: 0,
      cancelId: 0,
    });
    // Fenêtre cachée dans la zone de notification : dialogue indépendant (sinon il resterait invisible).
    expect(dialog.calls[0]?.parent).toBeNull();
    expect({ quits, putAways }).toEqual({ quits: 0, putAways: 1 });

    dialog.queue.push(1);
    await guard.request();
    expect({ quits, putAways }).toEqual({ quits: 1, putAways: 1 });
  });

  it('n’ouvre qu’un dialogue si l’on clique deux fois sur Quitter', async () => {
    speaker = true;
    win.show();
    let answer!: (choice: number) => void;
    dialog.queue.push(new Promise<number>((resolve) => (answer = resolve)));
    const first = guard.request();
    const second = guard.request();
    answer(1);
    await Promise.all([first, second]);
    expect(dialog.calls).toHaveLength(1);
    expect(dialog.calls[0]?.parent).toBe(win);
    expect(quits).toBe(1);
  });
});

describe('anti-veille et lancement au démarrage', () => {
  beforeEach(() => resetFakes());

  it('signale seulement les vrais changements d’anti-veille', () => {
    const changes: boolean[] = [];
    const keepAwake = new KeepAwake((active) => changes.push(active));
    keepAwake.set(true);
    keepAwake.set(true);
    expect(keepAwake.active).toBe(true);
    keepAwake.set(false);
    keepAwake.set(false);
    expect(changes).toEqual([true, false]);
    expect(powerSaveBlocker.started.size).toBe(0);
  });

  it('profil par défaut : entrée habituelle, sans nom ni profil', () => {
    setOpenAtLogin(true);
    expect(app.loginItemCalls.at(-1)).toEqual({ set: true, openAtLogin: true, args: ['--hidden'] });
    app.loginItemSettings.openAtLogin = true;
    expect(getOpenAtLogin()).toBe(true);
  });

  it('profil séparé : sa propre entrée, qui relance ce profil', () => {
    setOpenAtLogin(true, 'enceinte');
    expect(app.loginItemCalls.at(-1)).toEqual({
      set: true,
      openAtLogin: true,
      args: ['--hidden', '--profile=enceinte'],
      name: 'Eundem-enceinte',
    });
    // L'entrée du profil par défaut ne compte pas pour « enceinte »…
    app.loginItemSettings = {
      openAtLogin: true,
      launchItems: [{ name: 'app.eundem.desktop', path: 'C:\\Eundem\\Eundem.exe', args: ['--hidden'], scope: 'user', enabled: true }],
    };
    expect(getOpenAtLogin('enceinte')).toBe(false);
    // … la sienne, si (et seulement si) Windows la laisse active.
    const own = { name: 'Eundem-enceinte', path: 'C:\\Eundem\\Eundem.exe', args: ['--hidden', '--profile=enceinte'], scope: 'user' as const, enabled: true };
    app.loginItemSettings.launchItems.push(own);
    expect(getOpenAtLogin('enceinte')).toBe(true);
    own.enabled = false;
    expect(getOpenAtLogin('enceinte')).toBe(false);
  });
});
