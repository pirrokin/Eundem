import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { supportsTranslucency } from '../../shared/bridge';
import type { SettingsStore } from '../settings';
import { BACKGROUND_COLOR, MainWindowController, type MainWindowOptions } from '../window';
import { BrowserWindow, resetFakes } from './fake-electron';

vi.mock('electron', () => import('./fake-electron'));

type ProcessWithVersion = NodeJS.Process & { getSystemVersion?: () => string };

describe('fenêtre translucide', () => {
  const realPlatform = process.platform;
  let controller: MainWindowController;
  let quitting = false;

  const setSystem = (platform: string, version: string) => {
    Object.defineProperty(process, 'platform', { value: platform, configurable: true });
    (process as ProcessWithVersion).getSystemVersion = () => version;
  };

  beforeEach(() => {
    resetFakes();
    quitting = false;
    const options: MainWindowOptions = {
      settings: { get: () => undefined, set: async () => undefined } as unknown as SettingsStore,
      tour: false,
      startHidden: () => false,
      allowDevTools: false,
      bridgeArgument: '--eundem-bridge=%7B%7D',
      isQuitting: () => quitting,
      closeBehavior: () => 'hide',
      onCloseAsk: () => undefined,
      onHiddenToTray: () => undefined,
      onShow: () => undefined,
      onLoaded: () => undefined,
      onPageReset: () => undefined,
    };
    controller = new MainWindowController(options);
  });
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    Reflect.deleteProperty(process, 'getSystemVersion');
  });

  it('reconnaît les systèmes qui proposent le matériau acrylique', () => {
    expect(supportsTranslucency('win32', '10.0.26200')).toBe(true);
    expect(supportsTranslucency('win32', '10.0.22621')).toBe(true);
    expect(supportsTranslucency('win32', '10.0.19045')).toBe(false);
    expect(supportsTranslucency('win32', '')).toBe(false);
    expect(supportsTranslucency('darwin', '15.1.0')).toBe(false);
    expect(supportsTranslucency('linux', '6.8.0')).toBe(false);
  });

  it('Windows 11 : active puis retire le matériau, et le réapplique à une fenêtre recréée', () => {
    setSystem('win32', '10.0.26200');
    controller.create();
    const win = BrowserWindow.instances[0]!;
    expect(win.backgroundMaterial).toBeNull();

    controller.setTranslucent(true);
    expect(win.backgroundColor).toBe('#00000000');
    expect(win.backgroundMaterial).toBe('acrylic');

    controller.setTranslucent(false);
    expect(win.backgroundColor).toBe(BACKGROUND_COLOR);
    expect(win.backgroundMaterial).toBe('none');

    controller.setTranslucent(true);
    // Fermeture réelle (arrêt de l'appli), puis nouvelle fenêtre.
    quitting = true;
    win.close();
    quitting = false;
    controller.create();
    const again = BrowserWindow.instances.at(-1)!;
    expect(again).not.toBe(win);
    expect(again.backgroundMaterial).toBe('acrylic');
  });

  it('Windows 10 et autres systèmes : la fenêtre reste opaque', () => {
    for (const [platform, version] of [
      ['win32', '10.0.19045'],
      ['darwin', '15.1.0'],
      ['linux', '6.8.0'],
    ] as const) {
      resetFakes();
      setSystem(platform, version);
      controller.create();
      controller.setTranslucent(true);
      const win = BrowserWindow.instances.at(-1)!;
      expect(win.backgroundColor).toBeNull();
      expect(win.backgroundMaterial).toBeNull();
    }
  });
});
