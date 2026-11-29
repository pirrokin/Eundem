import type { BrowserWindow as ElectronWindow } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpdateStatus } from '../../shared/bridge';
import { UpdaterController, checkFeedUrl, describeUpdateError, isPrivateUpdateHost, normalizeFeedUrl } from '../updater';
import { app, autoUpdater, BrowserWindow, dialog, resetFakes } from './fake-electron';

vi.mock('electron', () => import('./fake-electron'));
vi.mock('electron-updater', async () => ({ autoUpdater: (await import('./fake-electron')).autoUpdater }));

const FEED = 'http://192.168.1.67:4747/updates/';

describe('adresse du flux de mises à jour', () => {
  it.each([
    '192.168.1.67',
    '10.10.10.50',
    '172.16.0.1',
    '172.31.255.254',
    '100.64.0.1',
    '100.127.255.254',
    '127.0.0.1',
    'localhost',
    'fable',
    'eundem.lab',
    'nas.local',
    'box.home.arpa',
    '[::1]',
    '[fd7a:115c:a1e0::1]',
  ])('accepte %s (réseau local, Tailscale, cette machine)', (host) => {
    expect(isPrivateUpdateHost(host)).toBe(true);
  });

  it.each(['8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.1.1', 'eundem.example.com', 'attaquant.fr', 'x.ts.net', '[2001:db8::1]', '[fd::1]', ''])(
    'refuse %s',
    (host) => {
      expect(isPrivateUpdateHost(host)).toBe(false);
    },
  );

  it('normalise l’adresse et exige le chemin /updates/', () => {
    expect(normalizeFeedUrl('http://192.168.1.67:4747/updates')).toBe(FEED);
    expect(normalizeFeedUrl(' http://eundem.lab/updates/?x=1#y ')).toBe('http://eundem.lab/updates/');
    expect(normalizeFeedUrl('http://192.168.1.67:4747/')).toBeNull();
    expect(normalizeFeedUrl('http://192.168.1.67:4747/autre/')).toBeNull();
    expect(normalizeFeedUrl('ftp://192.168.1.67/updates/')).toBeNull();
    expect(normalizeFeedUrl('http://moi:secret@192.168.1.67/updates/')).toBeNull();
    expect(normalizeFeedUrl(42)).toBeNull();
  });

  it('explique en français pourquoi un flux est refusé', () => {
    expect(checkFeedUrl('http://attaquant.fr/updates/')).toEqual({
      ok: false,
      error: 'Mises à jour refusées depuis « attaquant.fr » : seul un serveur du réseau local ou de Tailscale est accepté.',
    });
    expect(checkFeedUrl('http://192.168.1.67:4747/')).toMatchObject({ ok: false, error: expect.stringContaining('/updates/') });
  });

  it('résume les erreurs d’electron-updater', () => {
    expect(describeUpdateError(new Error('HttpError: 404 \n"method: GET url: http://x/updates/latest.yml"'))).toBe(
      'aucune version publiée sur ce serveur (latest.yml introuvable)',
    );
    expect(describeUpdateError(new Error('net::ERR_CONNECTION_REFUSED'))).toBe('serveur de mises à jour injoignable');
  });
});

describe('UpdaterController', () => {
  let statuses: UpdateStatus[];
  let quit: { prepared: number; cancelled: number };
  let speaker: boolean;

  const controller = () =>
    new UpdaterController({
      onStatus: (status) => statuses.push(status),
      getWindow: () => null,
      isSpeakerActive: () => speaker,
      prepareQuit: () => quit.prepared++,
      cancelQuit: () => quit.cancelled++,
    });

  /** Laisse s'exécuter les promesses en attente (dialogue natif simulé, téléchargement…). */
  const settle = () => new Promise((done) => setTimeout(done, 0));

  const offer = async (updater: InstanceType<typeof UpdaterController>, version = '0.2.0') => {
    autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version } };
    expect(await updater.check(FEED)).toEqual({ state: 'available', version });
  };

  beforeEach(() => {
    resetFakes();
    statuses = [];
    quit = { prepared: 0, cancelled: 0 };
    speaker = false;
  });

  it('ne fait rien hors de l’appli installée', async () => {
    app.isPackaged = false;
    expect(await controller().check(FEED)).toEqual({ state: 'not-available' });
    expect(autoUpdater.feeds).toEqual([]);
  });

  it('n’installe jamais implicitement à la fermeture', async () => {
    await offer(controller());
    expect(autoUpdater.autoInstallOnAppQuit).toBe(false);
    expect(autoUpdater.autoDownload).toBe(false);
    expect(autoUpdater.feeds).toEqual([{ provider: 'generic', url: FEED }]);
  });

  it('refuse un flux hors du réseau local sans rien contacter', async () => {
    const status = await controller().check('http://attaquant.fr/updates/');
    expect(status.state).toBe('error');
    expect(status.error).toContain('attaquant.fr');
    expect(autoUpdater.feeds).toEqual([]);
  });

  it('demande confirmation avant de télécharger, en montrant la version et le serveur', async () => {
    const updater = controller();
    await offer(updater);
    dialog.queue.push(1); // Annuler
    await updater.download();
    expect(dialog.calls).toHaveLength(1);
    expect(dialog.calls[0]?.options.message).toBe('Télécharger Eundem 0.2.0 ?');
    expect(dialog.calls[0]?.options.detail).toContain('192.168.1.67:4747');
    expect(dialog.calls[0]?.options.cancelId).toBe(1);
    expect(autoUpdater.downloads).toBe(0);
    expect(updater.current).toEqual({ state: 'available', version: '0.2.0' });

    dialog.queue.push(0); // Télécharger
    await updater.download();
    expect(autoUpdater.downloads).toBe(1);
  });

  it('refuse de télécharger sans vérification préalable', async () => {
    await expect(controller().download()).rejects.toThrow('vérifie d’abord');
    expect(dialog.calls).toEqual([]);
  });

  it('ne laisse pas changer de flux pendant la confirmation (la version montrée est celle téléchargée)', async () => {
    const updater = controller();
    await offer(updater);
    let answer!: (choice: number) => void;
    dialog.queue.push(new Promise<number>((resolve) => (answer = resolve)));
    const downloading = updater.download();
    await settle();
    // Un script du renderer tente de pointer ailleurs pendant que le dialogue est ouvert.
    autoUpdater.checkResult = { isUpdateAvailable: true, updateInfo: { version: '9.9.9' } };
    await updater.check('http://192.168.1.50/updates/');
    expect(autoUpdater.feeds).toEqual([{ provider: 'generic', url: FEED }]);
    answer(0);
    await downloading;
    expect(autoUpdater.downloads).toBe(1);
    expect(statuses).toContainEqual({ state: 'downloading', percent: 0, version: '0.2.0' });
  });

  it('demande confirmation avant d’installer, et prévient si ce PC joue le Salon', async () => {
    const updater = controller();
    await offer(updater);
    dialog.queue.push(0);
    await updater.download();
    autoUpdater.emit('update-downloaded', { version: '0.2.0' });
    expect(updater.current.state).toBe('downloaded');

    speaker = true;
    dialog.queue.push(1); // Plus tard
    updater.quitAndInstall();
    await settle();
    const ask = dialog.calls[1]?.options;
    expect(ask?.message).toBe('Installer Eundem 0.2.0 et redémarrer ?');
    expect(ask?.detail).toContain('192.168.1.67:4747');
    expect(ask?.detail).toContain('Salon');
    expect(ask?.defaultId).toBe(1);
    expect(autoUpdater.installs).toEqual([]);
    expect(quit.prepared).toBe(0);

    dialog.queue.push(0); // Installer et redémarrer
    updater.quitAndInstall();
    await settle();
    expect(autoUpdater.installs).toEqual([[true, true]]);
    expect(quit).toEqual({ prepared: 1, cancelled: 0 });
  });

  it('reste ouvert si l’installation échoue tout de suite', async () => {
    const updater = controller();
    await offer(updater);
    dialog.queue.push(0);
    await updater.download();
    autoUpdater.emit('update-downloaded', { version: '0.2.0' });
    autoUpdater.installError = new Error('No update filepath provided, can’t quit and install');
    dialog.queue.push(0);
    updater.quitAndInstall();
    await settle();
    expect(quit).toEqual({ prepared: 1, cancelled: 1 });
    expect(updater.current.state).toBe('error');
    expect(updater.current.error).toMatch(/^Installation de la mise à jour impossible : /);
  });

  it('n’installe rien qui n’a pas été téléchargé par download()', async () => {
    const updater = controller();
    await offer(updater);
    autoUpdater.emit('update-downloaded', { version: '0.2.0' });
    updater.quitAndInstall();
    await settle();
    expect(dialog.calls).toEqual([]);
    expect(autoUpdater.installs).toEqual([]);
  });

  it('rattache la confirmation à la fenêtre seulement si elle est affichée', async () => {
    const win = new BrowserWindow();
    const updater = new UpdaterController({
      onStatus: () => undefined,
      getWindow: () => win as unknown as ElectronWindow,
      isSpeakerActive: () => false,
      prepareQuit: () => undefined,
      cancelQuit: () => undefined,
    });
    await offer(updater);
    dialog.queue.push(1);
    await updater.download();
    expect(dialog.calls[0]?.parent).toBeNull();
    win.show();
    dialog.queue.push(1);
    await updater.download();
    expect(dialog.calls[1]?.parent).toBe(win);
  });
});
