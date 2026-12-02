import { describe, expect, it } from 'vitest';
import type { QueueEntry, SessionCommand } from '@eundem/shared';
import type { Actor } from '../../src/context.js';
import { EundemError } from '../../src/errors.js';
import {
  MAX_CONSECUTIVE_ERRORS,
  MAX_QUEUE_LENGTH,
  SessionEngine,
  VOTE_SKIP_MESSAGE,
  type EngineDeps,
  type PersistedSession,
} from '../../src/session/engine.js';
import { FakeLibrary, actor, makeTrack, profile } from './helpers.js';

const lea = profile('p-lea', 'Léa', true);
const max = profile('p-max', 'Max');
const zoe = profile('p-zoe', 'Zoé');
const LEA = actor(lea);
const LEA_ADMIN = actor(lea, { admin: true });
const MAX = actor(max);
const ZOE = actor(zoe);

function setup(opts: { persisted?: PersistedSession } = {}) {
  const lib = new FakeLibrary(Array.from({ length: 80 }, (_, i) => makeTrack(`t${i + 1}`)));
  lib.add(makeTrack('long', { durationMs: 600_000 }));
  let now = 1_000_000;
  let n = 0;
  const outputs = new Map([
    ['client:pc', 'Hisense (PC du salon)'],
    ['cast:jbl', 'JBL Link Music'],
  ]);
  const deps: EngineDeps = {
    now: () => now,
    newId: () => `e${++n}`,
    random: () => 0.5,
    getTracks: (ids) => lib.getTracks(ids),
    pickAutoplay: (o) => lib.pickAutoplay(o),
    outputName: (id) => outputs.get(id) ?? null,
  };
  const engine = new SessionEngine(deps, opts.persisted ?? null);
  const state = () => engine.snapshot([]);
  return {
    engine,
    lib,
    state,
    advance: (ms: number) => {
      now += ms;
    },
    cmd: (a: Actor, c: SessionCommand) => engine.command(a, c),
    enqueue: (a: Actor, trackIds: string[], position: 'next' | 'last' = 'last') =>
      engine.command(a, { type: 'enqueue', trackIds, position }),
    /** Fin naturelle du morceau en cours, rapportée par la sortie. */
    ended: (startedNext: string | null = null) =>
      engine.outputEnded({ seq: engine.currentSeq, entryId: state().current!.id, startedNext }),
  };
}

/** Sortie « client:pc » choisie et prête. */
function withOutput(t: ReturnType<typeof setup>) {
  t.cmd(LEA, { type: 'output', outputId: 'client:pc' });
  t.engine.setOutputState('ready', { silent: true });
  return t;
}

const ids = (entries: QueueEntry[]) => entries.map((e) => e.track.id);

function error(fn: () => unknown): EundemError {
  try {
    fn();
  } catch (e) {
    if (e instanceof EundemError) return e;
    throw e;
  }
  throw new Error('aucune erreur levée');
}

describe('moteur du Salon — file', () => {
  it('enqueue : le premier titre démarre ; « last » en fin, « next » en tête (lot dans l’ordre)', () => {
    const t = withOutput(setup());
    let r = t.enqueue(LEA, ['t1']);
    expect(t.state().current?.track.id).toBe('t1');
    expect(t.state().current?.addedBy?.id).toBe('p-lea');
    expect(t.state().current?.origin).toBe('user');
    expect(t.state().playback.status).toBe('playing');
    expect(r.events.map((e) => e.text)).toEqual(['Léa a ajouté « Titre t1 »']);
    expect(r.sync).toBe(true);

    r = t.enqueue(LEA, ['t2', 't3']);
    expect(r.events[0]!.text).toBe('Léa a ajouté 2 morceaux');
    r = t.enqueue(MAX, ['t4'], 'next');
    expect(r.events[0]!.text).toBe('Max a mis « Titre t4 » juste après');
    r = t.enqueue(MAX, ['t5', 't6'], 'next');
    expect(r.events[0]!.text).toBe('Max a mis 2 morceaux juste après');
    expect(ids(t.state().queue)).toEqual(['t5', 't6', 't4', 't2', 't3']);
    // Jamais d'interruption du morceau en cours.
    expect(t.state().current?.track.id).toBe('t1');
  });

  it('enqueue sans morceau connu → not_found, état inchangé', () => {
    const t = withOutput(setup());
    const v = t.state().version;
    expect(error(() => t.enqueue(LEA, ['inconnu']))).toMatchObject({ code: 'not_found' });
    expect(t.state().version).toBe(v);
  });

  it('acteur inconnu → « Quelqu’un »', () => {
    const t = withOutput(setup());
    const r = t.enqueue(actor(null), ['t1']);
    expect(r.events[0]!.text).toBe("Quelqu'un a ajouté « Titre t1 »");
    expect(t.state().current?.addedBy).toBeNull();
  });

  it('les entrées de lecture automatique restent en fin de file', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t10', 't11', 't12', 't13'];
    t.enqueue(LEA, ['t1']);
    t.cmd(LEA, { type: 'next' });
    const s = t.state();
    expect(s.current?.track.id).toBe('t10');
    expect(s.current?.origin).toBe('autoplay');
    expect(s.current?.addedBy).toBeNull();
    expect(ids(s.queue)).toEqual(['t11', 't12']);
    expect(t.lib.autoplayCalls[0]).toEqual({ seedTrackIds: ['t1'], excludeIds: ['t1'], count: 3 });
    t.enqueue(MAX, ['t2']);
    t.enqueue(MAX, ['t3']);
    expect(ids(t.state().queue)).toEqual(['t2', 't3', 't11', 't12']);
  });

  it('file équitable : insertion tour par tour (le morceau en cours compte comme 1er tour)', () => {
    const t = withOutput(setup());
    const r = t.cmd(LEA, { type: 'settings', patch: { fairQueue: true } });
    expect(r.events[0]!.text).toBe('Léa a activé la file équitable');
    t.enqueue(LEA, ['t1']); // en cours : tour 1 de Léa
    t.enqueue(LEA, ['t2', 't3']);
    expect(ids(t.state().queue)).toEqual(['t2', 't3']);
    t.enqueue(MAX, ['t4']);
    expect(ids(t.state().queue)).toEqual(['t4', 't2', 't3']);
    t.enqueue(MAX, ['t5']);
    expect(ids(t.state().queue)).toEqual(['t4', 't2', 't5', 't3']);
    t.enqueue(ZOE, ['t6']);
    expect(ids(t.state().queue)).toEqual(['t4', 't6', 't2', 't5', 't3']);
    t.enqueue(LEA, ['t7']);
    expect(ids(t.state().queue)).toEqual(['t4', 't6', 't2', 't5', 't3', 't7']);
    t.enqueue(MAX, ['t8']);
    expect(ids(t.state().queue)).toEqual(['t4', 't6', 't2', 't5', 't3', 't8', 't7']);
    // Un lot de Zoé : tours 2 puis 3.
    t.enqueue(ZOE, ['t9', 't10']);
    expect(ids(t.state().queue)).toEqual(['t4', 't6', 't2', 't5', 't9', 't3', 't8', 't10', 't7']);
  });

  it('file équitable : toujours avant la lecture automatique', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t10', 't11', 't12'];
    t.cmd(LEA, { type: 'settings', patch: { fairQueue: true } });
    t.enqueue(LEA, ['t1']);
    t.cmd(LEA, { type: 'next' }); // autoplay : t10 en cours, [t11, t12]
    t.enqueue(MAX, ['t2']);
    t.enqueue(LEA, ['t3']);
    t.enqueue(MAX, ['t4']);
    expect(ids(t.state().queue)).toEqual(['t2', 't3', 't4', 't11', 't12']);
  });

  it('playNow : trackIds.slice(startIndex), le 1er joue, la suite en tête, l’ancien en historique', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    const r = t.cmd(MAX, { type: 'playNow', trackIds: ['t5', 't6', 't7', 't8'], startIndex: 1 });
    expect(r.events[0]!.text).toBe('Max a lancé « Titre t6 » et 2 autres morceaux');
    expect(t.state().current?.track.id).toBe('t6');
    expect(ids(t.state().queue)).toEqual(['t7', 't8', 't2']);
    expect(ids(t.state().history)).toEqual(['t1']);
  });

  it('jump : l’entrée choisie joue, celles d’avant restent en file', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3', 't4']);
    const target = t.state().queue[2]!;
    const r = t.cmd(MAX, { type: 'jump', entryId: target.id });
    expect(r.events[0]!.text).toBe('Max a lancé « Titre t4 »');
    expect(t.state().current?.id).toBe(target.id);
    expect(ids(t.state().queue)).toEqual(['t2', 't3']);
    expect(ids(t.state().history)).toEqual(['t1']);
  });

  it('remove / move « own » : seulement ses ajouts (lecture auto = à tout le monde), jamais le morceau en cours', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t10', 't11', 't12'];
    t.cmd(LEA_ADMIN, { type: 'settings', patch: { permissions: { remove: 'own', reorder: 'own' } } });
    t.enqueue(LEA, ['t1']);
    t.cmd(LEA, { type: 'next' }); // t10 (auto) en cours, [t11, t12]
    t.enqueue(LEA, ['t2']);
    t.enqueue(MAX, ['t3']);
    const q = () => t.state().queue;
    const byTrack = (id: string) => q().find((e) => e.track.id === id)!;
    expect(ids(q())).toEqual(['t2', 't3', 't11', 't12']);

    const v = t.state().version;
    expect(error(() => t.cmd(MAX, { type: 'remove', entryIds: [byTrack('t2').id] }))).toMatchObject({
      code: 'forbidden',
      message: 'Tu ne peux retirer que tes propres ajouts.',
    });
    expect(t.state().version).toBe(v);
    t.cmd(MAX, { type: 'remove', entryIds: [byTrack('t11').id] });
    let r = t.cmd(MAX, { type: 'remove', entryIds: [byTrack('t3').id] });
    expect(r.events[0]!.text).toBe('Max a retiré « Titre t3 »');
    expect(ids(q())).toEqual(['t2', 't12']);

    expect(error(() => t.cmd(MAX, { type: 'move', entryId: byTrack('t2').id, toIndex: 1 }))).toMatchObject({
      code: 'forbidden',
      message: 'Tu ne peux déplacer que tes propres ajouts.',
    });
    r = t.cmd(LEA, { type: 'move', entryId: byTrack('t2').id, toIndex: 1 });
    expect(r.events[0]!.text).toBe('Léa a déplacé « Titre t2 »');
    expect(ids(q())).toEqual(['t12', 't2']);

    expect(error(() => t.cmd(LEA_ADMIN, { type: 'remove', entryIds: [t.state().current!.id] }))).toMatchObject({
      code: 'bad_request',
    });
    // Un admin peut tout retirer.
    t.cmd(actor(zoe, { admin: true }), { type: 'remove', entryIds: [byTrack('t2').id] });
    expect(ids(q())).toEqual(['t12']);
  });

  it('clear : réservé aux admins par défaut, garde le morceau en cours', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    expect(error(() => t.cmd(MAX, { type: 'clear' }))).toMatchObject({
      code: 'forbidden',
      message: 'Seuls les admins peuvent vider la file.',
    });
    const r = t.cmd(LEA_ADMIN, { type: 'clear' });
    expect(r.events[0]!.text).toBe('Léa a vidé la file');
    expect(t.state().queue).toEqual([]);
    expect(t.state().current?.track.id).toBe('t1');
  });

  it('stop : plus de morceau en cours (→ historique), la file des gens gardée, « Lire » reprend la file', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    expect(t.state().current?.track.id).toBe('t1');
    const r = t.cmd(LEA, { type: 'stop' });
    expect(r.events[0]!.text).toBe('Léa a mis fin à la lecture');
    expect(r.sync).toBe(true);
    expect(t.state().current).toBeNull();
    expect(t.state().playback.status).toBe('idle');
    expect(t.state().queue.map((e) => e.track.id)).toEqual(['t2']);
    expect(t.state().history[0]?.track.id).toBe('t1');
    // Rien à arrêter : pas d'événement.
    expect(t.cmd(LEA, { type: 'stop' }).events).toEqual([]);
    t.cmd(LEA, { type: 'play' });
    expect(t.state().current?.track.id).toBe('t2');
  });

  it('shuffleQueue : Fisher-Yates sur les ajouts, la lecture auto reste en fin ; « own » → admins', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t10', 't11', 't12'];
    t.enqueue(LEA, ['t1']);
    t.cmd(LEA, { type: 'next' });
    t.enqueue(LEA, ['t2', 't3', 't4']);
    t.cmd(MAX, { type: 'shuffleQueue' });
    expect(ids(t.state().queue)).toEqual(['t2', 't4', 't3', 't11', 't12']);
    t.cmd(LEA_ADMIN, { type: 'settings', patch: { permissions: { reorder: 'own' } } });
    expect(error(() => t.cmd(MAX, { type: 'shuffleQueue' }))).toMatchObject({ code: 'forbidden' });
    t.cmd(LEA_ADMIN, { type: 'shuffleQueue' });
  });
});

describe('moteur du Salon — lecture', () => {
  it('next : file vide → lecture automatique (5 graines, 50 exclus + file) ; sinon arrêt', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t1', 't2', 't10'];
    t.enqueue(LEA, ['t1', 't2']);
    t.cmd(MAX, { type: 'next' });
    const r = t.cmd(MAX, { type: 'next' });
    expect(r.events[0]!.text).toBe('Max a passé « Titre t2 »');
    expect(t.lib.autoplayCalls.at(-1)).toEqual({ seedTrackIds: ['t2', 't1'], excludeIds: ['t2', 't1'], count: 3 });
    expect(t.state().current?.track.id).toBe('t10');

    const off = withOutput(setup());
    off.cmd(LEA, { type: 'settings', patch: { autoplay: false } });
    off.enqueue(LEA, ['t1']);
    off.cmd(LEA, { type: 'next' });
    expect(off.state().current).toBeNull();
    expect(off.state().playback.status).toBe('idle');
    expect(error(() => off.cmd(LEA, { type: 'play' }))).toMatchObject({ code: 'bad_request', message: 'Rien à lire : la file est vide.' });
  });

  it('play sans morceau en cours : démarre la tête de file, ou la lecture automatique', () => {
    const t = withOutput(setup());
    t.lib.autoplayPool = ['t15', 't16'];
    const r = t.cmd(LEA, { type: 'play' });
    expect(r.events[0]!.text).toBe('Léa a lancé la lecture');
    expect(t.state().current?.track.id).toBe('t15');
    expect(t.state().playback.status).toBe('playing');
  });

  it('pause / reprise : événements et position figée en pause', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    t.advance(10_000);
    let r = t.cmd(MAX, { type: 'pause' });
    expect(r.events[0]!.text).toBe('Max a mis en pause');
    t.advance(5000);
    expect(t.state().playback.positionMs).toBe(10_000);
    expect(t.state().playback.status).toBe('paused');
    r = t.cmd(MAX, { type: 'toggle' });
    expect(r.events[0]!.text).toBe('Max a relancé la lecture');
    t.advance(1000);
    expect(t.state().playback.positionMs).toBe(11_000);
  });

  it('seek borné à [0, durée], seekSeq++', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    const before = t.engine.desired().seekSeq;
    const r = t.cmd(LEA, { type: 'seek', positionMs: 999_999 });
    expect(t.state().playback.positionMs).toBe(200_000);
    expect(t.engine.desired().seekSeq).toBe(before + 1);
    expect(r.events[0]!.text).toBe('Léa a déplacé la lecture à 3:20');
    t.cmd(LEA, { type: 'seek', positionMs: -5 });
    expect(t.state().playback.positionMs).toBe(0);
  });

  it('repeat all : chaque morceau joué revient en fin de file (ordre de lecture), sous un nouvel identifiant', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    const firstEntry = t.state().current!.id;
    t.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    t.ended();
    expect(ids(t.state().queue)).toEqual(['t3', 't1']); // la boucle reste visible dans la file
    expect(t.engine.desired().next?.url).toBe('/api/tracks/t3/stream');
    t.ended();
    t.ended();
    const s = t.state();
    expect(s.current?.track.id).toBe('t1');
    expect(s.current?.id).not.toBe(firstEntry);
    expect(s.current?.addedBy?.id).toBe('p-lea');
    expect(ids(s.queue)).toEqual(['t2', 't3']);
    expect(t.lib.autoplayCalls).toHaveLength(0);
  });

  it('repeat all avec 60 titres : le 2e tour rejoue les 60, dans l’ordre, depuis t1 (l’historique est pourtant limité à 50)', () => {
    const t = withOutput(setup());
    const all = Array.from({ length: 60 }, (_, i) => `t${i + 1}`);
    t.enqueue(LEA, all);
    t.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    for (let i = 0; i < 60; i++) t.ended();
    const s = t.state();
    expect([s.current!.track.id, ...ids(s.queue)]).toEqual(all);
    expect(s.history).toHaveLength(50);
    for (let i = 0; i < 60; i++) t.ended();
    expect([t.state().current!.track.id, ...ids(t.state().queue)]).toEqual(all);
    expect(t.lib.autoplayCalls).toHaveLength(0);
  });

  it('repeat all activé en cours de route : la boucle est la file du moment, pas l’historique antérieur', () => {
    const t = withOutput(setup());
    t.cmd(LEA, { type: 'settings', patch: { autoplay: false } });
    t.enqueue(LEA, Array.from({ length: 10 }, (_, i) => `t${i + 1}`));
    for (let i = 0; i < 10; i++) t.ended();
    expect(t.state().current).toBeNull();
    t.enqueue(LEA, ['t70', 't71']);
    t.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    const played: string[] = [];
    for (let i = 0; i < 5; i++) {
      t.ended();
      played.push(t.state().current!.track.id);
    }
    expect(played).toEqual(['t71', 't70', 't71', 't70', 't71']);
    expect(ids(t.state().queue)).toEqual(['t70']);
  });

  it('repeat all : « Précédent » ne crée pas de doublon ; désactiver la répétition retire les morceaux remis en file', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    t.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    t.ended(); // t2 en cours, file [t3, t1 (copie)]
    t.advance(1000);
    t.cmd(MAX, { type: 'previous' }); // ≤ 3 s : t1 revient, t2 repasse en tête, la copie de t1 n'a plus lieu d'être
    expect(t.state().current?.track.id).toBe('t1');
    expect(ids(t.state().queue)).toEqual(['t2', 't3']);
    t.ended();
    t.ended();
    t.ended(); // un tour complet
    expect([t.state().current!.track.id, ...ids(t.state().queue)]).toEqual(['t1', 't2', 't3']);
    const r = t.cmd(LEA, { type: 'settings', patch: { repeat: 'off' } });
    expect(r.events[0]!.text).toBe('Léa a désactivé la répétition');
    expect(t.state().current?.track.id).toBe('t1'); // le morceau en cours continue
    expect(t.state().queue).toEqual([]);
  });

  it('repeat all : les copies remises en file survivent à un redémarrage', () => {
    const a = withOutput(setup());
    a.enqueue(LEA, ['t1', 't2', 't3']);
    a.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    a.ended(); // t2 en cours, file [t3, t1 (copie)]
    const persisted = JSON.parse(JSON.stringify(a.engine.toPersisted())) as PersistedSession;
    const b = setup({ persisted });
    expect(ids(b.state().queue)).toEqual(['t3', 't1']);
    b.cmd(LEA, { type: 'settings', patch: { repeat: 'off' } });
    expect(ids(b.state().queue)).toEqual(['t3']);
  });

  it('repeat one : fin naturelle → même entrée rejouée depuis 0 (seekSeq++) ; écoute comptée', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    t.cmd(LEA, { type: 'settings', patch: { repeat: 'one' } });
    expect(t.engine.desired().next).toBeNull(); // pas de préchargement en répétition du titre
    const entry = t.state().current!.id;
    t.advance(200_000);
    const before = t.engine.desired().seekSeq;
    const r = t.ended();
    expect(t.state().current?.id).toBe(entry);
    expect(t.engine.desired().seekSeq).toBe(before + 1);
    expect(t.state().playback.positionMs).toBe(0);
    expect(r.plays).toEqual([{ trackId: 't1', profileId: 'p-lea', context: null }]);
  });

  it('fin naturelle avec startedNext = tête de file → avance sans recharger', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    const head = t.state().queue[0]!;
    expect(t.engine.desired().next?.entryId).toBe(head.id);
    expect(t.engine.desired().next?.url).toBe('/api/tracks/t2/stream');
    const seekSeq = t.engine.desired().seekSeq;
    const r = t.ended(head.id);
    expect(t.state().current?.id).toBe(head.id);
    expect(t.engine.desired()).toMatchObject({ entryId: head.id, seekSeq, url: '/api/tracks/t2/stream', playing: true });
    expect(ids(t.state().history)).toEqual(['t1']);
    expect(r.plays).toEqual([{ trackId: 't1', profileId: 'p-lea', context: null }]);
  });

  it('rapports de fin périmés ignorés (autre entrée, ou antérieurs à un seek)', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    const other = t.state().queue[0]!.id;
    expect(t.engine.outputEnded({ seq: t.engine.currentSeq, entryId: other, startedNext: null }).changed).toBe(false);
    const seq = t.engine.currentSeq;
    t.cmd(LEA, { type: 'seek', positionMs: 1000 });
    const cur = t.state().current!.id;
    expect(t.engine.outputEnded({ seq, entryId: cur, startedNext: null }).changed).toBe(false);
    // Un ajout à la file n'invalide pas la fin du morceau en cours.
    const seq2 = t.engine.currentSeq;
    t.enqueue(MAX, ['t5']);
    expect(t.engine.outputEnded({ seq: seq2, entryId: cur, startedNext: null }).changed).toBe(true);
    expect(t.state().current?.track.id).toBe('t2');
  });

  it('previous : > 3 s → début ; sinon titre précédent (l’actuel repasse en tête) ; historique vide → début', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    const e1 = t.state().current!.id;
    t.ended();
    const e2 = t.state().current!.id;
    t.advance(10_000);
    const seekSeq = t.engine.desired().seekSeq;
    let r = t.cmd(MAX, { type: 'previous' });
    expect(r.events[0]!.text).toBe('Max a repris « Titre t2 » au début');
    expect(t.state().current?.id).toBe(e2);
    expect(t.engine.desired().seekSeq).toBe(seekSeq + 1);
    expect(t.state().playback.positionMs).toBe(0);

    t.advance(1000);
    r = t.cmd(MAX, { type: 'previous' });
    expect(r.events[0]!.text).toBe('Max a remis « Titre t1 »');
    expect(t.state().current?.id).toBe(e1);
    expect(t.state().queue[0]?.id).toBe(e2);
    expect(t.state().history).toEqual([]);

    t.advance(1000);
    const s2 = t.engine.desired().seekSeq;
    t.cmd(MAX, { type: 'previous' });
    expect(t.state().current?.id).toBe(e1);
    expect(t.engine.desired().seekSeq).toBe(s2 + 1);
  });

  it('écoutes : fin naturelle, ou passage après ≥ 50 % ou ≥ 4 min', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 'long', 't3']);
    t.advance(120_000); // 60 % de t1
    expect(t.cmd(MAX, { type: 'next' }).plays).toEqual([{ trackId: 't1', profileId: 'p-lea', context: null }]);
    t.advance(10_000);
    expect(t.cmd(MAX, { type: 'next' }).plays).toEqual([]);
    t.advance(241_000); // 40 % de « long » mais > 4 min
    expect(t.cmd(MAX, { type: 'next' }).plays).toEqual([{ trackId: 'long', profileId: 'p-lea', context: null }]);
  });

  it('pistes retirées de la bibliothèque : hors de la file ; le morceau en cours est passé', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    t.ended(); // t2 en cours, historique [t1], file [t3]
    let r = t.engine.tracksRemoved(['t3']);
    expect(r.events[0]!.text).toBe('« Titre t3 » a été retiré de la file (supprimé de la bibliothèque)');
    expect(t.state().queue).toEqual([]);
    t.engine.tracksRemoved(['t1']);
    expect(t.state().history).toEqual([]);
    t.enqueue(MAX, ['t4']);
    r = t.engine.tracksRemoved(['t2']);
    expect(t.state().current?.track.id).toBe('t4');
    expect(ids(t.state().history)).toEqual([]);
    expect(r.events.map((e) => e.text)).toContain('« Titre t2 » a disparu de la bibliothèque');
    expect(r.plays).toEqual([]);
  });
});

describe('moteur du Salon — permissions, vote, réglages', () => {
  it('permission « admins » : refus pour les autres ; permissions et vote réservés aux admins', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    expect(error(() => t.cmd(MAX, { type: 'settings', patch: { permissions: { playback: 'admins' } } }))).toMatchObject({
      code: 'admin_required',
    });
    const r = t.cmd(LEA_ADMIN, { type: 'settings', patch: { permissions: { playback: 'admins' } } });
    expect(r.events[0]!.text).toBe('Léa a modifié les permissions du Salon');
    expect(error(() => t.cmd(MAX, { type: 'pause' }))).toMatchObject({
      code: 'forbidden',
      message: 'Seuls les admins peuvent contrôler la lecture du Salon.',
    });
    expect(error(() => t.cmd(MAX, { type: 'settings', patch: { repeat: 'all' } }))).toMatchObject({ code: 'forbidden' });
    t.cmd(LEA_ADMIN, { type: 'pause' });
    expect(t.state().playback.status).toBe('paused');
    t.cmd(LEA_ADMIN, { type: 'settings', patch: { permissions: { enqueue: 'admins', output: 'admins', playNow: 'admins' } } });
    expect(error(() => t.enqueue(MAX, ['t2']))).toMatchObject({ code: 'forbidden' });
    expect(error(() => t.cmd(MAX, { type: 'output', outputId: null }))).toMatchObject({ code: 'forbidden' });
    expect(error(() => t.cmd(MAX, { type: 'playNow', trackIds: ['t2'] }))).toMatchObject({ code: 'forbidden' });
  });

  it('vote pour passer : seuil sur les profils connectés, « next » refusé aux non-admins, votes remis à zéro', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    t.engine.setAudience(['p-lea', 'p-max', 'p-zoe', 'p-max']);
    let r = t.cmd(LEA_ADMIN, { type: 'settings', patch: { voteSkip: { enabled: true, threshold: 0.5 } } });
    expect(r.events[0]!.text).toBe('Léa a activé le vote pour passer');
    expect(t.state().skipVotesNeeded).toBe(2);

    expect(error(() => t.cmd(MAX, { type: 'next' }))).toMatchObject({ code: 'forbidden', message: VOTE_SKIP_MESSAGE });
    expect(error(() => t.cmd(actor(null), { type: 'voteSkip', vote: true }))).toMatchObject({
      code: 'forbidden',
      message: 'Choisis un profil pour voter.',
    });

    r = t.cmd(MAX, { type: 'voteSkip', vote: true });
    expect(r.events[0]!.text).toBe('Max vote pour passer (1/2)');
    expect(t.state().skipVotes).toEqual(['p-max']);
    expect(t.cmd(MAX, { type: 'voteSkip', vote: true }).changed).toBe(false);

    r = t.cmd(ZOE, { type: 'voteSkip', vote: true });
    expect(r.events[0]!.text).toBe('« Titre t1 » passé par vote (2/3)');
    expect(t.state().current?.track.id).toBe('t2');
    expect(t.state().skipVotes).toEqual([]);

    // Un admin peut toujours passer directement.
    t.cmd(LEA_ADMIN, { type: 'next' });
    expect(t.state().current?.track.id).toBe('t3');
  });

  it('réglages : événements en français et validation', () => {
    const t = withOutput(setup());
    const texts = (c: SessionCommand) => t.cmd(LEA_ADMIN, c).events.map((e) => e.text);
    expect(texts({ type: 'settings', patch: { repeat: 'all' } })).toEqual(['Léa a activé la répétition de la file']);
    expect(texts({ type: 'settings', patch: { repeat: 'one' } })).toEqual(['Léa a activé la répétition du morceau']);
    expect(texts({ type: 'settings', patch: { repeat: 'off', autoplay: false } })).toEqual([
      'Léa a désactivé la répétition',
      'Léa a désactivé la lecture automatique',
    ]);
    expect(texts({ type: 'settings', patch: { crossfadeMs: 3000 } })).toEqual(['Léa a réglé le fondu enchaîné à 3 s']);
    expect(t.engine.desired().crossfadeMs).toBe(3000);
  });

  it('version et seq : un changement désiré incrémente les deux ; la présence seulement la version', () => {
    const t = withOutput(setup());
    const v0 = t.state().version;
    const s0 = t.engine.currentSeq;
    t.enqueue(LEA, ['t1']);
    expect(t.state().version).toBe(v0 + 1);
    expect(t.engine.currentSeq).toBe(s0 + 1);
    const r = t.engine.setAudience(['p-lea']);
    expect(r).toMatchObject({ changed: true, sync: false });
    expect(t.state().version).toBe(v0 + 2);
    expect(t.engine.currentSeq).toBe(s0 + 1);
  });
});

describe('moteur du Salon — sorties et persistance', () => {
  it('transfert de sortie façon Spotify Connect : même position, ancienne libérée ; null = pause', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    t.advance(30_000);
    let r = t.cmd(LEA, { type: 'output', outputId: 'cast:jbl' });
    expect(r.output).toEqual({ from: 'client:pc', to: 'cast:jbl' });
    expect(r.events[0]!.text).toBe('Léa a basculé la lecture sur « JBL Link Music »');
    expect(t.state().outputState).toBe('connecting');
    expect(t.engine.desired()).toMatchObject({ playing: true, positionMs: 30_000, entryId: t.state().current!.id });
    t.advance(4000); // la position ne file pas tant que la nouvelle sortie n'est pas prête
    expect(t.state().playback.positionMs).toBe(30_000);
    t.engine.setOutputState('ready', { silent: true });
    t.advance(1000);
    expect(t.state().playback).toMatchObject({ status: 'playing', positionMs: 31_000 });

    expect(error(() => t.cmd(LEA, { type: 'output', outputId: 'cast:inconnue' }))).toMatchObject({ code: 'not_found' });
    r = t.cmd(LEA, { type: 'output', outputId: null });
    expect(r.events[0]!.text).toBe('Léa a coupé la sortie du Salon');
    expect(t.state()).toMatchObject({ outputId: null, outputState: 'none' });
    expect(t.state().playback.status).toBe('paused');
  });

  it('sortie active perdue → pause ; retour sous 60 s → reprise ; au-delà, reste en pause', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    t.advance(5000);
    let r = t.engine.setOutputState('offline');
    expect(r.events[0]!.text).toBe("L'enceinte « Hisense (PC du salon) » est déconnectée");
    expect(t.state()).toMatchObject({ outputState: 'offline' });
    expect(t.state().playback).toMatchObject({ status: 'paused', positionMs: 5000 });
    t.advance(30_000);
    r = t.engine.setOutputState('ready');
    expect(r.events[0]!.text).toBe("L'enceinte « Hisense (PC du salon) » est de retour");
    expect(t.state().playback).toMatchObject({ status: 'playing', positionMs: 5000 });

    t.engine.setOutputState('offline');
    t.advance(61_000);
    t.engine.setOutputState('ready');
    expect(t.state().playback.status).toBe('paused');
  });

  it('autre appli sur l’enceinte (busy) → Salon en pause ; pause/lecture depuis l’enceinte', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    let r = t.engine.setOutputState('busy');
    expect(r.events[0]!.text).toBe("L'enceinte « Hisense (PC du salon) » est utilisée par une autre appli");
    expect(t.state().playback.status).toBe('paused');
    t.engine.setOutputState('ready');
    expect(t.state().playback.status).toBe('paused');
    t.cmd(LEA, { type: 'play' });
    r = t.engine.outputRemote('pause');
    expect(r.events[0]!.text).toBe("La lecture a été mise en pause depuis l'enceinte « Hisense (PC du salon) »");
    expect(t.state().playback.status).toBe('paused');
  });

  it('statut remonté par la sortie (position réelle) ; rapports périmés ignorés', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']);
    const entryId = t.state().current!.id;
    const seq0 = t.engine.currentSeq;
    const report = (seq: number, state: 'playing' | 'buffering', positionMs: number) =>
      t.engine.outputStatus({ seq, entryId, state, positionMs, durationMs: 199_000, volume: 1, muted: false, error: null });
    expect(report(seq0, 'buffering', 1200).changed).toBe(true);
    expect(t.state().playback).toMatchObject({ status: 'buffering', positionMs: 1200, durationMs: 199_000 });
    report(seq0, 'playing', 1500);
    t.advance(1000);
    expect(t.state().playback.positionMs).toBe(2500);
    t.cmd(LEA, { type: 'pause' });
    expect(report(seq0, 'playing', 4000).changed).toBe(false);
    expect(t.state().playback.status).toBe('paused');
    // Volume réel d'une enceinte Cast : adopté.
    t.engine.outputVolume(0.35, false);
    expect(t.state().playback.volume).toBe(0.35);
  });

  it('persistance : reprise en pause à la même position, file / réglages / sortie conservés', () => {
    const a = withOutput(setup());
    a.enqueue(LEA, ['t1', 't2', 't3']);
    a.cmd(LEA, { type: 'settings', patch: { fairQueue: true } });
    a.cmd(LEA, { type: 'volume', volume: 0.4 });
    a.advance(42_000);
    const persisted = JSON.parse(JSON.stringify(a.engine.toPersisted())) as PersistedSession;
    expect(persisted.positionMs).toBe(42_000);

    const b = setup({ persisted });
    const s = b.state();
    expect(s.current?.track.id).toBe('t1');
    expect(ids(s.queue)).toEqual(['t2', 't3']);
    expect(s.playback).toMatchObject({ status: 'paused', positionMs: 42_000, volume: 0.4 });
    expect(s.settings.fairQueue).toBe(true);
    expect(s.outputId).toBe('client:pc');
    expect(s.version).toBe(a.state().version);
    b.advance(10_000);
    expect(b.state().playback.positionMs).toBe(42_000);
    b.engine.setOutputState('ready', { silent: true });
    expect(b.state().playback.status).toBe('paused'); // jamais de reprise automatique après redémarrage
  });

  it('réactions : 1 par 1,5 s et par connexion, emoji court sans espace', () => {
    const t = setup();
    const c1 = actor(lea, { clientId: 'c1' });
    let r = t.engine.react(c1, '🔥');
    expect(r.reaction).toMatchObject({ emoji: '🔥', profile: { id: 'p-lea' } });
    expect(r.events[0]).toMatchObject({ type: 'reaction', text: 'Léa a réagi 🔥', emoji: '🔥' });
    expect(r.changed).toBe(false);
    t.advance(1000);
    expect(t.engine.react(c1, '😂').reaction).toBeNull();
    expect(t.engine.react(actor(max, { clientId: 'c2' }), '👏').reaction).not.toBeNull();
    t.advance(600);
    expect(t.engine.react(c1, '❤️').reaction).not.toBeNull();
    t.advance(2000);
    expect(error(() => t.engine.react(c1, 'a b'))).toMatchObject({ code: 'bad_request' });
    expect(error(() => t.engine.react(c1, '123456789'))).toMatchObject({ code: 'bad_request' });
    expect(t.engine.events().filter((e) => e.type === 'reaction')).toHaveLength(3);
  });
});

describe('moteur du Salon — limites et morceaux illisibles', () => {
  it(`file plafonnée à ${MAX_QUEUE_LENGTH} entrées : ajout refusé au-delà (message en français), tronquée à la restauration`, () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1']); // en cours
    t.enqueue(LEA, Array<string>(1000).fill('t2'));
    t.enqueue(LEA, Array<string>(1000).fill('t3'));
    expect(t.state().queue).toHaveLength(MAX_QUEUE_LENGTH);
    const v = t.state().version;
    expect(error(() => t.enqueue(MAX, ['t4']))).toMatchObject({ code: 'bad_request', message: expect.stringMatching(/^La file est pleine/) });
    expect(t.state().version).toBe(v);
    const q = t.state().queue;
    t.cmd(LEA_ADMIN, { type: 'remove', entryIds: [q[0]!.id, q[1]!.id] });
    expect(error(() => t.enqueue(MAX, ['t4', 't5', 't6']))).toMatchObject({
      code: 'bad_request',
      message: expect.stringMatching(/encore 2 morceaux possibles/),
    });
    expect(error(() => t.cmd(MAX, { type: 'playNow', trackIds: ['t4', 't5', 't6', 't7'] }))).toMatchObject({ code: 'bad_request' });
    t.cmd(MAX, { type: 'playNow', trackIds: ['t4', 't5', 't6'] }); // 2 titres de plus en file : juste ce qu'il faut
    expect(t.state().queue).toHaveLength(MAX_QUEUE_LENGTH);

    const persisted = JSON.parse(JSON.stringify(t.engine.toPersisted())) as PersistedSession;
    persisted.queue = [...persisted.queue, ...persisted.queue.slice(0, 5)];
    expect(setup({ persisted }).state().queue).toHaveLength(MAX_QUEUE_LENGTH);
  });

  const failure = (t: ReturnType<typeof setup>, entryId: string) =>
    t.engine.outputStatus({
      seq: t.engine.currentSeq,
      entryId,
      state: 'error',
      positionMs: 0,
      durationMs: 0,
      volume: 1,
      muted: false,
      error: 'Format non pris en charge.',
    });

  it('panne de la sortie (errorKind output, ex. enceinte déconnectée) → pause sans rien passer, panne visible de tous, levée au retour', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    const e1 = t.state().current!.id;
    const report = (state: 'error' | 'playing', extra: Record<string, unknown> = {}) =>
      t.engine.outputStatus({
        seq: t.engine.currentSeq,
        entryId: e1,
        state,
        positionMs: 12_000,
        durationMs: 180_000,
        volume: 1,
        muted: false,
        error: state === 'error' ? 'sink-lost' : null,
        ...extra,
      });
    const r = report('error', { errorKind: 'output' });
    expect(r.errorSkip).toBeNull();
    expect(t.state().current?.id).toBe(e1);
    expect(t.state().playback.error).toBe('sink-lost');
    expect(t.state().playback.status).not.toBe('playing');
    expect(t.engine.desired().playing).toBe(false);
    // L'enceinte revient : un rapport sans erreur lève la panne.
    report('playing');
    expect(t.state().playback.error).toBeNull();
  });

  it('erreur de la sortie sur le morceau en cours → passage demandé, puis « illisible, passé » (pas d’écoute comptée)', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3']);
    const e1 = t.state().current!.id;
    const r = failure(t, e1);
    expect(r.errorSkip).toEqual({ entryId: e1 });
    expect(t.state().playback).toMatchObject({ status: 'error', error: 'Format non pris en charge.' });
    expect(failure(t, e1).errorSkip).toBeNull(); // rapport répété : une seule demande
    const s = t.engine.skipUnplayable(e1);
    expect(s.events.map((e) => e.text)).toEqual(['« Titre t1 » illisible, passé']);
    expect(s.plays).toEqual([]);
    expect(t.state().current?.track.id).toBe('t2');
    expect(ids(t.state().history)).toEqual(['t1']);
    expect(t.engine.skipUnplayable(e1).changed).toBe(false); // demande périmée : le morceau a changé
  });

  it(`${MAX_CONSECUTIVE_ERRORS} erreurs d’affilée → pause au lieu de vider la file ; une lecture réussie remet le compteur à zéro`, () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2', 't3', 't4', 't5']);
    const fail = () => {
      const id = t.state().current!.id;
      failure(t, id);
      return t.engine.skipUnplayable(id);
    };
    fail(); // t1 → t2
    t.engine.outputStatus({
      seq: t.engine.currentSeq,
      entryId: t.state().current!.id,
      state: 'playing',
      positionMs: 0,
      durationMs: 0,
      volume: 1,
      muted: false,
      error: null,
    });
    fail(); // t2 → t3
    fail(); // t3 → t4
    const r = fail(); // 3e d'affilée : pause
    expect(r.events.map((e) => e.text)).toEqual([`Lecture mise en pause : ${MAX_CONSECUTIVE_ERRORS} morceaux illisibles d'affilée`]);
    expect(t.state().current?.track.id).toBe('t4');
    expect(t.state().playback.status).toBe('paused');
  });

  it('en pause, une erreur ne fait pas passer le morceau ; en répétition, un morceau illisible ne revient pas', () => {
    const t = withOutput(setup());
    t.enqueue(LEA, ['t1', 't2']);
    t.cmd(LEA, { type: 'pause' });
    const e1 = t.state().current!.id;
    expect(failure(t, e1).errorSkip).toBeNull();
    expect(t.engine.skipUnplayable(e1).changed).toBe(false);

    t.cmd(LEA, { type: 'settings', patch: { repeat: 'all' } });
    t.cmd(LEA, { type: 'play' });
    failure(t, e1);
    t.engine.skipUnplayable(e1);
    expect(t.state().current?.track.id).toBe('t2');
    expect(t.state().queue).toEqual([]);
  });
});
