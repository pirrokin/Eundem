/**
 * Moteur du Salon — logique PURE (aucune E/S) : file commune, état de lecture désiré, permissions, votes,
 * événements en français, réactions. L'horloge, les identifiants, le hasard et la bibliothèque sont injectés.
 * Règles : docs/ARCHITECTURE.md §4.1.
 *
 * Toute mutation passe par `tx()` : en cas d'erreur (permission, validation), l'état est restauré à l'identique.
 * Une mutation de l'état « désiré » incrémente `version` ET `seq` (la sortie active doit être resynchronisée) ;
 * une mutation purement visible (présence, statut remonté par la sortie) n'incrémente que `version`.
 */
import type {
  ID,
  Listener,
  OutputState,
  OutputSyncMessage,
  PlaybackStatus,
  ProfileRef,
  QueueContext,
  QueueEntry,
  SessionCommand,
  SessionEvent,
  SessionEventType,
  SessionPermissions,
  SessionSettings,
  SessionSettingsPatch,
  SessionState,
  Track,
  Who,
  WhoOwn,
} from '@eundem/shared';
import { DEFAULT_SESSION_SETTINGS, formatDuration, streamPath } from '@eundem/shared';
import type { Actor } from '../context.js';
import { adminRequired, badRequest, forbidden, notFound } from '../errors.js';

/* ------------------------------------------------------------------ Constantes */

export const HISTORY_LIMIT = 50;
export const EVENTS_LIMIT = 100;
/** « Précédent » au-delà de cette position = retour au début du morceau. */
export const PREVIOUS_RESTART_MS = 3000;
/** Une écoute compte après la moitié du morceau ou 4 minutes. */
export const PLAY_MIN_MS = 4 * 60_000;
/** Une sortie active qui revient dans ce délai reprend la lecture automatiquement. */
export const OUTPUT_RESUME_WINDOW_MS = 60_000;
export const REACTION_INTERVAL_MS = 1500;
export const REACTION_MAX_CHARS = 8;
export const AUTOPLAY_COUNT = 3;
export const AUTOPLAY_SEEDS = 5;
export const MAX_TRACKS_PER_COMMAND = 1000;
/** File à venir : au-delà, chaque diffusion `session` (file entière) deviendrait trop lourde pour les téléphones. */
export const MAX_QUEUE_LENGTH = 2000;
export const MAX_CROSSFADE_MS = 12_000;
/** Morceau illisible (erreur de la sortie) : passage automatique au suivant après ce délai. */
export const ERROR_SKIP_DELAY_MS = 2500;
/** Au bout de ce nombre d'erreurs d'affilée, c'est sans doute la sortie : on met en pause au lieu de vider la file. */
export const MAX_CONSECUTIVE_ERRORS = 3;

/* ----------------------------------------------------------------------- Types */

/** État désiré publié pour la sortie active : OutputSyncMessage sans `t` (URL relatives). */
export type DesiredOutputState = Omit<OutputSyncMessage, 't'>;

export interface EngineDeps {
  now(): number;
  newId(): string;
  /** Nombre dans [0, 1[ (mélange de la file). */
  random(): number;
  /** Conserve l'ordre, ignore les identifiants inconnus. */
  getTracks(ids: string[]): Track[];
  pickAutoplay(opts: { seedTrackIds: string[]; excludeIds: string[]; count: number }): Track[];
  /** Nom affiché d'une sortie connue, null si elle n'existe pas. */
  outputName(outputId: string): string | null;
}

export interface PlayRecord {
  trackId: string;
  profileId: string | null;
  context: QueueContext | null;
}

/** Rapport d'état d'une sortie (output.status ou équivalent Cast). */
export interface OutputReportInput {
  seq: number;
  entryId: string | null;
  state: PlaybackStatus;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  error: string | null;
  /** 'output' : la sortie est en panne (enceinte déconnectée, lecteur absent) : pause, jamais de saut. */
  errorKind?: 'track' | 'output' | null;
}

export interface OutputEndedInput {
  seq: number;
  entryId: string;
  startedNext: string | null;
}

export interface EngineResult {
  /** `version` a changé : rediffuser l'état. */
  changed: boolean;
  /** `seq` a changé : renvoyer l'état désiré à la sortie active. */
  sync: boolean;
  /** Changement de sortie active (transfert). */
  output: { from: string | null; to: string | null } | null;
  events: SessionEvent[];
  plays: PlayRecord[];
  reaction: { emoji: string; profile: ProfileRef | null; at: number } | null;
  /** La sortie vient de signaler une erreur sur le morceau en cours : skipUnplayable(entryId) après un délai. */
  errorSkip: { entryId: string } | null;
}

/** Contenu de kv['session.state']. */
export interface PersistedSession {
  format: 1;
  savedAt: number;
  version: number;
  seq: number;
  seekSeq: number;
  current: QueueEntry | null;
  queue: QueueEntry[];
  history: QueueEntry[];
  positionMs: number;
  volume: number;
  muted: boolean;
  settings: SessionSettings;
  outputId: string | null;
  /** Répétition de la file : [copie en file, entrée jouée dont elle est la copie]. */
  loopCopies?: Array<[string, string]>;
}

interface Observed {
  status: PlaybackStatus;
  error: string | null;
  durationMs: number;
}

interface Fx {
  dirty: boolean;
  view: boolean;
  resetStatus: boolean;
  resetEnded: boolean;
  output: { from: string | null; to: string | null } | null;
  events: SessionEvent[];
  plays: PlayRecord[];
  reaction: EngineResult['reaction'];
  errorSkip: EngineResult['errorSkip'];
}

/** Pourquoi le morceau en cours s'en va (écoute comptée, historique, remise en file en répétition). */
type LeaveReason = 'skip' | 'vote' | 'ended' | 'removed' | 'error' | 'stopped';

function noChange(): EngineResult {
  return { changed: false, sync: false, output: null, events: [], plays: [], reaction: null, errorSkip: null };
}

/* -------------------------------------------------------------------- Textes */

const PERMISSION_MESSAGES: Record<keyof SessionPermissions, string> = {
  playback: 'Seuls les admins peuvent contrôler la lecture du Salon.',
  playNow: 'Seuls les admins peuvent lancer un morceau immédiatement.',
  enqueue: 'Seuls les admins peuvent ajouter des morceaux à la file.',
  reorder: 'Seuls les admins peuvent réordonner la file.',
  remove: 'Seuls les admins peuvent retirer des morceaux de la file.',
  clear: 'Seuls les admins peuvent vider la file.',
  output: "Seuls les admins peuvent changer d'enceinte.",
};

const OWN_MESSAGES: Record<'reorder' | 'remove', string> = {
  reorder: 'Tu ne peux déplacer que tes propres ajouts.',
  remove: 'Tu ne peux retirer que tes propres ajouts.',
};

export const VOTE_SKIP_MESSAGE = 'Le vote pour passer est activé : vote !';

function who(profile: ProfileRef | null): string {
  return profile?.name ?? "Quelqu'un";
}

function quote(title: string): string {
  return `« ${title} »`;
}

function titles(n: number): string {
  return `${n} morceaux`;
}

/* ------------------------------------------------------------------ Utilitaires */

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

function finite(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

function cloneSettings(s: SessionSettings): SessionSettings {
  return { ...s, permissions: { ...s.permissions }, voteSkip: { ...s.voteSkip } };
}

const WHO_VALUES: readonly Who[] = ['everyone', 'admins'];
const WHO_OWN_VALUES: readonly WhoOwn[] = ['everyone', 'own', 'admins'];
const OWN_CAPABLE: ReadonlySet<keyof SessionPermissions> = new Set(['reorder', 'remove']);

/** Fusionne des réglages persistés (éventuellement incomplets ou d'une version antérieure) avec les défauts. */
export function normalizeSettings(raw: unknown): SessionSettings {
  const base = cloneSettings(DEFAULT_SESSION_SETTINGS);
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Partial<Record<keyof SessionSettings, unknown>>;
  if (r.repeat === 'off' || r.repeat === 'all' || r.repeat === 'one') base.repeat = r.repeat;
  if (typeof r.autoplay === 'boolean') base.autoplay = r.autoplay;
  if (typeof r.fairQueue === 'boolean') base.fairQueue = r.fairQueue;
  if (typeof r.crossfadeMs === 'number' && Number.isFinite(r.crossfadeMs)) {
    base.crossfadeMs = clamp(Math.round(r.crossfadeMs), 0, MAX_CROSSFADE_MS);
  }
  if (r.permissions && typeof r.permissions === 'object') {
    const p = r.permissions as Record<string, unknown>;
    for (const k of Object.keys(base.permissions) as Array<keyof SessionPermissions>) {
      const v = p[k];
      const allowed: readonly string[] = OWN_CAPABLE.has(k) ? WHO_OWN_VALUES : WHO_VALUES;
      if (typeof v === 'string' && allowed.includes(v)) (base.permissions as unknown as Record<string, string>)[k] = v;
    }
  }
  if (r.voteSkip && typeof r.voteSkip === 'object') {
    const v = r.voteSkip as Record<string, unknown>;
    if (typeof v.enabled === 'boolean') base.voteSkip.enabled = v.enabled;
    if (typeof v.threshold === 'number' && Number.isFinite(v.threshold)) base.voteSkip.threshold = clamp(v.threshold, 0, 1);
  }
  return base;
}

function isEntry(v: unknown): v is QueueEntry {
  if (!v || typeof v !== 'object') return false;
  const e = v as Partial<QueueEntry>;
  return (
    typeof e.id === 'string' &&
    !!e.track &&
    typeof e.track === 'object' &&
    typeof e.track.id === 'string' &&
    typeof e.track.title === 'string' &&
    (e.origin === 'user' || e.origin === 'autoplay')
  );
}

/* ---------------------------------------------------------------------- Moteur */

export class SessionEngine {
  private version = 0;
  private seq = 0;
  private current: QueueEntry | null = null;
  private queue: QueueEntry[] = [];
  private history: QueueEntry[] = [];
  private playing = false;
  private anchorPos = 0;
  private anchorAt: number;
  private seekSeq = 0;
  private volume = 1;
  private muted = false;
  private outputId: string | null = null;
  private outputState: OutputState = 'none';
  private settings: SessionSettings = cloneSettings(DEFAULT_SESSION_SETTINGS);
  private skipVotes: string[] = [];
  private audience: string[] = [];
  private observed: Observed | null = null;
  /** Panne signalée par la sortie elle-même (errorKind 'output', ex. « sink-lost ») : affichée à tous, Salon en pause. */
  private outputFault: string | null = null;
  private statusSeqMin = 0;
  private endedSeqMin = 0;
  private resumeDeadline: number | null = null;
  private silentPosition = false;
  private eventLog: SessionEvent[] = [];
  private readonly lastReaction = new Map<string, number>();
  /**
   * Répétition de la file : chaque morceau qui se termine (ou est passé) est remis en fin de partie utilisateur de la
   * file, sous un nouvel identifiant. copie → entrée d'origine (pour « Précédent » et la désactivation).
   */
  private loopCopies = new Map<string, string>();
  private consecutiveErrors = 0;
  private fx: Fx | null = null;

  constructor(
    private readonly deps: EngineDeps,
    persisted?: PersistedSession | null,
  ) {
    this.anchorAt = deps.now();
    if (persisted && persisted.format === 1) this.restore(persisted);
  }

  /* ------------------------------------------------------------- Lecture d'état */

  get currentVersion(): number {
    return this.version;
  }

  get currentSeq(): number {
    return this.seq;
  }

  get activeOutputId(): string | null {
    return this.outputId;
  }

  get activeOutputState(): OutputState {
    return this.outputState;
  }

  get currentEntry(): QueueEntry | null {
    return this.current;
  }

  get isPlaying(): boolean {
    return this.playing;
  }

  /** Statut effectif (celui diffusé aux clients). */
  status(): PlaybackStatus {
    if (!this.current) return 'idle';
    if (!this.playing) return 'paused';
    if (this.outputState !== 'ready') return 'loading';
    const o = this.observed;
    if (!o) return 'playing';
    if (o.status === 'idle') return 'loading';
    return o.status;
  }

  durationMs(): number {
    const o = this.observed;
    if (o && o.durationMs > 0) return o.durationMs;
    return this.current?.track.durationMs ?? 0;
  }

  /** Position estimée à l'instant `now` (horloge serveur). */
  positionAt(now: number = this.deps.now()): number {
    let pos = this.anchorPos;
    if (this.status() === 'playing') pos += Math.max(0, now - this.anchorAt);
    const dur = this.durationMs();
    return dur > 0 ? clamp(pos, 0, dur) : Math.max(0, pos);
  }

  skipVotesNeeded(): number {
    if (!this.settings.voteSkip.enabled) return 0;
    return Math.max(1, Math.ceil(this.settings.voteSkip.threshold * this.audience.length));
  }

  /** 100 derniers événements, du plus ancien au plus récent. */
  events(): SessionEvent[] {
    return [...this.eventLog];
  }

  snapshot(listeners: Listener[]): SessionState {
    const now = this.deps.now();
    return {
      version: this.version,
      current: this.current,
      queue: [...this.queue],
      history: [...this.history],
      playback: {
        status: this.status(),
        positionMs: Math.round(this.positionAt(now)),
        positionUpdatedAt: now,
        durationMs: this.durationMs(),
        volume: this.volume,
        muted: this.muted,
        error: this.status() === 'error' ? (this.observed?.error ?? 'Erreur de lecture.') : this.outputFault,
      },
      outputId: this.outputId,
      outputState: this.outputState,
      settings: cloneSettings(this.settings),
      listeners,
      skipVotes: [...this.skipVotes],
      skipVotesNeeded: this.skipVotesNeeded(),
    };
  }

  /** État désiré pour la sortie active (URL relatives ; les pilotes les résolvent selon leur type). */
  desired(): DesiredOutputState {
    const now = this.deps.now();
    const cur = this.current;
    const head = this.queue[0];
    const next =
      head && this.settings.repeat !== 'one'
        ? { entryId: head.id, track: head.track, url: streamPath(head.track.id) }
        : null;
    return {
      seq: this.seq,
      entryId: cur?.id ?? null,
      track: cur?.track ?? null,
      url: cur ? streamPath(cur.track.id) : null,
      playing: this.playing && cur !== null,
      positionMs: Math.round(this.positionAt(now)),
      at: now,
      seekSeq: this.seekSeq,
      volume: this.volume,
      muted: this.muted,
      next,
      crossfadeMs: this.settings.crossfadeMs,
    };
  }

  toPersisted(): PersistedSession {
    return {
      format: 1,
      savedAt: this.deps.now(),
      version: this.version,
      seq: this.seq,
      seekSeq: this.seekSeq,
      current: this.current,
      queue: [...this.queue],
      history: [...this.history],
      positionMs: Math.round(this.positionAt()),
      volume: this.volume,
      muted: this.muted,
      settings: cloneSettings(this.settings),
      outputId: this.outputId,
      loopCopies: [...this.loopCopies],
    };
  }

  /* --------------------------------------------------------------- Commandes */

  command(actor: Actor, cmd: SessionCommand): EngineResult {
    switch (cmd.type) {
      case 'play':
        return this.cmdPlay(actor);
      case 'pause':
        return this.cmdPause(actor);
      case 'toggle':
        return this.playing && this.current ? this.cmdPause(actor) : this.cmdPlay(actor);
      case 'next':
        return this.cmdNext(actor);
      case 'previous':
        return this.cmdPrevious(actor);
      case 'seek':
        return this.cmdSeek(actor, cmd.positionMs);
      case 'volume':
        return this.cmdVolume(actor, cmd.volume);
      case 'mute':
        return this.cmdMute(actor, cmd.muted);
      case 'enqueue':
        return this.cmdEnqueue(actor, cmd.trackIds, cmd.position, cmd.context ?? null);
      case 'playNow':
        return this.cmdPlayNow(actor, cmd.trackIds, cmd.startIndex ?? 0, cmd.context ?? null);
      case 'remove':
        return this.cmdRemove(actor, cmd.entryIds);
      case 'move':
        return this.cmdMove(actor, cmd.entryId, cmd.toIndex);
      case 'clear':
        return this.cmdClear(actor);
      case 'stop':
        return this.cmdStop(actor);
      case 'jump':
        return this.cmdJump(actor, cmd.entryId);
      case 'shuffleQueue':
        return this.cmdShuffle(actor);
      case 'settings':
        return this.cmdSettings(actor, cmd.patch);
      case 'output':
        return this.cmdOutput(actor, cmd.outputId);
      case 'voteSkip':
        return this.cmdVoteSkip(actor, cmd.vote);
      default: {
        const unknownCmd: { type?: unknown } = cmd;
        throw badRequest(`Commande inconnue : ${String(unknownCmd.type)}`);
      }
    }
  }

  private cmdPlay(actor: Actor): EngineResult {
    this.requireWho(actor, 'playback');
    return this.tx(() => {
      if (!this.current) {
        const entry = this.queue.shift() ?? this.refill();
        if (!entry) throw badRequest('Rien à lire : la file est vide.');
        this.setCurrent(entry);
        this.playing = true;
        this.resumeDeadline = null;
        this.emit('played', actor.profile, `${who(actor.profile)} a lancé la lecture`, { trackIds: [entry.track.id] });
        return;
      }
      const was = this.playing;
      this.playing = true;
      this.resumeDeadline = null;
      this.observed = null;
      this.markPlayback();
      this.touch();
      if (!was) this.emit('resumed', actor.profile, `${who(actor.profile)} a relancé la lecture`);
    });
  }

  private cmdPause(actor: Actor): EngineResult {
    this.requireWho(actor, 'playback');
    return this.tx(() => {
      const was = this.playing;
      this.playing = false;
      this.resumeDeadline = null;
      this.observed = null;
      this.markPlayback();
      this.touch();
      if (was && this.current) this.emit('paused', actor.profile, `${who(actor.profile)} a mis en pause`);
    });
  }

  private cmdNext(actor: Actor): EngineResult {
    this.requireWho(actor, 'playback');
    if (this.settings.voteSkip.enabled && !actor.isAdmin) throw forbidden(VOTE_SKIP_MESSAGE);
    const cur = this.current;
    if (!cur) throw badRequest('Rien à passer.');
    return this.tx(() => {
      this.emit('skipped', actor.profile, `${who(actor.profile)} a passé ${quote(cur.track.title)}`, {
        trackIds: [cur.track.id],
      });
      this.advance('skip');
    });
  }

  private cmdPrevious(actor: Actor): EngineResult {
    this.requireWho(actor, 'playback');
    return this.tx(() => {
      const cur = this.current;
      // tx() vient de ré-ancrer : anchorPos = position actuelle.
      if (cur && this.anchorPos > PREVIOUS_RESTART_MS) {
        this.restartCurrent(actor, cur);
        return;
      }
      const prev = this.history[0];
      if (!prev) {
        if (!cur) throw badRequest('Rien à rejouer.');
        this.restartCurrent(actor, cur);
        return;
      }
      this.history.shift();
      this.dropLoopCopyOf(prev.id);
      if (cur) this.queue.unshift(cur);
      this.setCurrent(prev);
      if (!cur) this.playing = true;
      this.emit('played', actor.profile, `${who(actor.profile)} a remis ${quote(prev.track.title)}`, {
        trackIds: [prev.track.id],
      });
    });
  }

  private restartCurrent(actor: Actor, cur: QueueEntry): void {
    this.seekTo(0);
    this.emit('seeked', actor.profile, `${who(actor.profile)} a repris ${quote(cur.track.title)} au début`, {
      trackIds: [cur.track.id],
    });
  }

  private cmdSeek(actor: Actor, positionMs: number): EngineResult {
    this.requireWho(actor, 'playback');
    const cur = this.current;
    if (!cur) throw badRequest('Rien en cours de lecture.');
    if (!Number.isFinite(positionMs)) throw badRequest('Position invalide.');
    return this.tx(() => {
      const dur = this.durationMs();
      const pos = Math.round(dur > 0 ? clamp(positionMs, 0, dur) : Math.max(0, positionMs));
      this.seekTo(pos);
      this.emit('seeked', actor.profile, `${who(actor.profile)} a déplacé la lecture à ${formatDuration(pos)}`, {
        trackIds: [cur.track.id],
      });
    });
  }

  private cmdVolume(actor: Actor, volume: number): EngineResult {
    this.requireWho(actor, 'playback');
    if (!Number.isFinite(volume)) throw badRequest('Volume invalide.');
    return this.tx(() => {
      this.volume = clamp(volume, 0, 1);
      this.touch();
    });
  }

  private cmdMute(actor: Actor, muted: boolean): EngineResult {
    this.requireWho(actor, 'playback');
    return this.tx(() => {
      this.muted = muted === true;
      this.touch();
    });
  }

  private cmdEnqueue(
    actor: Actor,
    trackIds: ID[],
    position: 'next' | 'last',
    context: QueueContext | null,
  ): EngineResult {
    this.requireWho(actor, 'enqueue');
    const tracks = this.resolveTracks(trackIds);
    // Si rien ne joue, la première entrée devient le morceau en cours (elle ne compte pas dans la file).
    this.requireRoom(tracks.length - (this.current ? 0 : 1));
    return this.tx(() => {
      const entries = tracks.map((t) => this.newEntry(t, actor.profile, 'user', context));
      if (position === 'next') {
        this.queue.unshift(...entries);
      } else if (this.settings.fairQueue) {
        for (const e of entries) this.insertFair(e);
      } else {
        this.queue.splice(this.lastUserIndex() + 1, 0, ...entries);
      }
      if (!this.current) {
        const first = this.queue.shift();
        if (first) {
          this.setCurrent(first);
          this.playing = true;
          this.resumeDeadline = null;
        }
      }
      const name = who(actor.profile);
      const single = entries.length === 1 ? entries[0]! : null;
      const text =
        position === 'next'
          ? single
            ? `${name} a mis ${quote(single.track.title)} juste après`
            : `${name} a mis ${titles(entries.length)} juste après`
          : single
            ? `${name} a ajouté ${quote(single.track.title)}`
            : `${name} a ajouté ${titles(entries.length)}`;
      this.emit('added', actor.profile, text, { trackIds: tracks.map((t) => t.id) });
      this.touch();
    });
  }

  private cmdPlayNow(actor: Actor, trackIds: ID[], startIndex: number, context: QueueContext | null): EngineResult {
    this.requireWho(actor, 'playNow');
    if (!Array.isArray(trackIds) || trackIds.length === 0) throw badRequest('Aucun morceau à lire.');
    const start = Number.isInteger(startIndex) ? startIndex : 0;
    if (start < 0 || start >= trackIds.length) throw badRequest('Index de départ invalide.');
    const tracks = this.resolveTracks(trackIds.slice(start));
    this.requireRoom(tracks.length - 1);
    return this.tx(() => {
      const [first, ...rest] = tracks.map((t) => this.newEntry(t, actor.profile, 'user', context));
      this.leaveCurrent('skip');
      this.queue.unshift(...rest);
      this.setCurrent(first!);
      this.playing = true;
      this.resumeDeadline = null;
      const name = who(actor.profile);
      const text =
        rest.length === 0
          ? `${name} a lancé ${quote(first!.track.title)}`
          : `${name} a lancé ${quote(first!.track.title)} et ${rest.length === 1 ? '1 autre morceau' : `${rest.length} autres morceaux`}`;
      this.emit('playNow', actor.profile, text, { trackIds: tracks.map((t) => t.id) });
    });
  }

  private cmdRemove(actor: Actor, entryIds: ID[]): EngineResult {
    if (!Array.isArray(entryIds) || entryIds.length === 0) throw badRequest('Aucun morceau à retirer.');
    const ids = new Set(entryIds);
    if (this.current && ids.has(this.current.id)) {
      throw badRequest('Le morceau en cours ne se retire pas : passe-le.');
    }
    const targets = this.queue.filter((e) => ids.has(e.id));
    if (targets.length === 0) throw notFound("Ces morceaux ne sont plus dans la file.");
    this.requireOwn(actor, 'remove', targets);
    return this.tx(() => {
      this.queue = this.queue.filter((e) => !ids.has(e.id));
      const name = who(actor.profile);
      const text =
        targets.length === 1
          ? `${name} a retiré ${quote(targets[0]!.track.title)}`
          : `${name} a retiré ${titles(targets.length)}`;
      this.emit('removed', actor.profile, text, { trackIds: targets.map((e) => e.track.id) });
      this.touch();
    });
  }

  private cmdMove(actor: Actor, entryId: ID, toIndex: number): EngineResult {
    const from = this.queue.findIndex((e) => e.id === entryId);
    if (from < 0) {
      if (this.current?.id === entryId) throw badRequest('Le morceau en cours ne se déplace pas.');
      throw notFound("Ce morceau n'est plus dans la file.");
    }
    const entry = this.queue[from]!;
    this.requireOwn(actor, 'reorder', [entry]);
    if (!Number.isFinite(toIndex)) throw badRequest('Position invalide.');
    const to = clamp(Math.trunc(toIndex), 0, this.queue.length - 1);
    return this.tx(() => {
      if (to === from) return;
      this.queue.splice(from, 1);
      this.queue.splice(to, 0, entry);
      this.emit('moved', actor.profile, `${who(actor.profile)} a déplacé ${quote(entry.track.title)}`, {
        trackIds: [entry.track.id],
      });
      this.touch();
    });
  }

  private cmdClear(actor: Actor): EngineResult {
    this.requireWho(actor, 'clear');
    return this.tx(() => {
      if (this.queue.length === 0) return;
      this.queue = [];
      this.emit('cleared', actor.profile, `${who(actor.profile)} a vidé la file`);
      this.touch();
    });
  }

  /**
   * « Mettre fin à la lecture » : plus de morceau en cours (→ historique, écoute comptée si méritée), la lecture auto
   * retirée de la file pour qu'elle ne relance rien, les ajouts des gens gardés. La libération de l'enceinte est faite
   * par le service (SessionService.command), qui la réactive à la prochaine lecture.
   */
  private cmdStop(actor: Actor): EngineResult {
    this.requireWho(actor, 'playback');
    return this.tx(() => {
      const autoplayed = this.queue.some((e) => e.origin === 'autoplay');
      if (!this.current && !this.playing && !autoplayed) return;
      this.leaveCurrent('stopped');
      this.queue = this.queue.filter((e) => e.origin !== 'autoplay');
      this.playing = false;
      this.resumeDeadline = null;
      this.anchorPos = 0;
      this.anchorAt = this.deps.now();
      this.observed = null;
      this.markEntry();
      this.touch();
      this.emit('stopped', actor.profile, `${who(actor.profile)} a mis fin à la lecture`);
    });
  }

  private cmdJump(actor: Actor, entryId: ID): EngineResult {
    this.requireWho(actor, 'playNow');
    const idx = this.queue.findIndex((e) => e.id === entryId);
    if (idx < 0) throw notFound("Ce morceau n'est plus dans la file.");
    return this.tx(() => {
      const [entry] = this.queue.splice(idx, 1);
      this.leaveCurrent('skip');
      this.setCurrent(entry!);
      this.playing = true;
      this.resumeDeadline = null;
      this.emit('playNow', actor.profile, `${who(actor.profile)} a lancé ${quote(entry!.track.title)}`, {
        trackIds: [entry!.track.id],
      });
    });
  }

  private cmdShuffle(actor: Actor): EngineResult {
    if (!(this.settings.permissions.reorder === 'everyone' || actor.isAdmin)) {
      throw forbidden('Seuls les admins peuvent mélanger la file.');
    }
    return this.tx(() => {
      const user = this.queue.filter((e) => e.origin === 'user');
      const auto = this.queue.filter((e) => e.origin !== 'user');
      if (user.length < 2) return;
      for (let i = user.length - 1; i > 0; i--) {
        const j = Math.floor(clamp(this.deps.random(), 0, 0.999999999) * (i + 1));
        [user[i], user[j]] = [user[j]!, user[i]!];
      }
      this.queue = [...user, ...auto];
      this.emit('moved', actor.profile, `${who(actor.profile)} a mélangé la file`);
      this.touch();
    });
  }

  private cmdSettings(actor: Actor, patch: SessionSettingsPatch): EngineResult {
    if (!patch || typeof patch !== 'object') throw badRequest('Réglages invalides.');
    const touchesPlayback =
      patch.repeat !== undefined ||
      patch.autoplay !== undefined ||
      patch.fairQueue !== undefined ||
      patch.crossfadeMs !== undefined;
    if (touchesPlayback) this.requireWho(actor, 'playback');
    if ((patch.permissions !== undefined || patch.voteSkip !== undefined) && !actor.isAdmin) {
      throw adminRequired('Réservé aux admins : permissions et vote pour passer.');
    }
    const next = normalizeSettings({
      ...this.settings,
      ...('repeat' in patch && patch.repeat !== undefined ? { repeat: patch.repeat } : {}),
      ...(patch.autoplay !== undefined ? { autoplay: patch.autoplay } : {}),
      ...(patch.fairQueue !== undefined ? { fairQueue: patch.fairQueue } : {}),
      ...(patch.crossfadeMs !== undefined ? { crossfadeMs: patch.crossfadeMs } : {}),
      permissions: { ...this.settings.permissions, ...(patch.permissions ?? {}) },
      voteSkip: { ...this.settings.voteSkip, ...(patch.voteSkip ?? {}) },
    });
    if (patch.repeat !== undefined && next.repeat !== patch.repeat) throw badRequest('Mode de répétition invalide.');
    return this.tx(() => {
      const prev = this.settings;
      const name = who(actor.profile);
      const say = (text: string) => this.emit('settings', actor.profile, text);
      if (next.repeat !== prev.repeat) {
        say(
          next.repeat === 'all'
            ? `${name} a activé la répétition de la file`
            : next.repeat === 'one'
              ? `${name} a activé la répétition du morceau`
              : `${name} a désactivé la répétition`,
        );
      }
      if (next.autoplay !== prev.autoplay) {
        say(`${name} a ${next.autoplay ? 'activé' : 'désactivé'} la lecture automatique`);
      }
      if (next.fairQueue !== prev.fairQueue) {
        say(`${name} a ${next.fairQueue ? 'activé' : 'désactivé'} la file équitable`);
      }
      if (next.crossfadeMs !== prev.crossfadeMs) {
        say(
          next.crossfadeMs > 0
            ? `${name} a réglé le fondu enchaîné à ${(next.crossfadeMs / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} s`
            : `${name} a désactivé le fondu enchaîné`,
        );
      }
      const permsChanged = (Object.keys(next.permissions) as Array<keyof SessionPermissions>).some(
        (k) => next.permissions[k] !== prev.permissions[k],
      );
      if (permsChanged) say(`${name} a modifié les permissions du Salon`);
      if (next.voteSkip.enabled !== prev.voteSkip.enabled) {
        say(`${name} a ${next.voteSkip.enabled ? 'activé' : 'désactivé'} le vote pour passer`);
      } else if (next.voteSkip.threshold !== prev.voteSkip.threshold) {
        say(`${name} a réglé le vote pour passer à ${Math.round(next.voteSkip.threshold * 100)} %`);
      }
      if (next.voteSkip.enabled !== prev.voteSkip.enabled) this.skipVotes = [];
      if (prev.repeat === 'all' && next.repeat !== 'all' && this.loopCopies.size > 0) {
        // Fin de la répétition de la file : les morceaux déjà joués qui y avaient été remis en sortent.
        const copies = new Set(this.loopCopies.keys());
        this.queue = this.queue.filter((e) => !copies.has(e.id));
        this.loopCopies.clear();
      }
      this.settings = next;
      this.touch();
    });
  }

  private cmdOutput(actor: Actor, outputId: ID | null): EngineResult {
    this.requireWho(actor, 'output');
    let name: string | null = null;
    if (outputId !== null) {
      if (typeof outputId !== 'string' || !outputId) throw badRequest('Sortie invalide.');
      name = this.deps.outputName(outputId);
      if (name === null) throw notFound('Sortie inconnue.');
    }
    return this.tx(() => {
      if (outputId === this.outputId) {
        this.touch(); // resynchronisation demandée
        return;
      }
      const from = this.outputId;
      this.outputId = outputId;
      this.outputState = outputId ? 'connecting' : 'none';
      this.observed = null;
      this.outputFault = null;
      this.resumeDeadline = null;
      this.consecutiveErrors = 0;
      if (!outputId) this.playing = false;
      this.markEntry();
      this.fx!.output = { from, to: outputId };
      this.emit(
        'output',
        actor.profile,
        outputId
          ? `${who(actor.profile)} a basculé la lecture sur ${quote(name ?? outputId)}`
          : `${who(actor.profile)} a coupé la sortie du Salon`,
      );
      this.touch();
    });
  }

  private cmdVoteSkip(actor: Actor, vote: boolean): EngineResult {
    if (!this.settings.voteSkip.enabled) throw badRequest("Le vote pour passer n'est pas activé.");
    const profile = actor.profile;
    if (!profile) throw forbidden('Choisis un profil pour voter.');
    const cur = this.current;
    if (!cur) throw badRequest('Rien à passer.');
    return this.tx(() => {
      if (!vote) {
        if (!this.skipVotes.includes(profile.id)) return;
        this.skipVotes = this.skipVotes.filter((id) => id !== profile.id);
        this.touch();
        return;
      }
      if (this.skipVotes.includes(profile.id)) return;
      this.skipVotes = [...this.skipVotes, profile.id];
      const needed = this.skipVotesNeeded();
      const count = this.skipVotes.length;
      if (count >= needed) {
        const total = Math.max(this.audience.length, count);
        this.emit('skipped', null, `${quote(cur.track.title)} passé par vote (${count}/${total})`, {
          trackIds: [cur.track.id],
        });
        this.advance('vote');
      } else {
        this.emit('vote', profile, `${who(profile)} vote pour passer (${count}/${needed})`, {
          trackIds: [cur.track.id],
        });
      }
      this.touch();
    });
  }

  /* -------------------------------------------------------------- Réactions */

  react(actor: Actor, emoji: string): EngineResult {
    if (typeof emoji !== 'string' || emoji.length === 0 || /\s/u.test(emoji) || [...emoji].length > REACTION_MAX_CHARS) {
      throw badRequest('Réaction invalide.');
    }
    const key = actor.clientId ?? `profile:${actor.profile?.id ?? 'anonyme'}`;
    const now = this.deps.now();
    const last = this.lastReaction.get(key);
    if (last !== undefined && now - last < REACTION_INTERVAL_MS) return noChange();
    this.lastReaction.set(key, now);
    return this.tx(() => {
      this.emit('reaction', actor.profile, `${who(actor.profile)} a réagi ${emoji}`, { emoji });
      this.fx!.reaction = { emoji, profile: actor.profile, at: now };
    });
  }

  /** Oublie l'anti-spam d'une connexion fermée. */
  forgetClient(clientId: string): void {
    this.lastReaction.delete(clientId);
  }

  /* ----------------------------------------------------- Présence / auditoire */

  presence(type: 'joined' | 'left', profile: ProfileRef): EngineResult {
    return this.tx(() => {
      this.emit(type, profile, type === 'joined' ? `${profile.name} a rejoint le Salon` : `${profile.name} a quitté le Salon`);
    });
  }

  /** Profils distincts connectés (pour le seuil du vote). */
  setAudience(profileIds: string[]): EngineResult {
    const next = unique(profileIds).sort();
    if (next.length === this.audience.length && next.every((id, i) => id === this.audience[i])) return noChange();
    return this.tx(() => {
      this.audience = next;
      this.fx!.view = true;
    });
  }

  /** Changement purement visible (auditeurs…) : nouvelle version sans resynchroniser la sortie. */
  viewChanged(): EngineResult {
    return this.tx(() => {
      this.fx!.view = true;
    });
  }

  /** Diffusion périodique : nouvelle version si la position a été recalée en silence depuis la dernière. */
  heartbeat(): EngineResult {
    if (!this.silentPosition) return noChange();
    return this.tx(() => {
      this.fx!.view = true;
    });
  }

  /* --------------------------------------------------------------- Sorties */

  /** État de connexion de la sortie active (remonté par les pilotes). */
  setOutputState(state: OutputState, opts: { silent?: boolean; resume?: boolean } = {}): EngineResult {
    const target: OutputState = this.outputId === null ? 'none' : state;
    if (target === this.outputState) {
      if (state === 'ready' || this.outputFault === null) return noChange();
      return this.tx(() => {
        this.outputFault = null;
        this.fx!.view = true;
      });
    }
    return this.tx(() => {
      if (state !== 'ready') this.outputFault = null;
      const prev = this.outputState;
      const now = this.deps.now();
      const name = (this.outputId && this.deps.outputName(this.outputId)) || 'Enceinte';
      this.outputState = target;
      this.observed = null;
      if (target === 'offline') {
        if (prev !== 'offline') {
          if (this.playing && this.current) {
            this.playing = false;
            this.resumeDeadline = opts.resume === false ? null : now + OUTPUT_RESUME_WINDOW_MS;
          }
          if (!opts.silent) this.emit('outputLost', null, `L'enceinte ${quote(name)} est déconnectée`);
        }
      } else if (target === 'busy') {
        this.playing = false;
        this.resumeDeadline = null;
        if (!opts.silent) this.emit('outputLost', null, `L'enceinte ${quote(name)} est utilisée par une autre appli`);
      } else if (target === 'ready') {
        if (prev === 'offline' || (prev === 'connecting' && this.resumeDeadline !== null)) {
          if (this.resumeDeadline !== null && now <= this.resumeDeadline && this.current) this.playing = true;
          if (!opts.silent) this.emit('outputBack', null, `L'enceinte ${quote(name)} est de retour`);
        }
        this.resumeDeadline = null;
      }
      this.markPlayback();
      this.touch();
    });
  }

  /** Lecture mise en pause / relancée depuis l'enceinte elle-même (bouton, appli Google Home). */
  outputRemote(action: 'pause' | 'play'): EngineResult {
    const name = (this.outputId && this.deps.outputName(this.outputId)) || 'Enceinte';
    if (action === 'pause' && (!this.playing || !this.current)) return noChange();
    if (action === 'play' && (this.playing || !this.current)) return noChange();
    return this.tx(() => {
      this.playing = action === 'play';
      this.resumeDeadline = null;
      this.observed = null;
      this.markPlayback();
      this.emit(
        action === 'play' ? 'resumed' : 'paused',
        null,
        action === 'play'
          ? `La lecture a repris depuis l'enceinte ${quote(name)}`
          : `La lecture a été mise en pause depuis l'enceinte ${quote(name)}`,
      );
      this.touch();
    });
  }

  /** Volume réel remonté par l'appareil (Cast) : adopté par le Salon. */
  outputVolume(volume: number, muted: boolean): EngineResult {
    if (!Number.isFinite(volume)) return noChange();
    const v = clamp(volume, 0, 1);
    if (Math.abs(v - this.volume) <= 0.005 && muted === this.muted) return noChange();
    return this.tx(() => {
      this.volume = v;
      this.muted = muted === true;
      this.touch();
    });
  }

  /** output.status : statut observé, position réelle, durée. Les rapports périmés sont ignorés. */
  outputStatus(report: OutputReportInput): EngineResult {
    const curId = this.current?.id ?? null;
    if (!curId || report.entryId !== curId) return noChange();
    if (!Number.isFinite(report.seq) || report.seq < this.statusSeqMin) return noChange();
    if (this.outputState !== 'ready') return noChange();
    return this.tx(() => {
      const before = this.status();
      const beforeError = this.observed?.error ?? null;
      const beforeDuration = this.durationMs();
      this.observed = {
        status: report.state,
        error: report.state === 'error' ? (report.error ?? 'Erreur de lecture.') : null,
        durationMs: Number.isFinite(report.durationMs) && report.durationMs > 0 ? Math.round(report.durationMs) : 0,
      };
      if (report.state === 'playing') this.consecutiveErrors = 0;
      const dur = this.durationMs();
      const pos = Number.isFinite(report.positionMs) ? Math.max(0, report.positionMs) : this.anchorPos;
      this.anchorPos = Math.round(dur > 0 ? Math.min(pos, dur) : pos);
      this.anchorAt = this.deps.now();
      // Morceau illisible (format non pris en charge par la sortie…) : le service passera au suivant après un délai.
      // Panne de la sortie elle-même (enceinte déconnectée, lecteur absent) : pause, on ne passe rien.
      if (report.state === 'error' && report.errorKind === 'output') {
        if (this.playing) {
          this.playing = false;
          this.resumeDeadline = null;
          this.markPlayback();
        }
        const fault = report.error ?? 'Sortie en panne.';
        if (this.outputFault !== fault) {
          this.outputFault = fault;
          this.fx!.view = true;
        }
      } else {
        if (this.outputFault !== null && report.state !== 'error') {
          this.outputFault = null;
          this.fx!.view = true;
        }
        if (this.status() === 'error' && before !== 'error') this.fx!.errorSkip = { entryId: curId };
      }
      if (before !== this.status() || beforeError !== this.observed.error || beforeDuration !== dur) {
        this.fx!.view = true;
      } else {
        this.silentPosition = true;
      }
    });
  }

  /**
   * Suite d'une erreur signalée par la sortie (après ERROR_SKIP_DELAY_MS) : si le morceau `entryId` est toujours en
   * cours et toujours en erreur, il est passé ; après MAX_CONSECUTIVE_ERRORS erreurs d'affilée, mise en pause.
   */
  skipUnplayable(entryId: string): EngineResult {
    const cur = this.current;
    if (!cur || cur.id !== entryId || this.status() !== 'error') return noChange();
    return this.tx(() => {
      this.consecutiveErrors++;
      if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        this.consecutiveErrors = 0;
        this.playing = false;
        this.resumeDeadline = null;
        this.markPlayback();
        this.emit('paused', null, `Lecture mise en pause : ${MAX_CONSECUTIVE_ERRORS} morceaux illisibles d'affilée`, {
          trackIds: [cur.track.id],
        });
        this.touch();
        return;
      }
      this.emit('skipped', null, `${quote(cur.track.title)} illisible, passé`, { trackIds: [cur.track.id] });
      this.advance('error');
    });
  }

  /** output.ended : fin naturelle du morceau `entryId`. */
  outputEnded(report: OutputEndedInput): EngineResult {
    const cur = this.current;
    if (!cur || report.entryId !== cur.id) return noChange();
    if (!Number.isFinite(report.seq) || report.seq < this.endedSeqMin) return noChange();
    return this.tx(() => {
      if (this.settings.repeat === 'one') {
        this.recordPlay(cur);
        this.seekTo(0);
        this.skipVotes = [];
        return;
      }
      const head = this.queue[0];
      if (report.startedNext && head && head.id === report.startedNext) {
        // La sortie a déjà enchaîné sur le morceau préchargé : avancer sans recharger.
        this.leaveCurrent('ended');
        // Retrait par identifiant : leaveCurrent() a pu remettre une copie en file (répétition de la file).
        const i = this.queue.findIndex((e) => e.id === head.id);
        if (i >= 0) this.queue.splice(i, 1);
        this.setCurrent(head);
        return;
      }
      this.advance('ended');
    });
  }

  /** Pistes disparues de la bibliothèque : retirées de la file (et de l'historique) ; le morceau en cours est passé. */
  tracksRemoved(trackIds: string[]): EngineResult {
    const gone = new Set(trackIds);
    const hit = (e: QueueEntry) => gone.has(e.track.id);
    const inQueue = this.queue.filter(hit);
    const curHit = this.current !== null && hit(this.current);
    if (inQueue.length === 0 && !curHit && !this.history.some(hit)) return noChange();
    return this.tx(() => {
      this.queue = this.queue.filter((e) => !hit(e));
      this.history = this.history.filter((e) => !hit(e));
      if (curHit && this.current) {
        const { title, id } = this.current.track;
        this.advance('removed');
        this.emit('removed', null, `${quote(title)} a disparu de la bibliothèque`, { trackIds: [id] });
      }
      if (inQueue.length > 0) {
        this.emit(
          'removed',
          null,
          inQueue.length === 1
            ? `${quote(inQueue[0]!.track.title)} a été retiré de la file (supprimé de la bibliothèque)`
            : `${titles(inQueue.length)} ont été retirés de la file (supprimés de la bibliothèque)`,
          { trackIds: inQueue.map((e) => e.track.id) },
        );
      }
      this.touch();
    });
  }

  /** Recharge les métadonnées des pistes en file (au démarrage) ; les pistes introuvables sont conservées. */
  refreshTracks(): EngineResult {
    const all = [this.current, ...this.queue, ...this.history].filter((e): e is QueueEntry => e !== null);
    if (all.length === 0) return noChange();
    let fresh: Track[];
    try {
      fresh = this.deps.getTracks(unique(all.map((e) => e.track.id)));
    } catch {
      return noChange();
    }
    if (fresh.length === 0) return noChange();
    const byId = new Map(fresh.map((t) => [t.id, t] as const));
    const upd = (e: QueueEntry): QueueEntry => {
      const t = byId.get(e.track.id);
      return t ? { ...e, track: t } : e;
    };
    return this.tx(() => {
      if (this.current) this.current = upd(this.current);
      this.queue = this.queue.map(upd);
      this.history = this.history.map(upd);
      this.touch();
    });
  }

  /* ------------------------------------------------------------ Mécanique */

  private tx(fn: () => void): EngineResult {
    if (this.fx) throw new Error('SessionEngine : transaction imbriquée');
    const backup = this.capture();
    const fx: Fx = {
      dirty: false,
      view: false,
      resetStatus: false,
      resetEnded: false,
      output: null,
      events: [],
      plays: [],
      reaction: null,
      errorSkip: null,
    };
    this.fx = fx;
    try {
      this.reanchor();
      fn();
    } catch (err) {
      this.restoreCapture(backup);
      throw err;
    } finally {
      this.fx = null;
    }
    if (this.loopCopies.size > 0) {
      // Copies jouées, retirées ou vidées : on ne garde que celles encore en file.
      const queued = new Set(this.queue.map((e) => e.id));
      for (const id of [...this.loopCopies.keys()]) if (!queued.has(id)) this.loopCopies.delete(id);
    }
    if (fx.dirty) {
      this.version++;
      this.seq++;
      if (fx.resetStatus || fx.resetEnded) this.statusSeqMin = this.seq;
      if (fx.resetEnded) this.endedSeqMin = this.seq;
      this.silentPosition = false;
    } else if (fx.view) {
      this.version++;
      this.silentPosition = false;
    }
    return {
      changed: fx.dirty || fx.view,
      sync: fx.dirty,
      output: fx.output,
      events: fx.events,
      plays: fx.plays,
      reaction: fx.reaction,
      errorSkip: fx.errorSkip,
    };
  }

  private capture() {
    return {
      current: this.current,
      queue: [...this.queue],
      history: [...this.history],
      playing: this.playing,
      anchorPos: this.anchorPos,
      anchorAt: this.anchorAt,
      seekSeq: this.seekSeq,
      volume: this.volume,
      muted: this.muted,
      outputId: this.outputId,
      outputState: this.outputState,
      settings: this.settings,
      skipVotes: [...this.skipVotes],
      audience: [...this.audience],
      observed: this.observed,
      resumeDeadline: this.resumeDeadline,
      events: this.eventLog,
      loopCopies: new Map(this.loopCopies),
      consecutiveErrors: this.consecutiveErrors,
    };
  }

  private restoreCapture(b: ReturnType<SessionEngine['capture']>): void {
    this.current = b.current;
    this.queue = b.queue;
    this.history = b.history;
    this.playing = b.playing;
    this.anchorPos = b.anchorPos;
    this.anchorAt = b.anchorAt;
    this.seekSeq = b.seekSeq;
    this.volume = b.volume;
    this.muted = b.muted;
    this.outputId = b.outputId;
    this.outputState = b.outputState;
    this.settings = b.settings;
    this.skipVotes = b.skipVotes;
    this.audience = b.audience;
    this.observed = b.observed;
    this.resumeDeadline = b.resumeDeadline;
    this.eventLog = b.events;
    this.loopCopies = b.loopCopies;
    this.consecutiveErrors = b.consecutiveErrors;
  }

  private touch(): void {
    this.fx!.dirty = true;
  }

  /** Lecture/pause changée : les rapports de statut antérieurs sont périmés. */
  private markPlayback(): void {
    this.fx!.resetStatus = true;
  }

  /** Morceau changé ou repositionné : rapports de statut ET de fin antérieurs périmés. */
  private markEntry(): void {
    this.fx!.resetStatus = true;
    this.fx!.resetEnded = true;
  }

  private reanchor(): void {
    const now = this.deps.now();
    this.anchorPos = this.positionAt(now);
    this.anchorAt = now;
  }

  private emit(type: SessionEventType, actor: ProfileRef | null, text: string, extra: { trackIds?: ID[]; emoji?: string } = {}): void {
    const ev: SessionEvent = { id: this.deps.newId(), at: this.deps.now(), type, actor, text };
    if (extra.trackIds && extra.trackIds.length > 0) ev.trackIds = extra.trackIds;
    if (extra.emoji !== undefined) ev.emoji = extra.emoji;
    this.eventLog = [...this.eventLog, ev].slice(-EVENTS_LIMIT);
    this.fx!.events.push(ev);
  }

  private requireWho(actor: Actor, perm: Exclude<keyof SessionPermissions, 'reorder' | 'remove'>): void {
    if (this.settings.permissions[perm] === 'admins' && !actor.isAdmin) throw forbidden(PERMISSION_MESSAGES[perm]);
  }

  private requireOwn(actor: Actor, perm: 'reorder' | 'remove', entries: QueueEntry[]): void {
    const rule = this.settings.permissions[perm];
    if (actor.isAdmin || rule === 'everyone') return;
    if (rule === 'admins') throw forbidden(PERMISSION_MESSAGES[perm]);
    const pid = actor.profile?.id ?? null;
    for (const e of entries) {
      const own = e.origin === 'autoplay' || (pid !== null && e.addedBy?.id === pid);
      if (!own) throw forbidden(OWN_MESSAGES[perm]);
    }
  }

  /** La file à venir ne dépasse jamais MAX_QUEUE_LENGTH entrées. */
  private requireRoom(added: number): void {
    if (added <= 0 || this.queue.length + added <= MAX_QUEUE_LENGTH) return;
    const max = MAX_QUEUE_LENGTH.toLocaleString('fr-FR');
    const room = Math.max(0, MAX_QUEUE_LENGTH - this.queue.length);
    throw badRequest(
      room === 0
        ? `La file est pleine (${max} morceaux au maximum).`
        : `La file est presque pleine : encore ${room.toLocaleString('fr-FR')} ${room > 1 ? 'morceaux possibles' : 'morceau possible'} (${max} au maximum).`,
    );
  }

  private resolveTracks(trackIds: ID[]): Track[] {
    if (!Array.isArray(trackIds) || trackIds.length === 0) throw badRequest('Aucun morceau indiqué.');
    if (trackIds.length > MAX_TRACKS_PER_COMMAND) {
      throw badRequest(`Trop de morceaux d'un coup (${MAX_TRACKS_PER_COMMAND} au maximum).`);
    }
    const tracks = this.deps.getTracks(trackIds);
    if (tracks.length === 0) throw notFound(trackIds.length === 1 ? 'Titre introuvable.' : 'Titres introuvables.');
    return tracks;
  }

  private newEntry(track: Track, addedBy: ProfileRef | null, origin: 'user' | 'autoplay', context: QueueContext | null): QueueEntry {
    return { id: this.deps.newId(), track, addedBy, addedAt: this.deps.now(), origin, context };
  }

  /** Index de la dernière entrée ajoutée par quelqu'un (les entrées de lecture automatique restent derrière). */
  private lastUserIndex(): number {
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.origin === 'user') return i;
    return -1;
  }

  /**
   * File équitable : le tour d'une entrée = son rang parmi les entrées du même contributeur, le morceau en cours
   * comptant comme le 1er tour de celui qui l'a ajouté. Une entrée au tour k s'insère juste après la dernière
   * entrée utilisateur de tour ≤ k (en tête de file s'il n'y en a pas).
   */
  private insertFair(entry: QueueEntry): void {
    const keyOf = (e: QueueEntry) => e.addedBy?.id ?? '';
    const key = keyOf(entry);
    const counts = new Map<string, number>();
    if (this.current && this.current.origin === 'user') counts.set(keyOf(this.current), 1);
    let k = (counts.get(key) ?? 0) + 1;
    for (const e of this.queue) if (e.origin === 'user' && keyOf(e) === key) k++;
    let insertAt = 0;
    this.queue.forEach((e, i) => {
      if (e.origin !== 'user') return;
      const turn = (counts.get(keyOf(e)) ?? 0) + 1;
      counts.set(keyOf(e), turn);
      if (turn <= k) insertAt = i + 1;
    });
    this.queue.splice(insertAt, 0, entry);
  }

  private setCurrent(entry: QueueEntry): void {
    this.current = entry;
    this.anchorPos = 0;
    this.anchorAt = this.deps.now();
    this.skipVotes = [];
    this.observed = null;
    this.markEntry();
    this.touch();
  }

  private seekTo(pos: number): void {
    this.anchorPos = pos;
    this.anchorAt = this.deps.now();
    this.seekSeq++;
    this.observed = null;
    this.markEntry();
    this.touch();
  }

  private pushHistory(entry: QueueEntry): void {
    this.history = [entry, ...this.history].slice(0, HISTORY_LIMIT);
  }

  private listenedEnough(): boolean {
    const pos = this.anchorPos;
    const dur = this.durationMs();
    return pos >= PLAY_MIN_MS || (dur > 0 && pos >= dur / 2);
  }

  private recordPlay(entry: QueueEntry): void {
    this.fx!.plays.push({ trackId: entry.track.id, profileId: entry.addedBy?.id ?? null, context: entry.context });
  }

  /**
   * Le morceau en cours quitte la scène (→ historique, écoute comptée si méritée). En répétition de la file, un
   * morceau terminé ou passé est remis (copie, nouvel identifiant) en fin de partie utilisateur de la file : la boucle
   * est exactement « la file », quelle que soit sa longueur (l'historique, lui, est tronqué à 50).
   */
  private leaveCurrent(reason: LeaveReason): void {
    const old = this.current;
    if (!old) return;
    if (reason === 'ended') this.recordPlay(old);
    else if (reason !== 'removed' && reason !== 'error' && this.listenedEnough()) this.recordPlay(old);
    if (reason !== 'removed') this.pushHistory(old);
    if (this.settings.repeat === 'all' && (reason === 'ended' || reason === 'skip' || reason === 'vote')) {
      const copy: QueueEntry = { ...old, id: this.deps.newId(), addedAt: this.deps.now() };
      this.queue.splice(this.lastUserIndex() + 1, 0, copy);
      this.loopCopies.set(copy.id, old.id);
    }
    this.current = null;
    this.skipVotes = [];
    this.touch();
  }

  /** « Précédent » en répétition de la file : la copie remise en file pour ce morceau n'a plus lieu d'être. */
  private dropLoopCopyOf(sourceId: string): void {
    for (const [copyId, src] of this.loopCopies) {
      if (src !== sourceId) continue;
      this.loopCopies.delete(copyId);
      const i = this.queue.findIndex((e) => e.id === copyId);
      if (i >= 0) this.queue.splice(i, 1);
      return;
    }
  }

  /** Passe au morceau suivant (file — qui boucle en répétition —, puis lecture automatique, sinon arrêt). */
  private advance(reason: LeaveReason): void {
    this.leaveCurrent(reason);
    const next = this.queue.shift() ?? this.refill();
    if (next) {
      this.setCurrent(next);
      return;
    }
    this.playing = false;
    this.anchorPos = 0;
    this.anchorAt = this.deps.now();
    this.observed = null;
    this.markEntry();
    this.touch();
  }

  /** File vide : lecture automatique (la répétition de la file, elle, remet les morceaux en file en les quittant). */
  private refill(): QueueEntry | null {
    if (this.settings.autoplay) {
      const seedTrackIds = unique(this.history.slice(0, AUTOPLAY_SEEDS).map((e) => e.track.id));
      const excludeIds = unique([
        ...this.history.slice(0, HISTORY_LIMIT).map((e) => e.track.id),
        ...this.queue.map((e) => e.track.id),
        ...(this.current ? [this.current.track.id] : []),
      ]);
      let picked: Track[] = [];
      try {
        picked = this.deps.pickAutoplay({ seedTrackIds, excludeIds, count: AUTOPLAY_COUNT });
      } catch {
        picked = [];
      }
      if (picked.length > 0) {
        this.queue.push(...picked.map((t) => this.newEntry(t, null, 'autoplay', null)));
        return this.queue.shift() ?? null;
      }
    }
    return null;
  }

  private restore(p: PersistedSession): void {
    this.version = Math.max(0, Math.trunc(finite(p.version, 0)));
    this.seq = Math.max(0, Math.trunc(finite(p.seq, 0)));
    this.seekSeq = Math.max(0, Math.trunc(finite(p.seekSeq, 0)));
    this.current = isEntry(p.current) ? p.current : null;
    this.queue = Array.isArray(p.queue) ? p.queue.filter(isEntry).slice(0, MAX_QUEUE_LENGTH) : [];
    this.history = Array.isArray(p.history) ? p.history.filter(isEntry).slice(0, HISTORY_LIMIT) : [];
    const queued = new Set(this.queue.map((e) => e.id));
    for (const pair of Array.isArray(p.loopCopies) ? p.loopCopies : []) {
      if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && queued.has(pair[0])) {
        this.loopCopies.set(pair[0], pair[1]);
      }
    }
    this.anchorPos = this.current ? Math.max(0, finite(p.positionMs, 0)) : 0;
    this.anchorAt = this.deps.now();
    this.volume = clamp(finite(p.volume, 1), 0, 1);
    this.muted = p.muted === true;
    this.settings = normalizeSettings(p.settings);
    this.outputId = typeof p.outputId === 'string' && p.outputId ? p.outputId : null;
    this.outputState = this.outputId ? 'connecting' : 'none';
    // Reprise TOUJOURS en pause après un redémarrage.
    this.playing = false;
    this.statusSeqMin = this.seq;
    this.endedSeqMin = this.seq;
  }
}
