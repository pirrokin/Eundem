/**
 * Moteur de lecture : deux <audio crossOrigin="anonymous"> (l'un joue, l'autre précharge le suivant) pour enchaîner
 * sans blanc, fondu enchaîné optionnel, graphe Web Audio facultatif (gains par lecteur → analyseur → volume général),
 * périphérique de sortie (setSinkId, sur les éléments et sur l'AudioContext).
 * Utilisé deux fois, en instances séparées : l'écoute perso (Web Audio + analyseur pour les mods) et le Mode Enceinte.
 * Le moteur ne connaît pas de file : son propriétaire charge, précharge et réagit aux événements.
 */
import type { PlaybackStatus } from '@eundem/shared';

export interface EngineItem {
  /** Identifiant choisi par le propriétaire (uid d'entrée de file perso, entryId du Salon…). */
  id: string;
  url: string;
  /** Durée annoncée par le serveur (repli tant que les métadonnées ne sont pas lues). */
  durationMs?: number;
}

export type EngineErrorKind = 'not-found' | 'network' | 'decode' | 'unsupported' | 'blocked' | 'unknown';

export interface EngineError {
  itemId: string;
  kind: EngineErrorKind;
  message: string;
}

export interface EngineSnapshot {
  status: PlaybackStatus;
  itemId: string | null;
  preloadedId: string | null;
  positionMs: number;
  durationMs: number;
  volume: number;
  muted: boolean;
  sinkId: string;
  error: EngineError | null;
}

export type EngineEvent =
  | { type: 'state'; snapshot: EngineSnapshot }
  | { type: 'time'; positionMs: number; durationMs: number }
  /** Fin naturelle de `itemId` ; `startedNext` = élément préchargé qui a pris le relais (sans recharger). */
  | { type: 'ended'; itemId: string; startedNext: string | null }
  | { type: 'error'; error: EngineError };

export interface EngineOptions {
  /** Graphe Web Audio (analyseur, fondus précis même onglet en arrière-plan). */
  webAudio: boolean;
  label: string;
}

interface Slot {
  el: HTMLAudioElement;
  item: EngineItem | null;
  /** Niveau de fondu 0..1 (volume général appliqué en plus). */
  level: number;
  gain: GainNode | null;
}

type SinkCapable = { setSinkId?: (id: string) => Promise<void> };

const ERROR_MESSAGES: Record<EngineErrorKind, string> = {
  'not-found': 'Fichier introuvable sur le serveur.',
  network: 'Connexion au serveur interrompue pendant la lecture.',
  decode: 'Fichier audio illisible.',
  unsupported: 'Format audio non pris en charge.',
  blocked: 'Lecture bloquée par le navigateur : appuie sur Lecture.',
  unknown: 'Lecture impossible.',
};

/** Courbe perceptive : le curseur 0..1 est élevé au carré. */
export function perceptualGain(v: number): number {
  const x = Math.min(1, Math.max(0, v));
  return x * x;
}

export class AudioEngine {
  private readonly slots: [Slot, Slot];
  private activeIdx = 0;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private analyser: AnalyserNode | null = null;
  private graphFailed = false;
  private status: PlaybackStatus = 'idle';
  private error: EngineError | null = null;
  private volume = 1;
  private muted = false;
  private sinkId = '';
  private crossfadeMs = 0;
  private fadingOut: Slot | null = null;
  /**
   * Préchargement demandé pendant un fondu enchaîné (le lecteur de réserve est encore celui qui s'éteint) :
   * appliqué à la fin du fondu. `undefined` = rien en attente ; `null` = oublier le préchargement.
   */
  private pendingPreload: EngineItem | null | undefined = undefined;
  private fadeTimers: Array<ReturnType<typeof setTimeout> | ReturnType<typeof setInterval>> = [];
  private pendingSeekMs: number | null = null;
  private wantPlay = false;
  private readonly listeners = new Set<(e: EngineEvent) => void>();

  constructor(private readonly opts: EngineOptions) {
    this.slots = [this.makeSlot(), this.makeSlot()];
  }

  /* --------------------------------------------------------------- API */

  on(cb: (e: EngineEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  snapshot(): EngineSnapshot {
    const a = this.active;
    return {
      status: this.status,
      itemId: a.item?.id ?? null,
      preloadedId: this.preloadedItem?.id ?? null,
      positionMs: this.positionMs(),
      durationMs: this.durationMs(),
      volume: this.volume,
      muted: this.muted,
      sinkId: this.sinkId,
      error: this.error,
    };
  }

  get currentItem(): EngineItem | null {
    return this.active.item;
  }

  /** Élément préchargé (pendant un fondu : celui qui sera préchargé à la fin du fondu). */
  get preloadedItem(): EngineItem | null {
    if (this.fadingOut && this.fadingOut === this.standby) return this.pendingPreload ?? null;
    return this.standby.item;
  }

  get isPlaying(): boolean {
    return this.wantPlay && !this.active.el.paused;
  }

  get wantsToPlay(): boolean {
    return this.wantPlay;
  }

  positionMs(): number {
    const a = this.active;
    if (!a.item) return 0;
    if (this.pendingSeekMs !== null) return this.pendingSeekMs;
    return Math.max(0, Math.round(a.el.currentTime * 1000));
  }

  durationMs(): number {
    const a = this.active;
    if (!a.item) return 0;
    const d = a.el.duration;
    return Number.isFinite(d) && d > 0 ? Math.round(d * 1000) : (a.item.durationMs ?? 0);
  }

  /** Charge un élément (réutilise le préchargement s'il correspond) et le joue si `autoplay`. */
  async load(item: EngineItem, opts: { positionMs?: number; autoplay?: boolean } = {}): Promise<void> {
    const autoplay = opts.autoplay ?? true;
    const pos = Math.max(0, Math.round(opts.positionMs ?? 0));
    this.cancelFade();
    this.error = null;
    const st = this.standby;
    if (st.item && st.item.id === item.id && st.el.getAttribute('src')) {
      this.clearSlot(this.active);
      this.activeIdx = 1 - this.activeIdx;
    } else {
      const a = this.active;
      a.el.pause();
      a.item = item;
      a.el.src = item.url;
    }
    const a = this.active;
    a.item = item;
    a.level = 1;
    this.applyLevels();
    if (a.el.readyState >= 1) {
      a.el.currentTime = pos / 1000;
      this.pendingSeekMs = null;
    } else {
      this.pendingSeekMs = pos > 0 ? pos : null;
    }
    this.wantPlay = autoplay;
    this.setStatus(a.el.readyState >= 3 ? (autoplay ? 'buffering' : 'paused') : 'loading');
    if (autoplay) await this.play();
  }

  /** Précharge (ou oublie avec null) l'élément qui suivra. */
  preload(item: EngineItem | null): void {
    const st = this.standby;
    if (this.fadingOut === st) {
      // Le lecteur de réserve finit son fondu : la demande est rejouée par finishFade().
      this.pendingPreload = item;
      return;
    }
    if (!item) {
      if (st.item) this.clearSlot(st);
      this.emitState();
      return;
    }
    if (st.item?.id === item.id) return;
    st.item = item;
    st.level = 0;
    st.el.src = item.url;
    st.el.load();
    this.applyLevels();
    this.emitState();
  }

  async play(): Promise<void> {
    const a = this.active;
    if (!a.item) return;
    this.wantPlay = true;
    this.ensureGraph();
    if (this.ctx && this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* reprise impossible : l'élément reste silencieux jusqu'au prochain geste */
      }
    }
    if (this.status === 'paused' || this.status === 'idle' || this.status === 'error') {
      this.setStatus(a.el.readyState >= 3 ? 'buffering' : 'loading');
    }
    try {
      await a.el.play();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name === 'AbortError') return;
      if (name === 'NotAllowedError') {
        this.wantPlay = false;
        this.setStatus('paused');
        this.raise({ itemId: a.item.id, kind: 'blocked', message: ERROR_MESSAGES.blocked }, false);
      }
      // Les autres erreurs arrivent par l'événement « error » de l'élément.
    }
  }

  pause(): void {
    this.wantPlay = false;
    this.active.el.pause();
    if (this.fadingOut) this.finishFade();
    if (this.active.item && this.status !== 'error') this.setStatus('paused');
  }

  toggle(): void {
    if (this.wantPlay) this.pause();
    else void this.play();
  }

  seek(ms: number): void {
    const a = this.active;
    if (!a.item) return;
    if (this.fadingOut) this.finishFade();
    const target = Math.max(0, ms);
    if (a.el.readyState >= 1) {
      a.el.currentTime = target / 1000;
      this.pendingSeekMs = null;
    } else {
      this.pendingSeekMs = target;
    }
    this.emit({ type: 'time', positionMs: Math.round(target), durationMs: this.durationMs() });
  }

  /** Arrête tout (rien chargé). */
  stop(): void {
    this.wantPlay = false;
    this.pendingPreload = undefined;
    this.cancelFade();
    for (const s of this.slots) this.clearSlot(s);
    this.pendingSeekMs = null;
    this.error = null;
    this.setStatus('idle');
  }

  setVolume(v: number): void {
    this.volume = Math.min(1, Math.max(0, v));
    this.applyLevels();
    this.emitState();
  }

  setMuted(m: boolean): void {
    this.muted = m;
    this.applyLevels();
    this.emitState();
  }

  /**
   * Vitesse du lecteur actif (recalage fin d'« Écouter aussi ici ») ; 1 = normale. Sans conservation de la hauteur :
   * à ±2 % l'étirement temporel du navigateur s'entend plus que le léger changement de hauteur.
   * Le lecteur de réserve reste à 1, donc l'appelant doit la redemander après un changement de morceau.
   */
  setPlaybackRate(rate: number): void {
    const r = Number.isFinite(rate) ? Math.min(1.05, Math.max(0.95, rate)) : 1;
    for (const s of this.slots) {
      const want = s === this.active ? r : 1;
      (s.el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false;
      if (s.el.playbackRate !== want) s.el.playbackRate = want;
    }
  }

  setCrossfade(ms: number): void {
    this.crossfadeMs = Math.max(0, Math.min(12_000, Math.round(ms)));
  }

  /** Périphérique de sortie ('' = défaut système). Retourne false si le périphérique a été refusé. */
  async setSinkId(id: string): Promise<boolean> {
    this.sinkId = id;
    let ok = true;
    for (const s of this.slots) {
      const el = s.el as HTMLAudioElement & SinkCapable;
      if (typeof el.setSinkId !== 'function') continue;
      try {
        await el.setSinkId(id);
      } catch {
        ok = false;
      }
    }
    const ctx = this.ctx as (AudioContext & SinkCapable) | null;
    if (ctx && typeof ctx.setSinkId === 'function') {
      try {
        await ctx.setSinkId(id);
      } catch {
        ok = false;
      }
    }
    this.emitState();
    return ok;
  }

  /** Analyseur Web Audio (null si le graphe n'existe pas encore ou est désactivé). */
  getAnalyser(): AnalyserNode | null {
    return this.analyser;
  }

  destroy(): void {
    this.stop();
    this.listeners.clear();
    void this.ctx?.close().catch(() => undefined);
    this.ctx = null;
  }

  /* ---------------------------------------------------------- Interne */

  private get active(): Slot {
    return this.slots[this.activeIdx]!;
  }

  private get standby(): Slot {
    return this.slots[1 - this.activeIdx]!;
  }

  private makeSlot(): Slot {
    const el = new Audio();
    el.crossOrigin = 'anonymous';
    el.preload = 'auto';
    const slot: Slot = { el, item: null, level: 1, gain: null };
    const on = (type: string, fn: () => void) => el.addEventListener(type, fn);
    on('loadstart', () => this.isActive(slot) && this.wantPlay && this.setStatus('loading'));
    on('waiting', () => this.isActive(slot) && this.wantPlay && this.setStatus('buffering'));
    on('playing', () => {
      if (!this.isActive(slot)) return;
      this.error = null;
      this.setStatus('playing');
    });
    on('pause', () => {
      if (!this.isActive(slot) || el.ended || this.wantPlay) return;
      if (slot.item && this.status !== 'error') this.setStatus('paused');
    });
    on('canplay', () => {
      if (!this.isActive(slot)) return;
      if (!this.wantPlay && (this.status === 'loading' || this.status === 'buffering')) this.setStatus('paused');
      else if (this.wantPlay && el.paused) void el.play().catch(() => undefined);
    });
    on('loadedmetadata', () => {
      if (!this.isActive(slot)) return;
      if (this.pendingSeekMs !== null) {
        el.currentTime = this.pendingSeekMs / 1000;
        this.pendingSeekMs = null;
      }
      this.emitState();
    });
    on('durationchange', () => this.isActive(slot) && this.emitState());
    on('timeupdate', () => {
      if (!this.isActive(slot)) return;
      this.emit({ type: 'time', positionMs: this.positionMs(), durationMs: this.durationMs() });
      this.maybeStartCrossfade();
    });
    on('ended', () => this.onEnded(slot));
    on('error', () => this.onError(slot));
    return slot;
  }

  private isActive(slot: Slot): boolean {
    return slot === this.active && slot.item !== null;
  }

  private clearSlot(slot: Slot): void {
    slot.el.pause();
    slot.item = null;
    slot.level = slot === this.active ? 1 : 0;
    if (slot.el.getAttribute('src')) {
      slot.el.removeAttribute('src');
      slot.el.load();
    }
  }

  private ensureGraph(): void {
    if (!this.opts.webAudio || this.ctx || this.graphFailed) return;
    try {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) throw new Error('Web Audio indisponible');
      const ctx = new Ctor({ latencyHint: 'playback' });
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0.8;
      const master = ctx.createGain();
      analyser.connect(master);
      master.connect(ctx.destination);
      for (const s of this.slots) {
        const source = ctx.createMediaElementSource(s.el);
        const gain = ctx.createGain();
        source.connect(gain);
        gain.connect(analyser);
        s.gain = gain;
        // Le volume passe par le graphe : les éléments restent à fond.
        s.el.volume = 1;
      }
      this.ctx = ctx;
      this.analyser = analyser;
      this.master = master;
      if (this.sinkId) void (ctx as AudioContext & SinkCapable).setSinkId?.(this.sinkId).catch(() => undefined);
      this.applyLevels();
    } catch (err) {
      console.warn(`[eundem] ${this.opts.label} : graphe Web Audio indisponible`, err);
      this.graphFailed = true;
    }
  }

  private applyLevels(): void {
    const g = this.muted ? 0 : perceptualGain(this.volume);
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime;
      this.master.gain.setTargetAtTime(g, now, 0.015);
      for (const s of this.slots) {
        if (!s.gain || (this.fadingOut && (s === this.fadingOut || s === this.active))) continue;
        s.gain.gain.setValueAtTime(s === this.active ? 1 : s.level, now);
      }
      return;
    }
    for (const s of this.slots) s.el.volume = Math.min(1, Math.max(0, g * (s === this.active && !this.fadingOut ? 1 : s.level)));
  }

  private maybeStartCrossfade(): void {
    if (this.crossfadeMs <= 0 || this.fadingOut || !this.wantPlay) return;
    const a = this.active;
    const st = this.standby;
    if (!st.item || st.el.readyState < 2) return;
    const duration = this.durationMs();
    if (duration < this.crossfadeMs * 2 + 2000) return;
    const remaining = duration - this.positionMs();
    if (remaining > this.crossfadeMs || remaining <= 0) return;
    const from = a;
    const to = st;
    const endedId = from.item!.id;
    const nextId = to.item!.id;
    this.activeIdx = 1 - this.activeIdx;
    this.fadingOut = from;
    to.el.currentTime = 0;
    this.ramp(to, 0, 1, remaining);
    this.ramp(from, 1, 0, remaining);
    void to.el.play().catch(() => undefined);
    this.fadeTimers.push(setTimeout(() => this.finishFade(), remaining + 150));
    this.emit({ type: 'ended', itemId: endedId, startedNext: nextId });
    this.emitState();
  }

  private ramp(slot: Slot, from: number, to: number, ms: number): void {
    slot.level = from;
    if (this.ctx && slot.gain) {
      const now = this.ctx.currentTime;
      slot.gain.gain.cancelScheduledValues(now);
      slot.gain.gain.setValueAtTime(from, now);
      slot.gain.gain.linearRampToValueAtTime(to, now + ms / 1000);
      slot.level = to;
      return;
    }
    const start = performance.now();
    const base = this.muted ? 0 : perceptualGain(this.volume);
    const timer = setInterval(() => {
      const k = Math.min(1, (performance.now() - start) / ms);
      slot.level = from + (to - from) * k;
      slot.el.volume = Math.min(1, Math.max(0, base * slot.level));
      if (k >= 1) clearInterval(timer);
    }, 40);
    this.fadeTimers.push(timer);
  }

  private finishFade(): void {
    const old = this.fadingOut;
    for (const t of this.fadeTimers) {
      clearTimeout(t as ReturnType<typeof setTimeout>);
      clearInterval(t as ReturnType<typeof setInterval>);
    }
    this.fadeTimers = [];
    this.fadingOut = null;
    if (old) this.clearSlot(old);
    this.active.level = 1;
    if (this.ctx && this.active.gain) {
      const now = this.ctx.currentTime;
      this.active.gain.gain.cancelScheduledValues(now);
      this.active.gain.gain.setValueAtTime(1, now);
    }
    this.applyLevels();
    // Préchargement demandé pendant le fondu (le propriétaire l'a fait dès l'événement « ended ») : on le rejoue.
    if (this.pendingPreload !== undefined) {
      const next = this.pendingPreload;
      this.pendingPreload = undefined;
      this.preload(next);
    } else {
      this.emitState();
    }
  }

  private cancelFade(): void {
    if (this.fadingOut) this.finishFade();
  }

  private onEnded(slot: Slot): void {
    if (slot === this.fadingOut) {
      this.finishFade();
      return;
    }
    if (slot !== this.active || !slot.item) return;
    const endedId = slot.item.id;
    const st = this.standby;
    if (st.item) {
      // Enchaînement sans blanc sur le préchargé.
      const nextId = st.item.id;
      this.activeIdx = 1 - this.activeIdx;
      this.clearSlot(slot);
      st.level = 1;
      this.applyLevels();
      if (this.wantPlay) void this.play();
      this.emit({ type: 'ended', itemId: endedId, startedNext: nextId });
      this.emitState();
      return;
    }
    this.clearSlot(slot);
    this.setStatus('idle');
    this.emit({ type: 'ended', itemId: endedId, startedNext: null });
  }

  private onError(slot: Slot): void {
    const item = slot.item;
    if (!item) return;
    const code = slot.el.error?.code ?? 0;
    if (code === 1) return; // MEDIA_ERR_ABORTED : remplacement volontaire de la source
    if (slot !== this.active) {
      // Échec du préchargement : on oublie, le chargement réel redonnera l'erreur si elle persiste.
      if (slot === this.standby) this.clearSlot(slot);
      return;
    }
    const kind: EngineErrorKind = code === 2 ? 'network' : code === 3 ? 'decode' : code === 4 ? 'unsupported' : 'unknown';
    if (kind === 'unsupported' || kind === 'unknown') {
      // Un 404 / 503 du flux se présente comme « source non prise en charge » : on vérifie.
      void fetch(item.url, { method: 'HEAD' })
        .then((res) => (res.status === 404 || res.status === 410 || res.status === 503 ? 'not-found' : kind))
        .catch(() => 'network' as const)
        .then((k) => {
          if (this.active.item?.id === item.id) this.raise({ itemId: item.id, kind: k, message: ERROR_MESSAGES[k] }, true);
        });
      return;
    }
    this.raise({ itemId: item.id, kind, message: ERROR_MESSAGES[kind] }, true);
  }

  private raise(error: EngineError, fatal: boolean): void {
    this.error = error;
    if (fatal) {
      this.wantPlay = false;
      this.setStatus('error');
    }
    this.emit({ type: 'error', error });
  }

  private setStatus(status: PlaybackStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.emitState();
  }

  private emitState(): void {
    this.emit({ type: 'state', snapshot: this.snapshot() });
  }

  private emit(e: EngineEvent): void {
    for (const cb of [...this.listeners]) {
      try {
        cb(e);
      } catch (err) {
        console.error(`[eundem] ${this.opts.label} : abonné en erreur`, err);
      }
    }
  }
}
