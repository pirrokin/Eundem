/**
 * Lecteur : CONTEXTE ('local' = Écoute perso | 'salon') toujours connu, API de transport UNIQUE qui route vers le moteur
 * local ou vers les commandes du Salon, actions de haut niveau conformes à DESIGN §7.2–§7.4, file perso.
 *
 *   play / pause / toggle / next / previous / seek / seekBy / setVolume / toggleMute / toggleShuffle / cycleRepeat
 *   activateTrack(list, i)           geste par défaut sur un morceau (clic Lire, Entrée ; double-clic hors Salon)
 *   doubleClickTrack(list, i)        double-clic : comme activateTrack, sauf en Salon = playNowSalon (pour tout le monde)
 *   playTracks(tracks, i)            bouton principal d'une page (« Lire » / « Ajouter au Salon »)
 *   enqueue(tracks, 'next'|'last')   Lire ensuite / Lire en dernier (dans le contexte demandé)
 *   addToSalon(tracks)               « Ajouter à la file du Salon » depuis n'importe quel contexte
 *   playNowSalon(tracks, i)          « Lire maintenant pour tout le monde… » (confirmation si d'autres écoutent)
 *   setContext('local'|'salon')      passer en Salon met l'écoute perso en pause ; revenir en perso n'arrête jamais le Salon
 */
import { create } from 'zustand';
import type { PlaybackStatus, QueueContext, QueueEntry, SessionCommand, SessionState, Track } from '@eundem/shared';
import { estimatePositionMs } from '@eundem/shared';
import { api, streamUrl } from '../lib/api';
import { serverNow } from '../lib/clock';
import { randomId } from '../lib/device';
import { errorMessage } from '../lib/errors';
import { count, quote, tracksLabel } from '../lib/format';
import { getSetting, getSettingOr, setSetting, type PlaybackContext, type RepeatMode } from '../lib/storage';
import { ws } from '../lib/ws';
import { localEngine } from '../audio/local';
import type { EngineItem } from '../audio/engine';
import { isAdminNow, useProfiles } from './profiles';
import { activeOutput, findInSalon, otherListenersCount, presenceOf, salonCan, shortOutputName, useSalon } from './salon';
import { useSpeaker } from './speaker';
import { confirmDialog, toast, useUi } from './ui';
import { tickPlaybackTime } from './position';

export type { PlaybackContext, RepeatMode };

/** Élément de la file perso (une même piste peut y figurer plusieurs fois). */
export interface LocalItem {
  uid: string;
  track: Track;
  /** context = suite de la source ; next = « Lire ensuite » ; added = « Lire en dernier » ; autoplay = lecture auto. */
  origin: 'context' | 'next' | 'added' | 'autoplay';
}

export interface PlayOptions {
  /** Contexte visé (défaut : contexte actif). */
  context?: PlaybackContext;
  /** D'où viennent les morceaux (« À suivre depuis {source} », historique du serveur). */
  source?: QueueContext | null;
  /** Mélanger avant de lire / d'ajouter. */
  shuffle?: boolean;
}

export interface PlayerState {
  context: PlaybackContext;
  current: LocalItem | null;
  /** « Ensuite » : les « Lire ensuite », joués avant la suite de la source. */
  upNext: LocalItem[];
  /** Suite de la source (+ « Lire en dernier » à la fin). */
  queue: LocalItem[];
  source: QueueContext | null;
  sourceTracks: Track[];
  /** Déjà joués (perso), récent d'abord, 50 max. */
  history: LocalItem[];
  shuffle: boolean;
  repeat: RepeatMode;
  /** État du moteur perso. */
  status: PlaybackStatus;
  volume: number;
  muted: boolean;
  sinkId: string;
  error: string | null;
  /** Pistes introuvables sur le serveur (lignes marquées indisponibles). */
  unavailable: Record<string, true>;

  /* Transport (contexte actif) */
  play(): void;
  pause(): void;
  toggle(): void;
  next(): void;
  previous(): void;
  seek(ms: number): void;
  seekBy(deltaMs: number): void;
  setVolume(v: number): void;
  toggleMute(): void;
  toggleShuffle(): void;
  cycleRepeat(): void;

  /* Haut niveau */
  setContext(ctx: PlaybackContext, opts?: { silent?: boolean }): boolean;
  activateTrack(list: Track[], index: number, opts?: PlayOptions): void;
  /** Double-clic sur un morceau : en Salon, il passe tout de suite sur l'enceinte (choix du propriétaire, 2026-12-03). */
  doubleClickTrack(list: Track[], index: number, opts?: PlayOptions): void;
  playTracks(tracks: Track[], startIndex?: number, opts?: PlayOptions): void;
  enqueue(tracks: Track[], position: 'next' | 'last', opts?: PlayOptions): void;
  addToSalon(tracks: Track[], opts?: { source?: QueueContext | null; position?: 'next' | 'last' }): void;
  playNowSalon(tracks: Track[], startIndex?: number, opts?: { source?: QueueContext | null }): Promise<void>;
  /** « Lire maintenant » dans le contexte actif (Ctrl+Entrée) : perso = tout de suite ; Salon = playNowSalon. */
  playNow(tracks: Track[], opts?: { source?: QueueContext | null }): void;
  /** « Passer à ce morceau… » depuis la file du Salon (mêmes règles que Lire maintenant). */
  jumpSalon(entry: QueueEntry): Promise<void>;
  voteSkip(): void;
  react(emoji: string): void;

  /* File perso */
  playLocalItem(uid: string): void;
  removeLocalItems(uids: string[]): void;
  moveLocalItem(uid: string, toIndex: number, section: 'upNext' | 'queue'): void;
  clearUpNext(): void;
  setSinkId(id: string): Promise<boolean>;
  setCrossfade(ms: number): void;
}

const HISTORY_MAX = 50;
const SPEAKER_BLOCK_REASON = 'Indisponible : Mode Enceinte actif';
const mk = (track: Track, origin: LocalItem['origin']): LocalItem => ({ uid: randomId(9), track, origin });

function shuffled<T>(arr: readonly T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

const speakerBlocksLocal = (): boolean => useSpeaker.getState().enabled;
const myId = (): string | null => useProfiles.getState().currentId;

/* ================================================================ Salon : utilitaires */

function whoAdded(entry: QueueEntry): string {
  if (entry.origin === 'autoplay' || !entry.addedBy) return 'la lecture auto';
  return entry.addedBy.id === myId() ? 'toi' : entry.addedBy.name;
}

/** Attend un état du Salon vérifiant `pred` (ou null après `timeoutMs`). */
function waitForSession(pred: (s: SessionState) => boolean, timeoutMs = 2500): Promise<SessionState | null> {
  const cur = useSalon.getState().session;
  if (cur && pred(cur)) return Promise.resolve(cur);
  return new Promise((resolve) => {
    const off = useSalon.subscribe((s) => {
      if (s.session && pred(s.session)) {
        clearTimeout(timer);
        off();
        resolve(s.session);
      }
    });
    const timer = setTimeout(() => {
      off();
      resolve(null);
    }, timeoutMs);
  });
}

/** Commande du Salon avec vérification du droit et toast d'erreur. */
export async function salonCommand(cmd: SessionCommand, perm?: Parameters<typeof salonCan>[0]): Promise<boolean> {
  if (perm) {
    const p = salonCan(perm);
    if (!p.ok) {
      toast({ message: p.reason ?? 'Action non autorisée.', kind: 'error' });
      return false;
    }
  }
  try {
    await ws.command(cmd);
    return true;
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return false;
  }
}

/** Ajout au Salon avec détection des doublons et toast de position (DESIGN §7.4, §10.3). */
async function salonEnqueue(
  tracks: Track[],
  position: 'next' | 'last',
  source: QueueContext | null | undefined,
  force = false,
): Promise<void> {
  if (tracks.length === 0) return;
  const perm = salonCan('enqueue');
  if (!perm.ok) {
    toast({ message: perm.reason ?? 'Action non autorisée.', kind: 'error' });
    return;
  }
  const session = useSalon.getState().session!;
  let toAdd = tracks;
  let skipped: Track[] = [];
  if (!force) {
    const dups = tracks.filter((t) => findInSalon(t.id, session));
    if (dups.length === tracks.length) {
      const entry = findInSalon(dups[0]!.id, session)!;
      toast({
        message:
          tracks.length === 1 ? `Déjà dans la file (ajouté par ${whoAdded(entry)})` : `${tracksLabel(tracks.length)} déjà dans la file`,
        kind: 'info',
        action: { label: 'Ajouter quand même', onClick: () => void salonEnqueue(tracks, position, source, true) },
      });
      return;
    }
    if (dups.length > 0) {
      skipped = dups;
      toAdd = tracks.filter((t) => !dups.includes(t));
    }
  }
  const beforeIds = new Set([...session.queue.map((e) => e.id), ...(session.current ? [session.current.id] : [])]);
  const hadCurrent = session.current !== null;
  const version = session.version;
  try {
    await ws.command({ type: 'enqueue', trackIds: toAdd.map((t) => t.id), position, ...(source ? { context: source } : {}) });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
    return;
  }
  const after = await waitForSession((s) => s.version > version);
  const me = myId();
  const added = after
    ? [...(after.current ? [after.current] : []), ...after.queue].filter(
        (e) => !beforeIds.has(e.id) && (e.addedBy?.id ?? null) === me,
      )
    : [];
  const undo =
    added.length > 0
      ? {
          label: 'Annuler',
          onClick: () => {
            const curId = useSalon.getState().session?.current?.id;
            const ids = added.filter((e) => e.id !== curId).map((e) => e.id);
            if (ids.length) void salonCommand({ type: 'remove', entryIds: ids }, 'remove');
          },
        }
      : undefined;
  const skippedAction = skipped.length
    ? { label: 'Ajouter quand même', onClick: () => void salonEnqueue(skipped, position, source, true) }
    : undefined;
  const suffix = skipped.length ? ` · ${skipped.length} déjà dans la file` : '';

  if (!hadCurrent && after?.current && added.some((e) => e.id === after.current!.id)) {
    toast({ message: `${quote(after.current.track.title)} passe maintenant dans le Salon${suffix}`, kind: 'success', action: skippedAction });
    return;
  }
  if (toAdd.length === 1) {
    const t = toAdd[0]!;
    if (position === 'next') {
      toast({ message: `Lira ensuite : ${quote(t.title)}${suffix}`, kind: 'success', action: skippedAction ?? undo });
      return;
    }
    const idx = after ? after.queue.findIndex((e) => added.some((a) => a.id === e.id)) : -1;
    const fair = after?.settings.fairQueue ?? false;
    const message =
      idx >= 0
        ? fair
          ? `Ajouté en position ${idx + 1} · file équitable`
          : `Ajouté à la file du Salon · position ${idx + 1}`
        : 'Ajouté à la file du Salon';
    toast({ message: message + suffix, kind: 'success', action: skippedAction ?? undo });
    return;
  }
  const message =
    position === 'next' ? `${tracksLabel(toAdd.length)} lus ensuite dans le Salon` : `${tracksLabel(toAdd.length)} ajoutés au Salon`;
  toast({ message: message + suffix, kind: 'success', action: skippedAction ?? undo });
}

/** Dialogue « Couper le morceau pour tout le monde ? » ; résout 'next' (défaut), 'now' ou null. */
/* DESIGN §10.5 : [Plutôt en suivant] (défaut, action sûre mise en avant) [Lire maintenant] [Annuler]. */
function confirmInterrupt(newTitle: string, session: SessionState): Promise<string | null> {
  const people = presenceOf(session).people.length;
  const cur = session.current!;
  return confirmDialog({
    title: 'Couper le morceau pour tout le monde ?',
    body: `${quote(newTitle)} passera tout de suite sur ${shortOutputName(activeOutput()?.name)}. ${count(
      people,
      'personne écoute',
      'personnes écoutent',
    )} et ${quote(cur.track.title)}, ajouté par ${whoAdded(cur)}, sera interrompu. La file est conservée.`,
    cancelPosition: 'end',
    actions: [
      { id: 'next', label: 'Plutôt en suivant', variant: 'accent', default: true },
      { id: 'now', label: 'Lire maintenant', variant: 'glass' },
    ],
  });
}

/* ================================================================ Perso : file et moteur */

const engineItem = (item: LocalItem): EngineItem => ({
  id: item.uid,
  url: streamUrl(item.track.id),
  durationMs: item.track.durationMs,
});

function peekNext(): LocalItem | null {
  const s = usePlayer.getState();
  return s.upNext[0] ?? s.queue[0] ?? null;
}

function preloadNext(): void {
  const s = usePlayer.getState();
  if (s.repeat === 'one' || !s.current) {
    localEngine.preload(null);
    return;
  }
  const next = peekNext();
  localEngine.preload(next ? engineItem(next) : null);
}

function withHistory(item: LocalItem | null): LocalItem[] {
  const h = usePlayer.getState().history;
  if (!item) return h;
  return [item, ...h.filter((x) => x.uid !== item.uid)].slice(0, HISTORY_MAX);
}

function startItem(item: LocalItem, opts: { autoplay?: boolean; positionMs?: number } = {}): void {
  usePlayer.setState({ current: item, error: null });
  void localEngine.load(engineItem(item), { autoplay: opts.autoplay ?? true, positionMs: opts.positionMs ?? 0 });
  preloadNext();
}

/**
 * Avance d'un cran dans la file perso.
 * `startedNext` : uid déjà enchaîné par le moteur (pas de rechargement) ; `natural` : fin naturelle (répéter ce morceau).
 */
async function advance(opts: { startedNext?: string | null; natural?: boolean } = {}): Promise<void> {
  const s = usePlayer.getState();
  if (opts.natural && s.repeat === 'one' && s.current) {
    void localEngine.load(engineItem(s.current), { autoplay: true });
    return;
  }
  const history = withHistory(s.current);
  const take = (next: LocalItem) => {
    if (opts.startedNext && opts.startedNext === next.uid && localEngine.currentItem?.id === next.uid) {
      usePlayer.setState({ current: next, error: null });
      preloadNext();
    } else {
      startItem(next);
    }
  };
  if (s.upNext.length > 0) {
    const [next, ...rest] = s.upNext;
    usePlayer.setState({ upNext: rest, history });
    take(next!);
    return;
  }
  if (s.queue.length > 0) {
    const [next, ...rest] = s.queue;
    usePlayer.setState({ queue: rest, history });
    take(next!);
    return;
  }
  if (s.repeat === 'all' && s.sourceTracks.length > 0) {
    const items = (s.shuffle ? shuffled(s.sourceTracks) : s.sourceTracks).map((t) => mk(t, 'context'));
    usePlayer.setState({ queue: items.slice(1), history });
    startItem(items[0]!);
    return;
  }
  if (getSettingOr('player.autoplay', true) && s.current) {
    const picks = await pickLocalAutoplay(s.current.track, history);
    if (picks.length > 0) {
      const items = picks.map((t) => mk(t, 'autoplay'));
      usePlayer.setState({ queue: items.slice(1), history });
      startItem(items[0]!);
      return;
    }
  }
  // Fin de file : on garde le dernier morceau, en pause au début.
  if (s.current) void localEngine.load(engineItem(s.current), { autoplay: false, positionMs: 0 });
}

/** Lecture automatique perso : morceaux du même genre (ou récents), hors historique. */
async function pickLocalAutoplay(seed: Track, history: LocalItem[]): Promise<Track[]> {
  const exclude = new Set([seed.id, ...history.map((h) => h.track.id)]);
  try {
    const page = await api.tracks.list(
      seed.genre ? { genre: seed.genre, limit: 200, sort: 'plays' } : { limit: 200, sort: 'added', order: 'desc' },
    );
    return shuffled(page.items.filter((t) => !exclude.has(t.id))).slice(0, 3);
  } catch {
    return [];
  }
}

/* -------------------------------------------------- Comptage des écoutes (POST /api/plays) */

let listen = { uid: '', lastPos: 0, listenedMs: 0, recorded: false };

function accountListening(item: LocalItem | null, positionMs: number, durationMs: number, source: QueueContext | null): void {
  if (!item) return;
  if (listen.uid !== item.uid) listen = { uid: item.uid, lastPos: positionMs, listenedMs: 0, recorded: false };
  const delta = positionMs - listen.lastPos;
  listen.lastPos = positionMs;
  if (delta > 0 && delta < 1500) listen.listenedMs += delta;
  const dur = durationMs || item.track.durationMs;
  const threshold = Math.min(4 * 60_000, dur > 0 ? dur / 2 : 4 * 60_000);
  if (!listen.recorded && listen.listenedMs >= threshold) {
    listen.recorded = true;
    void api.plays.record({ trackId: item.track.id, context: source }).catch(() => undefined);
  }
}

/* ===================================================================== Store */

let volumeTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSalonVolume: number | null = null;
let consecutiveErrors = 0;

const inSalon = (): boolean => usePlayer.getState().context === 'salon';

/**
 * Salon avec un morceau en cours mais sans sortie : rien ne peut jouer. On ouvre « Écouter sur… » (choisir une enceinte,
 * activer le Mode Enceinte ou écouter sur cet appareil) au lieu d'envoyer une commande sans effet audible.
 */
function promptForOutput(): boolean {
  const session = useSalon.getState().session;
  if (!session?.current || session.outputState !== 'none') return false;
  // Ce PC est (ou devient) l'enceinte : il réclame la sortie lui-même, pas de sélecteur sur un écran souvent sans personne.
  if (useSpeaker.getState().enabled) return false;
  // L'interface affiche « pause » : on aligne le serveur, sinon la lecture partirait seule dès qu'une sortie apparaît.
  if (session.playback.status === 'loading' && salonCan('playback').ok) void salonCommand({ type: 'pause' }, 'playback');
  if (!salonCan('output').ok) {
    toast({ message: "Le Salon n'a pas d'enceinte", description: "Active le Mode Enceinte sur le PC branché à l'enceinte, ou écoute sur cet appareil.", kind: 'info', mergeKey: 'salon-no-output' });
    return true;
  }
  useUi.getState().openOutputPicker(null);
  toast({
    message: "Le Salon n'a pas d'enceinte",
    description: "Choisis où jouer, active le Mode Enceinte sur le PC branché à l'enceinte, ou écoute sur cet appareil.",
    kind: 'info',
    mergeKey: 'salon-no-output',
  });
  return true;
}

export const usePlayer = create<PlayerState>()((set, get) => ({
  context: getSettingOr('player.context', 'local'),
  current: null,
  upNext: [],
  queue: [],
  source: null,
  sourceTracks: [],
  history: [],
  shuffle: getSettingOr('player.shuffle', false),
  repeat: getSettingOr('player.repeat', 'off'),
  status: 'idle',
  volume: getSettingOr('player.volume', 0.8),
  muted: getSettingOr('player.muted', false),
  sinkId: getSettingOr('player.sinkId', ''),
  error: null,
  unavailable: {},

  /* ------------------------------------------------------------- Transport */

  play() {
    if (inSalon()) {
      if (promptForOutput()) return;
      void salonCommand({ type: 'play' }, 'playback');
      return;
    }
    if (get().current) void localEngine.play();
    else if (peekNext()) void advance();
  },

  pause() {
    if (inSalon()) {
      void salonCommand({ type: 'pause' }, 'playback');
      return;
    }
    localEngine.pause();
  },

  toggle() {
    if (inSalon()) {
      if (promptForOutput()) return;
      const st = useSalon.getState().session?.playback.status;
      const wasPlaying = st === 'playing' || st === 'buffering' || st === 'loading';
      void salonCommand({ type: 'toggle' }, 'playback').then((ok) => {
        if (ok && wasPlaying) {
          toast({
            message: 'Salon en pause',
            kind: 'info',
            duration: 6000,
            mergeKey: 'salon-pause',
            action: { label: 'Reprendre', onClick: () => void salonCommand({ type: 'play' }, 'playback') },
          });
        }
      });
      return;
    }
    if (!get().current) get().play();
    else localEngine.toggle();
  },

  next() {
    if (inSalon()) {
      const session = useSalon.getState().session;
      if (session?.settings.voteSkip.enabled && !isAdminNow()) {
        get().voteSkip();
        return;
      }
      void salonCommand({ type: 'next' }, 'playback');
      return;
    }
    void advance();
  },

  previous() {
    if (inSalon()) {
      void salonCommand({ type: 'previous' }, 'playback');
      return;
    }
    const s = get();
    if (localEngine.positionMs() > 3000 || s.history.length === 0) {
      localEngine.seek(0);
      tickPlaybackTime();
      return;
    }
    const [prev, ...rest] = s.history;
    set({ history: rest, upNext: s.current ? [s.current, ...s.upNext] : s.upNext });
    startItem(prev!);
  },

  seek(ms) {
    if (inSalon()) {
      void salonCommand({ type: 'seek', positionMs: Math.max(0, Math.round(ms)) }, 'playback');
      return;
    }
    localEngine.seek(ms);
    tickPlaybackTime();
  },

  seekBy(delta) {
    if (inSalon()) {
      const session = useSalon.getState().session;
      if (!session?.current) return;
      const pos = estimatePositionMs(session.playback, serverNow());
      get().seek(Math.max(0, Math.min(session.playback.durationMs, pos + delta)));
      return;
    }
    if (!get().current) return;
    localEngine.seek(Math.max(0, Math.min(localEngine.durationMs(), localEngine.positionMs() + delta)));
    tickPlaybackTime();
  },

  setVolume(v) {
    const vol = Math.min(1, Math.max(0, v));
    if (inSalon()) {
      if (!salonCan('playback').ok) return;
      pendingSalonVolume = vol;
      if (!volumeTimer) {
        volumeTimer = setTimeout(() => {
          volumeTimer = null;
          if (pendingSalonVolume !== null) void ws.command({ type: 'volume', volume: pendingSalonVolume }).catch(() => undefined);
          pendingSalonVolume = null;
        }, 120);
      }
      return;
    }
    localEngine.setVolume(vol);
    set({ volume: vol });
    setSetting('player.volume', vol);
    if (get().muted && vol > 0) get().toggleMute();
  },

  toggleMute() {
    if (inSalon()) {
      const muted = useSalon.getState().session?.playback.muted ?? false;
      void salonCommand({ type: 'mute', muted: !muted }, 'playback');
      return;
    }
    const muted = !get().muted;
    localEngine.setMuted(muted);
    set({ muted });
    setSetting('player.muted', muted);
  },

  toggleShuffle() {
    if (inSalon()) {
      const session = useSalon.getState().session;
      const rule = session?.settings.permissions.reorder;
      if (!isAdminNow() && rule !== 'everyone') {
        toast({ message: 'Mélanger la file : réservé aux admins (Réglages › Salon et permissions).', kind: 'error' });
        return;
      }
      void salonCommand({ type: 'shuffleQueue' }).then((ok) => {
        if (ok) toast({ message: 'File du Salon mélangée', kind: 'success' });
      });
      return;
    }
    const s = get();
    const shuffle = !s.shuffle;
    setSetting('player.shuffle', shuffle);
    if (shuffle) {
      set({ shuffle, queue: shuffled(s.queue) });
    } else {
      // Retour à l'ordre de la source, à partir du morceau en cours.
      const curId = s.current?.track.id;
      const idx = curId ? s.sourceTracks.findIndex((t) => t.id === curId) : -1;
      const rest = idx >= 0 ? s.sourceTracks.slice(idx + 1) : s.sourceTracks;
      const extra = s.queue.filter((i) => i.origin !== 'context');
      set({ shuffle, queue: [...rest.map((t) => mk(t, 'context')), ...extra] });
    }
    preloadNext();
  },

  cycleRepeat() {
    const order: RepeatMode[] = ['off', 'all', 'one'];
    if (inSalon()) {
      const cur = useSalon.getState().session?.settings.repeat ?? 'off';
      void salonCommand({ type: 'settings', patch: { repeat: order[(order.indexOf(cur) + 1) % 3]! } }, 'playback');
      return;
    }
    const next = order[(order.indexOf(get().repeat) + 1) % 3]!;
    set({ repeat: next });
    setSetting('player.repeat', next);
    preloadNext();
  },

  /* ----------------------------------------------------------- Haut niveau */

  setContext(ctx, opts) {
    const s = get();
    if (ctx === s.context) return true;
    if (ctx === 'local' && speakerBlocksLocal()) {
      if (!opts?.silent) toast({ message: SPEAKER_BLOCK_REASON, kind: 'warning' });
      return false;
    }
    set({ context: ctx });
    setSetting('player.context', ctx);
    if (ctx === 'salon') {
      const wasPlaying = localEngine.wantsToPlay;
      if (wasPlaying) localEngine.pause();
      if (!opts?.silent) toast({ message: wasPlaying ? 'Ta lecture perso est en pause' : 'Tu pilotes le Salon', kind: 'info' });
    } else if (!opts?.silent) {
      toast({ message: "Retour à l'écoute perso", kind: 'info' });
    }
    return true;
  },

  activateTrack(list, index, opts) {
    const track = list[index];
    if (!track) return;
    if ((opts?.context ?? get().context) === 'salon') {
      void salonEnqueue([track], 'last', opts?.source);
      return;
    }
    get().playTracks(list, index, { ...opts, context: 'local' });
  },

  doubleClickTrack(list, index, opts) {
    const track = list[index];
    if (!track) return;
    if ((opts?.context ?? get().context) === 'salon') {
      void get().playNowSalon([track], 0, { source: opts?.source });
      return;
    }
    get().activateTrack(list, index, opts);
  },

  playTracks(tracks, startIndex = 0, opts) {
    if (tracks.length === 0) return;
    const ctx = opts?.context ?? get().context;
    if (ctx === 'salon') {
      const batch = tracks.slice(startIndex);
      void salonEnqueue(opts?.shuffle ? shuffled(batch) : batch, 'last', opts?.source);
      return;
    }
    if (speakerBlocksLocal()) {
      toast({ message: SPEAKER_BLOCK_REASON, kind: 'warning' });
      return;
    }
    if (get().context !== 'local') get().setContext('local', { silent: true });
    const all = tracks.map((t) => mk(t, 'context'));
    const wantShuffle = opts?.shuffle ?? get().shuffle;
    let first: LocalItem;
    let rest: LocalItem[];
    if (opts?.shuffle) {
      const mixed = shuffled(all);
      first = mixed[0]!;
      rest = mixed.slice(1);
    } else {
      const i = Math.min(Math.max(0, startIndex), all.length - 1);
      first = all[i]!;
      rest = wantShuffle ? shuffled(all.filter((x) => x !== first)) : all.slice(i + 1);
    }
    if (opts?.shuffle && !get().shuffle) setSetting('player.shuffle', true);
    consecutiveErrors = 0;
    set({
      source: opts?.source ?? null,
      sourceTracks: tracks,
      queue: rest,
      history: withHistory(get().current),
      shuffle: wantShuffle,
    });
    startItem(first);
  },

  enqueue(tracks, position, opts) {
    if (tracks.length === 0) return;
    if ((opts?.context ?? get().context) === 'salon') {
      void salonEnqueue(tracks, position, opts?.source);
      return;
    }
    if (speakerBlocksLocal()) {
      toast({ message: SPEAKER_BLOCK_REASON, kind: 'warning' });
      return;
    }
    const items = tracks.map((t) => mk(t, position === 'next' ? 'next' : 'added'));
    const s = get();
    if (position === 'next') set({ upNext: [...items, ...s.upNext] });
    else set({ queue: [...s.queue, ...items] });
    if (!s.current) void advance();
    else preloadNext();
    const one = tracks.length === 1 ? quote(tracks[0]!.title) : null;
    toast({
      message:
        position === 'next'
          ? one
            ? `Lira ensuite : ${one}`
            : `${tracksLabel(tracks.length)} lus ensuite`
          : one
            ? `${one} ajouté en fin de file`
            : `${tracksLabel(tracks.length)} ajoutés en fin de file`,
      kind: 'success',
    });
  },

  addToSalon(tracks, opts) {
    void salonEnqueue(tracks, opts?.position ?? 'last', opts?.source);
  },

  async playNowSalon(tracks, startIndex = 0, opts) {
    const batch = tracks.slice(startIndex);
    if (batch.length === 0) return;
    const perm = salonCan('playNow');
    if (!perm.ok) {
      toast({ message: perm.reason ?? 'Action non autorisée.', kind: 'error' });
      return;
    }
    const session = useSalon.getState().session!;
    const cmd: SessionCommand = {
      type: 'playNow',
      trackIds: batch.map((t) => t.id),
      startIndex: 0,
      ...(opts?.source ? { context: opts.source } : {}),
    };
    if (otherListenersCount(session) > 0 && session.current) {
      const choice = await confirmInterrupt(batch[0]!.title, session);
      if (choice === 'next') await salonEnqueue(batch, 'next', opts?.source, true);
      else if (choice === 'now') await salonCommand(cmd);
      return;
    }
    if (await salonCommand(cmd)) {
      toast({
        message: `${quote(batch[0]!.title)} passe maintenant`,
        kind: 'success',
        action: {
          label: 'Annuler',
          onClick: () => {
            // Revenir au morceau précédent : retour au début puis « précédent » (historique).
            if (!salonCan('playback').ok) return;
            void ws
              .command({ type: 'seek', positionMs: 0 })
              .then(() => ws.command({ type: 'previous' }))
              .catch(() => undefined);
          },
        },
      });
    }
  },

  playNow(tracks, opts) {
    if (tracks.length === 0) return;
    if (inSalon()) {
      void get().playNowSalon(tracks, 0, opts);
      return;
    }
    if (speakerBlocksLocal()) {
      toast({ message: SPEAKER_BLOCK_REASON, kind: 'warning' });
      return;
    }
    const s = get();
    if (!s.current) {
      get().playTracks(tracks, 0, { source: opts?.source ?? null, context: 'local' });
      return;
    }
    const items = tracks.map((t) => mk(t, 'next'));
    set({ upNext: [...items.slice(1), ...s.upNext], history: withHistory(s.current) });
    startItem(items[0]!);
  },

  async jumpSalon(entry) {
    const perm = salonCan('playNow');
    if (!perm.ok) {
      toast({ message: perm.reason ?? 'Action non autorisée.', kind: 'error' });
      return;
    }
    const session = useSalon.getState().session!;
    if (otherListenersCount(session) > 0 && session.current) {
      const choice = await confirmInterrupt(entry.track.title, session);
      if (choice === 'next') {
        if (salonCan('reorder', entry).ok) await salonCommand({ type: 'move', entryId: entry.id, toIndex: 0 });
        else await salonEnqueue([entry.track], 'next', entry.context, true);
      } else if (choice === 'now') {
        await salonCommand({ type: 'jump', entryId: entry.id });
      }
      return;
    }
    await salonCommand({ type: 'jump', entryId: entry.id });
  },

  voteSkip() {
    const session = useSalon.getState().session;
    const me = myId();
    if (!session?.current) return;
    if (!me) {
      toast({ message: 'Choisis un profil pour voter.', kind: 'error' });
      return;
    }
    void salonCommand({ type: 'voteSkip', vote: !session.skipVotes.includes(me) });
  },

  react(emoji) {
    if (!ws.send({ t: 'react', emoji })) toast({ message: 'Connexion au serveur perdue.', kind: 'error' });
  },

  /* ------------------------------------------------------------ File perso */

  playLocalItem(uid) {
    if (speakerBlocksLocal()) {
      toast({ message: SPEAKER_BLOCK_REASON, kind: 'warning' });
      return;
    }
    const s = get();
    const inUp = s.upNext.findIndex((i) => i.uid === uid);
    const inQ = s.queue.findIndex((i) => i.uid === uid);
    const history = withHistory(s.current);
    if (inUp >= 0) {
      set({ upNext: s.upNext.slice(inUp + 1), history });
      startItem(s.upNext[inUp]!);
    } else if (inQ >= 0) {
      set({ upNext: [], queue: s.queue.slice(inQ + 1), history });
      startItem(s.queue[inQ]!);
    } else {
      const h = s.history.find((i) => i.uid === uid);
      if (h) startItem({ ...h, uid: randomId(9) });
    }
    if (get().context !== 'local') get().setContext('local', { silent: true });
  },

  removeLocalItems(uids) {
    const drop = new Set(uids);
    set((s) => ({ upNext: s.upNext.filter((i) => !drop.has(i.uid)), queue: s.queue.filter((i) => !drop.has(i.uid)) }));
    preloadNext();
  },

  moveLocalItem(uid, toIndex, section) {
    const s = get();
    const item = [...s.upNext, ...s.queue].find((i) => i.uid === uid);
    if (!item) return;
    const upNext = s.upNext.filter((i) => i.uid !== uid);
    const queue = s.queue.filter((i) => i.uid !== uid);
    const target = section === 'upNext' ? upNext : queue;
    target.splice(Math.max(0, Math.min(toIndex, target.length)), 0, section === 'upNext' ? { ...item, origin: 'next' } : item);
    set({ upNext, queue });
    preloadNext();
  },

  clearUpNext() {
    set({ upNext: [] });
    preloadNext();
  },

  async setSinkId(id) {
    const ok = await localEngine.setSinkId(id);
    if (ok) {
      set({ sinkId: id });
      setSetting('player.sinkId', id);
    }
    return ok;
  },

  setCrossfade(ms) {
    localEngine.setCrossfade(ms);
    setSetting('player.crossfadeMs', ms);
  },
}));

/**
 * Transport de l'écoute perso quel que soit le contexte actif (touches multimédia réglées sur « ma lecture perso »,
 * Media Session). Ne change pas de contexte.
 */
export const localTransport = {
  play(): void {
    if (speakerBlocksLocal()) return;
    if (usePlayer.getState().current) void localEngine.play();
    else if (peekNext()) void advance();
  },
  pause(): void {
    localEngine.pause();
  },
  toggle(): void {
    if (localEngine.wantsToPlay) localEngine.pause();
    else localTransport.play();
  },
  next(): void {
    if (!speakerBlocksLocal()) void advance();
  },
  previous(): void {
    const s = usePlayer.getState();
    if (speakerBlocksLocal() || !s.current) return;
    if (localEngine.positionMs() > 3000 || s.history.length === 0) {
      localEngine.seek(0);
      tickPlaybackTime();
      return;
    }
    const [prev, ...rest] = s.history;
    usePlayer.setState({ history: rest, upNext: [s.current, ...s.upNext] });
    startItem(prev!);
  },
};

/* ============================================================ Câblage du moteur perso */

/** Branche le moteur local sur la file perso (fin de morceau, erreurs, comptage des écoutes). Appelé une fois. */
export function initPlayer(): () => void {
  const s0 = usePlayer.getState();
  localEngine.setVolume(s0.volume);
  localEngine.setMuted(s0.muted);
  localEngine.setCrossfade(getSettingOr('player.crossfadeMs', 0));
  if (s0.sinkId) void localEngine.setSinkId(s0.sinkId);

  const offEngine = localEngine.on((e) => {
    const s = usePlayer.getState();
    switch (e.type) {
      case 'state':
        if (s.status !== e.snapshot.status) usePlayer.setState({ status: e.snapshot.status });
        if (e.snapshot.status === 'playing') consecutiveErrors = 0;
        break;
      case 'time':
        accountListening(s.current, e.positionMs, e.durationMs, s.source);
        break;
      case 'ended':
        if (s.current && e.itemId === s.current.uid) void advance({ startedNext: e.startedNext, natural: true });
        break;
      case 'error': {
        const item = s.current;
        if (!item || e.error.itemId !== item.uid || e.error.kind === 'blocked') break;
        usePlayer.setState({ error: e.error.message });
        if (e.error.kind === 'not-found') {
          usePlayer.setState((st) => ({ unavailable: { ...st.unavailable, [item.track.id]: true } }));
          toast({ message: `${quote(item.track.title)} est introuvable sur le serveur : passé.`, kind: 'warning' });
        } else {
          toast({ message: `Impossible de lire ${quote(item.track.title)}.`, description: e.error.message, kind: 'error' });
        }
        consecutiveErrors++;
        if (consecutiveErrors < 5 && peekNext()) setTimeout(() => void advance(), 400);
        break;
      }
    }
  });

  const offSpeaker = useSpeaker.subscribe((cur, prev) => {
    if (cur.enabled && !prev.enabled) {
      // Ce PC devient l'enceinte : pas d'écoute perso (ARCHITECTURE §6).
      localEngine.pause();
      usePlayer.getState().setContext('salon', { silent: true });
    }
  });

  return () => {
    offEngine();
    offSpeaker();
  };
}

/* ======================================================================== Sélecteurs */

/** Morceau en cours du contexte actif (perso : élément local ; Salon : entrée courante). */
export function useNowPlayingTrack(): Track | null {
  const ctx = usePlayer((s) => s.context);
  const local = usePlayer((s) => s.current?.track ?? null);
  const salon = useSalon((s) => s.session?.current?.track ?? null);
  return ctx === 'salon' ? salon : local;
}

/** Contexte mémorisé (undefined si jamais choisi : sur mobile, Salon si une sortie est en ligne). */
export function storedContext(): PlaybackContext | undefined {
  return getSetting('player.context');
}

/** État de lecture du contexte actif, pour data-playing des lignes et des cartes. */
export function usePlayingTrackId(): { trackId: string | null; playing: boolean; context: PlaybackContext } {
  const ctx = usePlayer((s) => s.context);
  const localId = usePlayer((s) => s.current?.track.id ?? null);
  const localPlaying = usePlayer((s) => s.status === 'playing' || s.status === 'buffering' || s.status === 'loading');
  const salonId = useSalon((s) => s.session?.current?.track.id ?? null);
  const salonPlaying = useSalon((s) => {
    const st = s.session?.playback.status;
    return st === 'playing' || st === 'buffering' || st === 'loading';
  });
  return ctx === 'salon'
    ? { trackId: salonId, playing: salonPlaying, context: ctx }
    : { trackId: localId, playing: localPlaying, context: ctx };
}
