import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MediaCommand, NowPlayingInfo } from '../../shared/bridge';
import { MediaController, parseNowPlaying, wantsMediaKeys } from '../media';
import { globalShortcut, resetFakes } from './fake-electron';

vi.mock('electron', () => import('./fake-electron'));

const IDLE: NowPlayingInfo = { playing: false, title: null, artist: null, context: 'local', canPrevious: true, canNext: true };
const PLAYING: NowPlayingInfo = { ...IDLE, playing: true, title: 'Gestalt', artist: 'Léa', context: 'salon' };
const KEYS = ['MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop'];

describe('touches multimédia', () => {
  let speaker: boolean;
  let commands: MediaCommand[];
  let media: MediaController;

  beforeEach(() => {
    resetFakes();
    speaker = false;
    commands = [];
    media = new MediaController(() => null, (cmd) => commands.push(cmd), () => speaker);
  });

  it('ne veut les touches que s’il y a quelque chose à piloter', () => {
    expect(wantsMediaKeys(IDLE, false)).toBe(false);
    expect(wantsMediaKeys(IDLE, true)).toBe(true);
    expect(wantsMediaKeys({ ...IDLE, title: 'En pause' }, false)).toBe(true);
    expect(wantsMediaKeys({ ...IDLE, playing: true }, false)).toBe(true);
  });

  it('laisse les touches aux autres lecteurs tant qu’Eundem ne joue rien', () => {
    media.allowShortcuts(true);
    expect([...globalShortcut.registered.keys()]).toEqual([]);
    media.setNowPlaying(PLAYING);
    expect([...globalShortcut.registered.keys()]).toEqual(KEYS);
    globalShortcut.registered.get('MediaNextTrack')?.();
    expect(commands).toEqual(['next']);
    media.setNowPlaying(IDLE);
    expect([...globalShortcut.registered.keys()]).toEqual([]);
  });

  it('les garde pendant le Mode Enceinte, même sans morceau', () => {
    media.allowShortcuts(true);
    speaker = true;
    media.refreshShortcuts();
    expect(media.shortcuts).toEqual(KEYS);
    speaker = false;
    media.refreshShortcuts();
    expect(media.shortcuts).toEqual([]);
  });

  it('ne les prend jamais quand ce n’est pas permis (visite pour captures, arrêt)', () => {
    media.setNowPlaying(PLAYING);
    expect(media.shortcuts).toEqual([]);
    media.allowShortcuts(true);
    expect(media.shortcuts).toEqual(KEYS);
    media.allowShortcuts(false);
    expect(globalShortcut.registered.size).toBe(0);
  });

  it('signale une seule fois une touche déjà prise ailleurs', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    globalShortcut.takenElsewhere.add('MediaStop');
    media.allowShortcuts(true);
    for (let i = 0; i < 3; i++) {
      media.setNowPlaying(PLAYING);
      media.setNowPlaying(IDLE);
    }
    media.setNowPlaying(PLAYING);
    expect(media.shortcuts).toEqual(KEYS.slice(0, 3));
    expect(warn.mock.calls.filter(([line]) => String(line).includes('MediaStop'))).toHaveLength(1);
    warn.mockRestore();
  });

  it('valide ce qu’envoie le renderer', () => {
    expect(parseNowPlaying(null)).toBeNull();
    expect(parseNowPlaying({ playing: 'oui', title: '  ', context: 'ailleurs', canNext: 0 })).toEqual({
      playing: false,
      title: null,
      artist: null,
      context: 'local',
      canPrevious: true,
      canNext: true,
    });
  });
});
