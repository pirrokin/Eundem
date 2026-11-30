/**
 * Paroles `.eu-lyrics` (DESIGN §6.14, §5.10) depuis GET /api/tracks/:id/lyrics :
 *  - synchronisées : ligne active `[data-active]` tenue à 36 % de la hauteur (défilement 600 ms), autres lignes estompées
 *    selon la distance (variable `--eu-lyric-d`), chœurs entre parenthèses en `--eu-type-lyrics-bg`, interludes > 5 s
 *    (`.eu-lyrics__interlude`), clic sur une ligne = aller à ce moment (Salon : droit `playback`) ; molette ou glisser :
 *    suivi suspendu 4 s avec la pilule « Revenir à la ligne en cours » ;
 *  - non synchronisées : texte statique + « PAROLES NON SYNCHRONISÉES » ; sans paroles : état vide §10.4.
 * Décalage `.eu-lyrics-offset` « Synchro · +0,0 s [−] [+] » par pas de 0,1 s, mémorisé par morceau.
 */
import './salon-features.css';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Minus, MicVocal, Plus, LocateFixed, TriangleAlert } from 'lucide-react';
import type { LyricsLine, Track } from '@eundem/shared';
import { IconButton } from '../../components/Button';
import { EmptyState, Skeleton } from '../../components/Feedback';
import { prefersReducedMotionNow } from '../../lib/dom';
import { errorMessage } from '../../lib/errors';
import { NBSP } from '../../lib/format';
import { useLyrics } from '../../lib/queries';
import { useSetting } from '../../lib/storage';
import { usePlayer } from '../../state/player';
import { usePlayerView } from '../../state/playerView';
import { usePlaybackTime } from '../../state/position';

/* ----------------------------------------------------------------------------------- Décalage */

export function useLyricsOffset(trackId: string | null | undefined): [number, (ms: number) => void] {
  const [all, setAll] = useSetting('lyrics.offsets', {});
  const value = trackId ? (all[trackId] ?? 0) : 0;
  const set = useCallback(
    (ms: number) => {
      if (!trackId) return;
      const next = { ...all };
      const v = Math.max(-10_000, Math.min(10_000, Math.round(ms / 100) * 100));
      if (v === 0) delete next[trackId];
      else next[trackId] = v;
      // Garde les 200 derniers réglages.
      const keys = Object.keys(next);
      if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete next[k];
      setAll(next);
    },
    [all, setAll, trackId],
  );
  return [value, set];
}

export function formatOffset(ms: number): string {
  const s = (Math.abs(ms) / 1000).toLocaleString('fr-FR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  return `${ms < 0 ? '−' : '+'}${s}${NBSP}s`;
}

export function LyricsOffset({ trackId }: { trackId: string }) {
  const [offset, setOffset] = useLyricsOffset(trackId);
  return (
    <div className="eu-lyrics-offset" role="group" aria-label="Synchronisation des paroles">
      <span className="eu-lyrics-offset__label">
        Synchro · <span className="eu-lyrics-offset__value">{formatOffset(offset)}</span>
      </span>
      <IconButton icon={Minus} label="Paroles plus tard (−0,1 s)" shortcut="−" size={24} shape="circle" onClick={() => setOffset(offset - 100)} />
      <IconButton icon={Plus} label="Paroles plus tôt (+0,1 s)" shortcut="+" size={24} shape="circle" onClick={() => setOffset(offset + 100)} />
    </div>
  );
}

/* ------------------------------------------------------------------------------------ Lignes */

type Item = { kind: 'line'; timeMs: number; text: string } | { kind: 'interlude'; timeMs: number; endMs: number };

function buildItems(lines: LyricsLine[]): Item[] {
  const out: Item[] = [];
  const first = lines.find((l) => l.text.trim());
  if (first && first.timeMs > 5000) out.push({ kind: 'interlude', timeMs: 0, endMs: first.timeMs });
  lines.forEach((l, i) => {
    const next = lines[i + 1];
    if (!l.text.trim()) {
      if (next && next.timeMs - l.timeMs > 5000) out.push({ kind: 'interlude', timeMs: l.timeMs, endMs: next.timeMs });
      return;
    }
    out.push({ kind: 'line', timeMs: l.timeMs, text: l.text });
  });
  return out;
}

/** Chœurs entre parenthèses : « (oh oh) » en `--eu-type-lyrics-bg`. */
function renderText(text: string): ReactNode {
  const parts = text.split(/(\([^)]*\))/g).filter(Boolean);
  if (parts.length === 1) return text;
  return parts.map((part, i) =>
    part.startsWith('(') ? (
      <span key={i} className="eu-lyrics__bg">
        {part}
      </span>
    ) : (
      part
    ),
  );
}

export interface LyricsProps {
  variant: 'panel' | 'fullscreen';
  /** Écoute des raccourcis − / + (plein écran). */
  listenShortcut?: boolean;
  /** Contenu ajouté sous l'état vide (plein écran : 5 prochains morceaux). */
  emptyExtra?: ReactNode;
  /** Retour quand les paroles synchronisées sont présentes (affiche le réglage de synchro ailleurs). */
  onSynced?: (synced: boolean) => void;
}

export function Lyrics({ variant, listenShortcut, emptyExtra, onSynced }: LyricsProps) {
  const view = usePlayerView();
  const track = view.track;
  const q = useLyrics(track?.hasLyrics ? track.id : null);
  const synced = !!(track?.hasLyrics && q.data?.synced?.length);
  useEffect(() => onSynced?.(synced), [synced, onSynced]);

  if (!track) {
    return <EmptyState icon={MicVocal} title="Rien en lecture" text="Lance un morceau pour voir ses paroles ici." className="eu-lyrics__empty" />;
  }
  if (track.hasLyrics && q.isPending) {
    return (
      <div className="eu-lyrics" data-variant={variant} aria-busy="true">
        <div className="eu-lyrics__skeleton">
          {[72, 54, 80, 46, 66].map((w, i) => (
            <Skeleton key={i} width={`${w}%`} height={variant === 'fullscreen' ? 28 : 18} />
          ))}
        </div>
      </div>
    );
  }
  if (track.hasLyrics && q.isError) {
    return (
      <div className="eu-lyrics" data-variant={variant} data-empty="true">
        <EmptyState icon={TriangleAlert} title="Impossible de charger les paroles" text={errorMessage(q.error)} className="eu-lyrics__empty" />
        {emptyExtra}
      </div>
    );
  }
  if (synced) {
    return (
      <SyncedLyrics
        key={track.id}
        track={track}
        lines={q.data!.synced!}
        variant={variant}
        listenShortcut={listenShortcut}
        canSeek={view.playback}
        context={view.context}
      />
    );
  }
  if (track.hasLyrics && q.data?.plain) {
    return (
      <div className="eu-lyrics" data-variant={variant} data-plain="true">
        <div className="eu-lyrics__inner">
          <p className="eu-lyrics__label">Paroles non synchronisées</p>
          <p className="eu-lyrics__plain">{q.data.plain}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="eu-lyrics" data-variant={variant} data-empty="true">
      <EmptyState
        icon={MicVocal}
        title="Pas de paroles pour ce morceau"
        text="Place un fichier .lrc portant le même nom à côté du fichier audio."
        className="eu-lyrics__empty"
      />
      {emptyExtra}
    </div>
  );
}

interface SyncedProps {
  track: Track;
  lines: LyricsLine[];
  variant: 'panel' | 'fullscreen';
  listenShortcut?: boolean;
  canSeek: { ok: boolean; reason?: string };
  context: 'local' | 'salon';
}

const FOLLOW_PAUSE_MS = 4000;

function SyncedLyrics({ track, lines, variant, listenShortcut, canSeek, context }: SyncedProps) {
  const items = useMemo(() => buildItems(lines), [lines]);
  const time = usePlaybackTime(context);
  const [offset, setOffset] = useLyricsOffset(track.id);
  const pos = time.positionMs + offset;
  let active = -1;
  for (let i = 0; i < items.length; i++) {
    if (items[i]!.timeMs <= pos) active = i;
    else break;
  }
  const scroller = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const followingRef = useRef(true);
  followingRef.current = following;
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const programmatic = useRef(false);

  useEffect(() => {
    if (!listenShortcut) return;
    const on = (e: Event) => setOffset(offset + ((e as CustomEvent<number>).detail ?? 0));
    window.addEventListener('eu:lyrics-offset', on);
    return () => window.removeEventListener('eu:lyrics-offset', on);
  }, [listenShortcut, offset, setOffset]);

  const scrollToActive = useCallback(
    (smooth: boolean) => {
      const el = scroller.current;
      if (!el) return;
      const line = el.querySelector<HTMLElement>('[data-active="true"]') ?? el.querySelector<HTMLElement>('.eu-lyrics__line');
      if (!line) return;
      const anchor = variant === 'fullscreen' ? 0.36 : 0.3;
      const top = line.offsetTop - el.clientHeight * anchor + line.offsetHeight / 2;
      programmatic.current = true;
      el.scrollTo({
        top: Math.max(0, top),
        behavior: smooth && !prefersReducedMotionNow() ? 'smooth' : 'auto',
      });
      window.setTimeout(() => (programmatic.current = false), 700);
    },
    [variant],
  );

  useLayoutEffect(() => {
    if (following) scrollToActive(true);
  }, [active, following, scrollToActive]);

  useLayoutEffect(() => {
    scrollToActive(false);
    // Recentre quand la taille change (plein écran ↔ panneau, fenêtre).
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => followingRef.current && scrollToActive(false));
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      if (resumeTimer.current) clearTimeout(resumeTimer.current);
    },
    [],
  );

  const suspend = () => {
    setFollowing(false);
    if (resumeTimer.current) clearTimeout(resumeTimer.current);
    resumeTimer.current = setTimeout(() => setFollowing(true), FOLLOW_PAUSE_MS);
  };
  const resume = () => {
    if (resumeTimer.current) clearTimeout(resumeTimer.current);
    setFollowing(true);
  };

  const seekTo = (ms: number) => {
    if (!canSeek.ok) return;
    usePlayer.getState().seek(Math.max(0, ms - offset));
    resume();
  };

  /** Clavier (§12.2) : ↑/↓ passent d'une ligne à l'autre quand on peut y aller, Entrée/Espace y vont. */
  const onScrollerKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) return;
    suspend();
    if (!canSeek.ok || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    const el = scroller.current;
    if (!el) return;
    const lines = [...el.querySelectorAll<HTMLElement>('.eu-lyrics__line')];
    if (lines.length === 0) return;
    const from = (e.target as Element).closest<HTMLElement>('.eu-lyrics__line');
    let idx: number;
    if (from) idx = lines.indexOf(from) + (e.key === 'ArrowDown' ? 1 : -1);
    else {
      const cur = el.querySelector<HTMLElement>('.eu-lyrics__line[data-active="true"]');
      idx = cur ? lines.indexOf(cur) : 0;
    }
    const target = lines[Math.max(0, Math.min(lines.length - 1, idx))];
    if (!target) return;
    e.preventDefault();
    target.focus({ preventScroll: true });
    target.scrollIntoView({
      block: 'nearest',
      behavior: prefersReducedMotionNow() ? 'auto' : 'smooth',
    });
  };

  return (
    <div className="eu-lyrics" data-variant={variant} data-following={following || undefined}>
      <div
        ref={scroller}
        className="eu-lyrics__scroller"
        onWheel={suspend}
        onTouchMove={suspend}
        onKeyDown={onScrollerKey}
        tabIndex={0}
        aria-label={`Paroles de ${track.title}`}
      >
        <div className="eu-lyrics__inner">
          {items.map((it, i) => {
            const d = active < 0 ? i + 1 : Math.abs(i - active);
            const isActive = i === active;
            if (it.kind === 'interlude') {
              return (
                <div
                  key={`i${i}`}
                  className="eu-lyrics__interlude"
                  data-active={isActive || undefined}
                  style={{ ['--eu-lyric-d' as string]: d }}
                  aria-hidden="true"
                >
                  <i />
                  <i />
                  <i />
                </div>
              );
            }
            return (
              <p
                key={`l${i}`}
                className="eu-lyrics__line"
                data-active={isActive || undefined}
                data-past={i < active || undefined}
                data-seekable={canSeek.ok || undefined}
                style={{ ['--eu-lyric-d' as string]: d }}
                data-tooltip={canSeek.ok ? undefined : canSeek.reason}
                role={canSeek.ok ? 'button' : undefined}
                tabIndex={canSeek.ok ? -1 : undefined}
                onClick={() => seekTo(it.timeMs)}
                onKeyDown={(e) => {
                  if (canSeek.ok && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault();
                    seekTo(it.timeMs);
                  }
                }}
              >
                {renderText(it.text)}
              </p>
            );
          })}
        </div>
      </div>
      {!following && (
        <button type="button" className="eu-lyrics__resume" onClick={resume}>
          <LocateFixed size={14} strokeWidth={2} aria-hidden="true" />
          Revenir à la ligne en cours
        </button>
      )}
      {variant === 'panel' && (
        <div className="eu-lyrics__footer">
          <LyricsOffset trackId={track.id} />
        </div>
      )}
    </div>
  );
}
