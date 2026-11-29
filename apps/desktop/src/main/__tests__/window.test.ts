import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC } from '../../shared/bridge';
import type { SettingsStore } from '../settings';
import { MainWindowController, type CloseBehavior, type MainWindowOptions } from '../window';
import { BrowserWindow, FakeEvent, resetFakes, shell } from './fake-electron';

vi.mock('electron', () => import('./fake-electron'));
vi.mock('../paths', () => {
  const dir = process.platform === 'win32' ? 'C:\\Eundem\\out\\renderer' : '/eundem/out/renderer';
  const file = process.platform === 'win32' ? `${dir}\\index.html` : `${dir}/index.html`;
  return {
    preloadPath: () => 'preload/index.js',
    rendererTarget: () => ({ kind: 'file', file }),
    rendererDir: () => dir,
    windowIconPath: () => undefined,
  };
});

const APP_PAGE = process.platform === 'win32' ? 'file:///C:/Eundem/out/renderer/index.html' : 'file:///eundem/out/renderer/index.html';

describe('fenêtre principale', () => {
  let resets: number;
  let asks: number;
  let hiddenToTray: number;
  let quitting: boolean;
  let behavior: CloseBehavior;
  let controller: MainWindowController;
  let win: BrowserWindow;

  beforeEach(() => {
    resetFakes();
    resets = 0;
    asks = 0;
    hiddenToTray = 0;
    quitting = false;
    behavior = 'hide';
    const options: MainWindowOptions = {
      settings: { get: () => undefined, set: async () => undefined } as unknown as SettingsStore,
      tour: false,
      startHidden: () => false,
      allowDevTools: false,
      bridgeArgument: '--eundem-bridge=%7B%7D',
      isQuitting: () => quitting,
      closeBehavior: () => behavior,
      onCloseAsk: () => asks++,
      onHiddenToTray: () => hiddenToTray++,
      onShow: () => undefined,
      onLoaded: () => undefined,
      onPageReset: () => resets++,
    };
    controller = new MainWindowController(options);
    controller.create();
    const created = BrowserWindow.instances[0];
    if (!created) throw new Error('fenêtre non créée');
    win = created;
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const lastState = (): unknown => win.webContents.sent.filter(([channel]) => channel === IPC.windowState).at(-1)?.[1];

  it('une navigation bloquée vers l’extérieur ne remet pas la page à zéro', () => {
    const external = 'https://example.com/aide';
    // Ordre d'Electron 45 : did-start-navigation part avant will-navigate, qui annule.
    win.webContents.emit('did-start-navigation', { url: external, isMainFrame: true, isSameDocument: false });
    const navigation = new FakeEvent(external);
    win.webContents.emit('will-navigate', navigation);
    expect(navigation.defaultPrevented).toBe(true);
    expect(shell.opened).toEqual([external]);
    expect(resets).toBe(0);

    win.webContents.emit('did-navigate', {}, APP_PAGE, 200, 'OK');
    expect(resets).toBe(1);
  });

  it('laisse naviguer dans l’appli', () => {
    const navigation = new FakeEvent(APP_PAGE);
    win.webContents.emit('will-navigate', navigation);
    expect(navigation.defaultPrevented).toBe(false);
    expect(controller.isAppUrl(APP_PAGE)).toBe(true);
    expect(controller.isAppUrl('file:///C:/Windows/System32/drivers/etc/hosts')).toBe(false);
  });

  it('un rendu planté remet l’état à zéro, même quand le rechargement est abandonné', async () => {
    vi.useFakeTimers();
    const crash = { reason: 'crashed', exitCode: 1 };
    win.webContents.emit('render-process-gone', {}, crash);
    expect(resets).toBe(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(win.loads).toBe(2);
    for (let i = 0; i < 3; i++) win.webContents.emit('render-process-gone', {}, crash);
    await vi.advanceTimersByTimeAsync(1000);
    // 4 arrêts en une minute : deux rechargements de plus, puis abandon ; l'anti-veille est relâché à chaque fois.
    expect(win.loads).toBe(4);
    expect(resets).toBe(4);
  });

  it('ignore un beforeunload de la page (sinon Quitter échouerait sans un mot)', () => {
    const unload = new FakeEvent();
    win.webContents.emit('will-prevent-unload', unload);
    expect(unload.defaultPrevented).toBe(true);
  });

  it('pousse la visibilité de la fenêtre au renderer', () => {
    expect(controller.state()).toEqual({ maximized: false, fullScreen: false, focused: false, visible: false });
    win.show();
    expect(lastState()).toMatchObject({ visible: true });
    win.hide();
    expect(lastState()).toMatchObject({ visible: false });
    win.show();
    win.minimize();
    expect(lastState()).toMatchObject({ visible: false });
    win.restore();
    expect(lastState()).toMatchObject({ visible: true });
  });

  it('la croix cache, demande ou ferme selon closeBehavior()', () => {
    win.show();
    win.close();
    expect({ hiddenToTray, asks, visible: win.visible, destroyed: win.destroyed }).toEqual({
      hiddenToTray: 1,
      asks: 0,
      visible: false,
      destroyed: false,
    });

    behavior = 'ask';
    win.show();
    win.close();
    expect({ asks, visible: win.visible, destroyed: win.destroyed }).toEqual({ asks: 1, visible: true, destroyed: false });

    behavior = 'close';
    win.close();
    expect(win.destroyed).toBe(true);
    expect(controller.window).toBeNull();
  });

  it('ne retient jamais la fenêtre pendant l’arrêt de l’appli', () => {
    quitting = true;
    behavior = 'hide';
    win.close();
    expect(win.destroyed).toBe(true);
    expect(hiddenToTray).toBe(0);
  });
});
