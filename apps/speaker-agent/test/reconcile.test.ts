import { describe, expect, it } from 'vitest';
import {
  EMPTY_MEMORY,
  desiredPositionMs,
  reconcile,
  resolveStreamUrl,
  toDesiredState,
  type DesiredState,
  type PlayerView,
  type ReconcileMemory,
} from '../src/reconcile.js';
import { makeSync, makeTrack } from './helpers/fake-eundem.js';

const T0 = 1_000_000;
const URL1 = 'http://srv:4747/api/tracks/t1/stream';
const URL2 = 'http://srv:4747/api/tracks/t2/stream';
const URL3 = 'http://srv:4747/api/tracks/t3/stream';

function desired(over: Partial<DesiredState> = {}): DesiredState {
  return {
    seq: 1,
    entryId: 'e1',
    url: URL1,
    durationMs: 180_000,
    playing: true,
    positionMs: 10_000,
    at: T0,
    seekSeq: 0,
    volume: 0.8,
    muted: false,
    next: null,
    ...over,
  };
}

function player(over: Partial<PlayerView> = {}): PlayerView {
  return {
    currentEntryId: 'e1',
    preloadedEntryId: null,
    phase: 'ready',
    paused: false,
    buffering: false,
    positionMs: 10_000,
    durationMs: 180_000,
    volume: 0.8,
    muted: false,
    msSinceDiscontinuity: 10_000,
    ...over,
  };
}

const BASELINE: ReconcileMemory = { seek: { entryId: 'e1', seekSeq: 0 }, ended: null, failure: null };

function run(d: DesiredState, p: PlayerView, memory: ReconcileMemory = BASELINE, serverNow = T0, now = 0) {
  return reconcile({ desired: d, player: p, memory, serverNow, now });
}

describe('desiredPositionMs', () => {
  it('extrapole la position pendant la lecture', () => {
    expect(desiredPositionMs(desired(), T0 + 2500)).toBe(12_500);
  });
  it("n'avance pas en pause", () => {
    expect(desiredPositionMs(desired({ playing: false }), T0 + 60_000)).toBe(10_000);
  });
  it('borne à [0, durée]', () => {
    expect(desiredPositionMs(desired(), T0 + 600_000)).toBe(180_000);
    expect(desiredPositionMs(desired({ positionMs: 0, at: T0 + 5000 }), T0)).toBe(0);
    expect(desiredPositionMs(desired({ durationMs: 0 }), T0 + 600_000)).toBe(610_000);
  });
});

describe('reconcile — idempotence et chargement', () => {
  it("ne fait rien quand l'état est déjà appliqué", () => {
    const r = run(desired(), player());
    expect(r.actions).toEqual([]);
    expect(r.memory).toEqual(BASELINE);
    // Et rien non plus au deuxième passage.
    expect(run(desired(), player(), r.memory).actions).toEqual([]);
  });

  it("charge l'entrée à la position extrapolée quand rien ne joue", () => {
    const r = run(desired(), player({ currentEntryId: null, phase: 'idle', positionMs: 0 }), EMPTY_MEMORY, T0 + 5000);
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 15_000, paused: false }]);
    expect(r.memory.seek).toEqual({ entryId: 'e1', seekSeq: 0 });
  });

  it('charge en pause si la lecture désirée est en pause', () => {
    const r = run(desired({ playing: false }), player({ currentEntryId: null, phase: 'idle' }), EMPTY_MEMORY, T0 + 5000);
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 10_000, paused: true }]);
  });

  it("remplace l'entrée quand l'entrée désirée change, volume d'abord, puis précharge la suivante", () => {
    const d = desired({ entryId: 'e2', url: URL2, volume: 0.5, positionMs: 0, next: { entryId: 'e3', url: URL3 } });
    const r = run(d, player({ preloadedEntryId: 'e2' }));
    expect(r.actions).toEqual([
      { type: 'setVolume', volume: 0.5 },
      { type: 'load', entryId: 'e2', url: URL2, positionMs: 0, paused: false },
      { type: 'preload', entryId: 'e3', url: URL3 },
    ]);
    expect(r.memory.seek).toEqual({ entryId: 'e2', seekSeq: 0 });
  });

  it('recharge à la bonne position après un redémarrage de mpv (lecteur vide, même entrée)', () => {
    const r = run(desired(), player({ currentEntryId: null, phase: 'idle', positionMs: 0 }), BASELINE, T0 + 30_000);
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 40_000, paused: false }]);
  });

  it('arrête quand il ne faut plus rien jouer', () => {
    const r = run(desired({ entryId: null, url: null }), player({ preloadedEntryId: 'e2' }));
    expect(r.actions).toEqual([{ type: 'stop' }]);
    expect(r.memory).toEqual(EMPTY_MEMORY);
  });

  it("ne fait rien quand rien n'est désiré ni chargé (sauf le volume)", () => {
    const idle = player({ currentEntryId: null, phase: 'idle' });
    expect(run(desired({ entryId: null, url: null }), idle).actions).toEqual([]);
    expect(run(desired({ entryId: null, url: null, volume: 0.3 }), idle).actions).toEqual([{ type: 'setVolume', volume: 0.3 }]);
  });
});

describe('reconcile — seek et dérive', () => {
  it('seek explicite quand seekSeq change sur la même entrée', () => {
    const r = run(desired({ seekSeq: 1, positionMs: 60_000 }), player());
    expect(r.actions).toEqual([{ type: 'seek', positionMs: 60_000 }]);
    expect(r.memory.seek).toEqual({ entryId: 'e1', seekSeq: 1 });
    // Appliqué : plus rien au passage suivant.
    expect(run(desired({ seekSeq: 1, positionMs: 60_000 }), player({ positionMs: 60_000, msSinceDiscontinuity: 0 }), r.memory).actions).toEqual([]);
  });

  it('recharge à la nouvelle position si le seek arrive pendant le chargement', () => {
    const r = run(desired({ seekSeq: 1, positionMs: 60_000, next: { entryId: 'e2', url: URL2 } }), player({ phase: 'loading' }));
    expect(r.actions).toEqual([
      { type: 'load', entryId: 'e1', url: URL1, positionMs: 60_000, paused: false },
      { type: 'preload', entryId: 'e2', url: URL2 },
    ]);
  });

  it("n'interprète pas un seekSeq différent comme un seek quand l'entrée vient d'être adoptée (enchaînement)", () => {
    const memory: ReconcileMemory = { seek: { entryId: 'e0', seekSeq: 4 }, ended: null, failure: null };
    const r = run(desired({ seekSeq: 7, positionMs: 0, at: T0 }), player({ positionMs: 300 }), memory, T0 + 400);
    expect(r.actions).toEqual([]);
    expect(r.memory.seek).toEqual({ entryId: 'e1', seekSeq: 7 });
  });

  it('corrige une dérive de plus de 1,5 s', () => {
    expect(run(desired(), player({ positionMs: 11_400 })).actions).toEqual([]);
    expect(run(desired(), player({ positionMs: 12_000 })).actions).toEqual([{ type: 'seek', positionMs: 10_000 }]);
    expect(run(desired(), player({ positionMs: 7_000 })).actions).toEqual([{ type: 'seek', positionMs: 10_000 }]);
  });

  it('corrige aussi la dérive en pause (position désirée figée)', () => {
    const r = run(desired({ playing: false }), player({ paused: true, positionMs: 20_000 }), BASELINE, T0 + 50_000);
    expect(r.actions).toEqual([{ type: 'seek', positionMs: 10_000 }]);
  });

  it('ne corrige pas la dérive juste après une discontinuité, en mise en mémoire tampon, pendant le chargement ou en fin de morceau', () => {
    expect(run(desired(), player({ positionMs: 15_000, msSinceDiscontinuity: 500 })).actions).toEqual([]);
    expect(run(desired(), player({ positionMs: 15_000, buffering: true })).actions).toEqual([]);
    expect(run(desired(), player({ positionMs: 15_000, phase: 'loading' })).actions).toEqual([]);
    expect(run(desired({ positionMs: 179_000 }), player({ positionMs: 170_000 })).actions).toEqual([]);
  });
});

describe('reconcile — lecture, pause, volume', () => {
  it('met en pause / relance selon playing', () => {
    expect(run(desired({ playing: false }), player()).actions).toEqual([{ type: 'setPaused', paused: true }]);
    expect(run(desired(), player({ paused: true })).actions).toEqual([{ type: 'setPaused', paused: false }]);
  });

  it('applique volume et muet (avec tolérance sur le volume)', () => {
    expect(run(desired(), player({ volume: 0.803 })).actions).toEqual([]);
    expect(run(desired(), player({ volume: 0.5 })).actions).toEqual([{ type: 'setVolume', volume: 0.8 }]);
    expect(run(desired({ muted: true }), player()).actions).toEqual([{ type: 'setMuted', muted: true }]);
    expect(run(desired({ volume: 3 }), player({ volume: 1 })).actions).toEqual([]);
  });
});

describe('reconcile — préchargement du suivant', () => {
  const next = { entryId: 'e2', url: URL2 };
  it('précharge le suivant', () => {
    expect(run(desired({ next }), player()).actions).toEqual([{ type: 'preload', entryId: 'e2', url: URL2 }]);
  });
  it('ne refait rien si le suivant est déjà préchargé', () => {
    expect(run(desired({ next }), player({ preloadedEntryId: 'e2' })).actions).toEqual([]);
  });
  it('remplace un préchargement obsolète', () => {
    expect(run(desired({ next }), player({ preloadedEntryId: 'e9' })).actions).toEqual([
      { type: 'clearPreload' },
      { type: 'preload', entryId: 'e2', url: URL2 },
    ]);
  });
  it('retire le préchargement quand il n’y a plus de suivant', () => {
    expect(run(desired(), player({ preloadedEntryId: 'e2' })).actions).toEqual([{ type: 'clearPreload' }]);
  });
  it("ne précharge pas l'entrée courante elle-même", () => {
    expect(run(desired({ next: { entryId: 'e1', url: URL1 } }), player()).actions).toEqual([]);
  });
  it('précharge aussi pendant le chargement de l’entrée courante', () => {
    expect(run(desired({ next }), player({ phase: 'loading' })).actions).toEqual([{ type: 'preload', entryId: 'e2', url: URL2 }]);
  });
});

describe('reconcile — entrée déjà terminée ici', () => {
  const ended: ReconcileMemory = {
    seek: { entryId: 'e1', seekSeq: 0 },
    ended: { entryId: 'e1', seekSeq: 0, positionMs: 10_000, at: T0 },
    failure: null,
  };

  it("ne recharge pas l'entrée terminée en attendant le serveur", () => {
    const r = run(desired(), player({ currentEntryId: null, phase: 'idle' }), ended, T0 + 200_000);
    expect(r.actions).toEqual([]);
    expect(r.memory.ended).toEqual(ended.ended);
  });

  it("laisse jouer l'entrée enchaînée (suivante préchargée) en attendant le serveur", () => {
    const d = desired({ next: { entryId: 'e2', url: URL2 } });
    expect(run(d, player({ currentEntryId: 'e2', positionMs: 500 }), ended, T0 + 200_000).actions).toEqual([]);
    // Mais une pause demandée entre-temps s'applique.
    expect(run({ ...d, playing: false }, player({ currentEntryId: 'e2' }), ended).actions).toEqual([{ type: 'setPaused', paused: true }]);
  });

  it('rejoue si le serveur demande un seek (seekSeq changé, ex. répétition)', () => {
    const r = run(desired({ seekSeq: 1, positionMs: 0, at: T0 + 200_000 }), player({ currentEntryId: null, phase: 'idle' }), ended, T0 + 200_000);
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 0, paused: false }]);
    expect(r.memory.ended).toBeNull();
  });

  it('rejoue si le serveur ré-ancre la position loin de la fin', () => {
    const r = run(desired({ positionMs: 0, at: T0 + 200_000 }), player({ currentEntryId: null, phase: 'idle' }), ended, T0 + 200_100);
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 100, paused: false }]);
  });

  it('ne rejoue pas pour un ré-ancrage proche de la fin', () => {
    const r = run(desired({ positionMs: 178_000, at: T0 + 200_000 }), player({ currentEntryId: null, phase: 'idle' }), ended, T0 + 200_000);
    expect(r.actions).toEqual([]);
  });

  it('oublie la fin dès que le serveur passe à une autre entrée (sans recharger l’entrée enchaînée)', () => {
    const r = run(desired({ entryId: 'e2', url: URL2, positionMs: 0 }), player({ currentEntryId: 'e2', positionMs: 400 }), ended, T0 + 300);
    expect(r.actions).toEqual([]);
    expect(r.memory.ended).toBeNull();
    expect(r.memory.seek).toEqual({ entryId: 'e2', seekSeq: 0 });
  });
});

describe('reconcile — échecs de chargement', () => {
  const failure = (attempts: number, retryAt: number): ReconcileMemory => ({
    seek: { entryId: 'e1', seekSeq: 0 },
    ended: null,
    failure: { entryId: 'e1', seekSeq: 0, attempts, retryAt, message: 'échec du chargement du flux' },
  });

  it("attend l'heure du nouvel essai, et arrête ce que mpv a enchaîné tout seul", () => {
    expect(run(desired(), player({ currentEntryId: null, phase: 'idle' }), failure(1, 500), T0, 100).actions).toEqual([]);
    expect(run(desired(), player({ currentEntryId: 'e2' }), failure(1, 500), T0, 100).actions).toEqual([{ type: 'stop' }]);
    expect(run(desired(), player({ currentEntryId: null, phase: 'idle', preloadedEntryId: 'e2' }), failure(1, 500), T0, 100).actions).toEqual([
      { type: 'stop' },
    ]);
  });

  it("réessaie quand l'heure est venue", () => {
    expect(run(desired(), player({ currentEntryId: null, phase: 'idle' }), failure(1, 500), T0, 600).actions).toEqual([
      { type: 'load', entryId: 'e1', url: URL1, positionMs: 10_000, paused: false },
    ]);
  });

  it('abandonne après le nombre maximal de tentatives', () => {
    expect(run(desired(), player({ currentEntryId: null, phase: 'idle' }), failure(2, 0), T0, 10_000).actions).toEqual([]);
  });

  it('repart de zéro si le serveur demande un seek ou change d’entrée', () => {
    const r = run(desired({ seekSeq: 1 }), player({ currentEntryId: null, phase: 'idle' }), failure(2, 0), T0, 0);
    expect(r.memory.failure).toBeNull();
    expect(r.actions).toEqual([{ type: 'load', entryId: 'e1', url: URL1, positionMs: 10_000, paused: false }]);
  });
});

describe('toDesiredState', () => {
  const server = 'http://192.168.1.67:4747';

  it('résout les URL relatives contre le serveur et garde les absolues', () => {
    const d = toDesiredState(
      makeSync({
        seq: 3,
        entryId: 'e1',
        track: makeTrack('t1', 'Un'),
        url: '/api/tracks/t1/stream',
        next: { entryId: 'e2', track: makeTrack('t2', 'Deux'), url: 'http://autre:4747/api/tracks/t2/stream' },
        volume: 0.4,
      }),
      server,
    );
    expect(d.url).toBe('http://192.168.1.67:4747/api/tracks/t1/stream');
    expect(d.next).toEqual({ entryId: 'e2', url: 'http://autre:4747/api/tracks/t2/stream' });
    expect(d.durationMs).toBe(180_000);
    expect(d.volume).toBe(0.4);
    expect(d.seq).toBe(3);
  });

  it("reconstruit l'URL de flux si elle manque, et borne le volume", () => {
    const d = toDesiredState(makeSync({ seq: 1, entryId: 'e1', track: makeTrack('t 1', 'Un'), url: null, volume: 7 }), server);
    expect(d.url).toBe('http://192.168.1.67:4747/api/tracks/t%201/stream');
    expect(d.volume).toBe(1);
  });

  it("rien à jouer sans entrée ; entrée sans adresse utilisable : gardée (pour signaler l'erreur), sans URL", () => {
    expect(toDesiredState(makeSync({ seq: 1, entryId: null }), server)).toMatchObject({ entryId: null, url: null });
    const d = toDesiredState(makeSync({ seq: 1, entryId: 'e1', track: null, url: null }), server);
    expect(d).toMatchObject({ entryId: 'e1', url: null });
    // Et la réconciliation n'y joue rien.
    expect(reconcile({ desired: d, player: player({ preloadedEntryId: 'e2' }), memory: BASELINE, serverNow: T0, now: 0 }).actions).toEqual([
      { type: 'setVolume', volume: 1 },
      { type: 'stop' },
    ]);
  });

  it("refuse les adresses qui ne sont pas http(s) (fichiers et périphériques locaux)", () => {
    for (const url of ['file:///etc/passwd', 'av://v4l2:/dev/video0', 'lavfi://sine', 'edl://%5%/etc/passwd', 'ftp://h/x.mp3']) {
      const d = toDesiredState(makeSync({ seq: 1, entryId: 'e1', track: makeTrack('t1', 'Un'), url, next: { entryId: 'e2', track: makeTrack('t2', 'Deux'), url } }), server);
      expect(d.url, url).toBeNull();
      expect(d.next, url).toBeNull();
    }
  });

  it('resolveStreamUrl', () => {
    expect(resolveStreamUrl('/api/x', 'http://h:1/')).toBe('http://h:1/api/x');
    expect(resolveStreamUrl('https://autre/api/x', 'http://h:1')).toBe('https://autre/api/x');
    expect(resolveStreamUrl(null, 'http://h:1')).toBeNull();
    expect(resolveStreamUrl('file:///etc/passwd', 'http://h:1')).toBeNull();
    expect(resolveStreamUrl('memory://abc', 'http://h:1')).toBeNull();
  });
});
