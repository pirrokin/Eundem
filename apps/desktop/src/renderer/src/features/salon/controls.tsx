/**
 * Contrôles de lecture réutilisés par la carte « En cours » du Salon, le plein écran et le kiosque :
 * transport (avec vote pour passer), progression, volume, barre de réactions, envol des réactions, pilule de sortie.
 */
import './salon-features.css';
import { useEffect, useRef, useState } from 'react';
import { Headphones, Laptop, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, Speaker, Volume1, Volume2, VolumeX } from 'lucide-react';
import { IconButton, PlayButton } from '../../components/Button';
import { Slider } from '../../components/Slider';
import { cx } from '../../lib/dom';
import { thisDeviceLabel } from '../../lib/env';
import { formatDuration, formatPercent, progressValueText } from '../../lib/format';
import { REACTION_LIST } from '../../lib/reactions';
import { rectOf } from '../../lib/ui-types';
import { usePlayer } from '../../state/player';
import { OUTPUT_WAITING_LABEL, type PlayerView } from '../../state/playerView';
import { usePlaybackTime } from '../../state/position';
import { onReaction, shortOutputName, useActiveOutput, useSalon, type LiveReaction } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { useUi } from '../../state/ui';

const p = () => usePlayer.getState();

/* --------------------------------------------------------------------------- Vote pour passer */

export function VoteSkip({ vote, disabled, size }: { vote: NonNullable<PlayerView['vote']>; disabled?: boolean; size?: 'sm' | 'lg' }) {
  const label = vote.voted ? 'Retirer mon vote' : 'Voter pour passer';
  return (
    <button
      type="button"
      className="eu-vote-skip"
      aria-pressed={vote.voted}
      data-size={size}
      aria-label={`${label} (${vote.votes} sur ${vote.needed})`}
      data-tooltip={label}
      data-shortcut="Ctrl+→"
      disabled={disabled}
      style={{
        ['--eu-vote-ratio' as string]: vote.needed > 0 ? Math.min(1, vote.votes / vote.needed) : 0,
      }}
      onClick={() => p().voteSkip()}
    >
      <SkipForward size={16} strokeWidth={2} fill="currentColor" aria-hidden="true" />
      <span className="eu-vote-skip__label" aria-hidden="true">
        {vote.voted ? 'A voté' : 'Passer'}
      </span>
      <span className="eu-vote-skip__count" aria-hidden="true">
        {vote.votes}/{vote.needed}
      </span>
    </button>
  );
}

/* ---------------------------------------------------------------------------------- Transport */

export interface TransportProps {
  view: PlayerView;
  /** 'card' : Précédent · Lecture · Passer (carte « En cours ») ; 'full' : + aléatoire / répéter (plein écran). */
  variant?: 'card' | 'full';
  playSize?: 44 | 56 | 64;
}

export function Transport({ view, variant = 'card', playSize = 56 }: TransportProps) {
  const salon = view.context === 'salon';
  const can = view.playback;
  const idle = !view.track;
  const offline = view.waitingForOutput;
  const playState = view.status === 'loading' || view.status === 'buffering' ? view.status : null;
  const side = variant === 'full' ? 40 : 36;
  const repeatLabel = view.repeat === 'off' ? 'Répéter : désactivé' : view.repeat === 'all' ? 'Répéter : toute la file' : 'Répéter : ce morceau';
  return (
    <div className="eu-transport" data-variant={variant}>
      {variant === 'full' && (
        <IconButton
          icon={Shuffle}
          label={salon ? 'Mélanger la file' : view.shuffle ? 'Aléatoire : activé' : 'Aléatoire : désactivé'}
          shortcut="Ctrl+S"
          size={36}
          pressed={salon ? undefined : view.shuffle}
          disabled={idle || !view.shuffleAllowed.ok}
          disabledReason={view.shuffleAllowed.reason}
          onClick={() => p().toggleShuffle()}
        />
      )}
      <IconButton
        icon={SkipBack}
        filled
        label="Précédent"
        shortcut="Ctrl+←"
        size={side}
        shape="circle"
        disabled={idle || !can.ok}
        disabledReason={can.reason}
        onClick={() => p().previous()}
      />
      <PlayButton
        playing={view.playing}
        size={playSize}
        state={playState}
        shortcut="Espace"
        disabled={(idle && view.queueLength === 0) || !can.ok || offline}
        disabledReason={offline ? OUTPUT_WAITING_LABEL : can.reason}
        onClick={() => p().toggle()}
      />
      {view.vote ? (
        <VoteSkip vote={view.vote} disabled={idle} />
      ) : (
        <IconButton
          icon={SkipForward}
          filled
          label={salon ? 'Passer' : 'Suivant'}
          shortcut="Ctrl+→"
          size={side}
          shape="circle"
          disabled={idle || !can.ok || !view.hasNext}
          disabledReason={can.reason}
          onClick={() => p().next()}
        />
      )}
      {variant === 'full' && (
        <IconButton
          icon={view.repeat === 'one' ? Repeat1 : Repeat}
          label={repeatLabel}
          shortcut="Ctrl+R"
          size={36}
          pressed={view.repeat !== 'off'}
          disabled={idle || !can.ok}
          disabledReason={can.reason}
          onClick={() => p().cycleRepeat()}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------- Progression */

export function Progress({ view, className }: { view: PlayerView; className?: string }) {
  const time = usePlaybackTime(view.context);
  const duration = time.durationMs || view.track?.durationMs || 0;
  return (
    <div className={cx('eu-progress', className)}>
      <Slider
        kind="progress"
        label="Progression"
        value={Math.min(time.positionMs, duration)}
        max={Math.max(1, duration)}
        step={5000}
        disabled={!view.track || !view.playback.ok}
        disabledReason={view.playback.reason}
        valueText={(v) => progressValueText(v, duration)}
        bubble={(v) => formatDuration(v)}
        onCommit={(v) => p().seek(v)}
      />
      <div className="eu-progress__times" aria-hidden="true">
        <span>{formatDuration(time.positionMs)}</span>
        <span>-{formatDuration(Math.max(0, duration - time.positionMs))}</span>
      </div>
    </div>
  );
}

/* ----------------------------------------------------------------------------------- Volume */

export function VolumeRow({ view, className }: { view: PlayerView; className?: string }) {
  const Icon = view.muted || view.volume === 0 ? VolumeX : view.volume < 0.5 ? Volume1 : Volume2;
  return (
    <div className={cx('eu-volume-row', className)}>
      <IconButton
        icon={Icon}
        label={view.muted ? 'Rétablir le son' : 'Couper le son'}
        shortcut="Ctrl+M"
        size={28}
        disabled={!view.playback.ok}
        disabledReason={view.playback.reason}
        onClick={() => p().toggleMute()}
      />
      <Slider
        kind="volume"
        label={view.context === 'salon' ? 'Volume du Salon' : 'Volume'}
        value={view.muted ? 0 : view.volume}
        max={1}
        step={0.05}
        disabled={!view.playback.ok}
        disabledReason={view.playback.reason}
        valueText={(v) => `Volume ${formatPercent(v)}`}
        onChange={(v) => p().setVolume(v)}
        onCommit={(v) => p().setVolume(v)}
      />
    </div>
  );
}

/* --------------------------------------------------------------------------------- Réactions */

export function ReactionsBar({ size = 40, disabled, className }: { size?: 40 | 44 | 56; disabled?: boolean; className?: string }) {
  return (
    <div className={cx('eu-reactions', className)} role="group" aria-label="Réagir" data-size={size}>
      {REACTION_LIST.map((r, i) => (
        <button
          key={r.emoji}
          type="button"
          className="eu-reactions__btn"
          aria-label={r.label}
          data-tooltip={r.label}
          data-shortcut={String(i + 1)}
          aria-disabled={disabled || undefined}
          onClick={() => !disabled && p().react(r.emoji)}
        >
          <span aria-hidden="true">{r.emoji}</span>
        </button>
      ))}
    </div>
  );
}

interface Flying extends LiveReaction {
  x: number;
  drift: number;
}

const MAX_FLYING = 12;

/**
 * Calque d'envol des réactions sur une pochette (`.eu-reaction`) : 12 à l'écran au plus, puis regroupées
 * (« 🔥 ×5 ») ; en mouvement réduit, un compteur en ligne sur la pochette.
 */
export function ReactionLayer({ big }: { big?: boolean }) {
  const [items, setItems] = useState<Flying[]>([]);
  const [overflow, setOverflow] = useState<Record<string, number>>({});
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  // Copie à jour de `items` : la décision « en vol ou regroupé » se prend hors des fonctions de mise à jour (pures).
  const itemsRef = useRef<Flying[]>([]);
  itemsRef.current = items;
  const overflowTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const t = timers.current;
    const ot = overflowTimers.current;
    const off = onReaction((r) => {
      if (itemsRef.current.length >= MAX_FLYING) {
        setOverflow((o) => ({ ...o, [r.emoji]: (o[r.emoji] ?? 0) + 1 }));
        // Le regroupement d'un emoji s'efface 2 s après sa dernière réaction.
        const prev = ot.get(r.emoji);
        if (prev) clearTimeout(prev);
        ot.set(
          r.emoji,
          setTimeout(() => {
            ot.delete(r.emoji);
            setOverflow((o) => {
              const n = { ...o };
              delete n[r.emoji];
              return n;
            });
          }, 2000),
        );
        return;
      }
      const flying: Flying = {
        ...r,
        x: 20 + Math.random() * 60,
        drift: Math.round((Math.random() * 2 - 1) * 24),
      };
      itemsRef.current = [...itemsRef.current, flying];
      setItems((cur) => [...cur, flying]);
      const tm = setTimeout(() => {
        t.delete(tm);
        setItems((cur) => cur.filter((x) => x.id !== r.id));
      }, 1500);
      t.add(tm);
    });
    return () => {
      off();
      t.forEach(clearTimeout);
      t.clear();
      ot.forEach(clearTimeout);
      ot.clear();
    };
  }, []);
  const grouped = Object.entries(overflow);
  // Compteur (mouvement réduit) : réactions des 2 dernières secondes, par emoji.
  const counts = new Map<string, number>();
  for (const it of items) counts.set(it.emoji, (counts.get(it.emoji) ?? 0) + 1);
  for (const [e, n] of grouped) counts.set(e, (counts.get(e) ?? 0) + n);
  return (
    <div className="eu-reaction-layer" data-big={big || undefined} aria-hidden="true">
      {items.map((it) => (
        <span
          key={it.id}
          className="eu-reaction"
          style={{
            left: `${it.x}%`,
            ['--eu-reaction-drift' as string]: `${it.drift}px`,
          }}
        >
          {it.emoji}
        </span>
      ))}
      {grouped.length > 0 && (
        <span className="eu-reaction-layer__grouped">
          {grouped.map(([e, n]) => (
            <span key={e}>
              {e} ×{counts.get(e) ?? n}
            </span>
          ))}
        </span>
      )}
      {counts.size > 0 && (
        <span className="eu-reaction-layer__counter">
          {[...counts].map(([e, n]) => (
            <span key={e}>
              {e} {n > 1 ? `×${n}` : ''}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------- Pilule de sortie */

export function OutputPill({ context }: { context: 'local' | 'salon' }) {
  const output = useActiveOutput();
  const outputId = useSalon((s) => s.session?.outputId ?? null);
  const speaker = useSpeaker((s) => s.enabled);
  const salon = context === 'salon';
  const name = salon ? (output ? shortOutputName(output.name) : outputId ? 'Enceinte' : 'Aucune enceinte') : thisDeviceLabel();
  const Icon = salon ? Speaker : speaker ? Laptop : Headphones;
  return (
    <button
      type="button"
      className="eu-output-btn"
      data-context={context}
      aria-label={`Écouter sur… (actuellement : ${salon ? `Salon, ${name}` : `perso, ${name}`})`}
      data-tooltip="Écouter sur…"
      data-shortcut="Ctrl+Maj+O"
      onClick={(e) => useUi.getState().openOutputPicker(rectOf(e.currentTarget))}
    >
      <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
      <span className="eu-output-btn__name">{name}</span>
    </button>
  );
}
