/**
 * Barre de lecture `.eu-player-bar` (DESIGN §5.6) — flottante en bas, ou « écran LCD » intégré à la barre de titre
 * (thème Pomme, `variant="top"`). Tous les états : contexte Salon (contour + étiquette), lecture / pause, chargement,
 * rien en cours, erreur, sortie hors ligne (hachures + « En attente de l'enceinte »), droits limités (Réagir, vote).
 * `--eu-progress` (0–1) est mis à jour à 4 Hz sur l'élément, sans re-rendu.
 */
import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { Link } from 'react-router';
import {
  Headphones,
  Heart,
  Laptop,
  ListMusic,
  Maximize2,
  MicVocal,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  SmilePlus,
  Speaker,
  Volume1,
  Volume2,
  VolumeX,
  Sparkles,
} from 'lucide-react';
import { Avatar } from '../components/Avatar';
import { IconButton, PlayButton } from '../components/Button';
import { Cover, GeneratedCover } from '../components/Cover';
import { Slider } from '../components/Slider';
import { formatDuration, formatPercent, progressValueText } from '../lib/format';
import { thisDeviceLabel } from '../lib/env';
import { REACTION_LIST } from '../lib/reactions';
import { rectOf } from '../lib/ui-types';
import { toggleFavorite } from '../state/library';
import { usePlayer } from '../state/player';
import { OUTPUT_WAITING_LABEL, usePlayerView, type PlayerView } from '../state/playerView';
import { getPlaybackTime, subscribePlaybackTime, usePlaybackTime } from '../state/position';
import { shortOutputName, useActiveOutput } from '../state/salon';
import { useSpeaker } from '../state/speaker';
import { openMenu, useUi } from '../state/ui';
import { useViewport } from '../state/viewport';

const p = () => usePlayer.getState();

/* --------------------------------------------------------------------------- Morceau en cours */

function NowPlaying({ view, compact }: { view: PlayerView; compact?: boolean }) {
  const t = view.track;
  if (!t) {
    return (
      <div className="eu-player-bar__now" data-empty="true">
        <GeneratedCover kind="empty" radius="sm" className="eu-player-bar__cover" />
        <span className="eu-player-bar__empty">Rien en lecture</span>
      </div>
    );
  }
  return (
    <div className="eu-player-bar__now">
      <button
        type="button"
        className="eu-player-bar__cover-btn"
        aria-label="Plein écran"
        data-tooltip="Plein écran"
        data-shortcut="Ctrl+Maj+L"
        onClick={() => useUi.getState().setFullscreen(true)}
      >
        <Cover key={t.id} coverId={t.coverId} colors={t.colors} size={52} radius="sm" className="eu-player-bar__cover" transitionName="eu-now-art" />
        {view.context === 'salon' && view.entry && (
          <Avatar
            profile={view.addedBy ?? { name: 'Lecture auto', color: '#8395a7' }}
            icon={view.addedBy ? undefined : Sparkles}
            size={18}
            className="eu-player-bar__added-by"
            title={view.addedBy ? `Ajouté par ${view.addedBy.name}` : 'Lecture auto'}
          />
        )}
      </button>
      <div className="eu-player-bar__meta">
        <Link to={`/album/${t.albumId}`} className="eu-player-bar__title" title={t.title}>
          {t.title}
        </Link>
        <Link to={`/artist/${t.artistId}`} className="eu-player-bar__artist" title={t.artist}>
          {t.artist}
        </Link>
      </div>
      {!compact && (
        <IconButton
          icon={Heart}
          filled={t.favorite}
          label={t.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
          shortcut="Ctrl+D"
          pressed={t.favorite}
          className="eu-player-bar__like"
          onClick={() => void toggleFavorite(t)}
        />
      )}
    </div>
  );
}

/* ---------------------------------------------------------------------------------- Transport */

function reactMenu(e: MouseEvent<HTMLButtonElement>): void {
  openMenu(
    REACTION_LIST.map((r, i) => ({ label: `${r.emoji}  ${r.label}`, shortcut: String(i + 1), onSelect: () => p().react(r.emoji) })),
    { rect: rectOf(e.currentTarget), placement: 'top-start' },
    { label: 'Réagir', returnFocus: e.currentTarget },
  );
}

/** Bouton « Passer » du vote (DESIGN §5.11) : SkipForward + « Passer » + compteur « 2/3 », anneau de progression. */
function VoteSkipButton({ vote, disabled, size }: { vote: NonNullable<PlayerView['vote']>; disabled?: boolean; size?: 'sm' }) {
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
      style={{ ['--eu-vote-ratio' as string]: vote.needed > 0 ? Math.min(1, vote.votes / vote.needed) : 0 }}
      onClick={() => p().voteSkip()}
    >
      <SkipForward size={16} strokeWidth={2} fill="currentColor" aria-hidden="true" />
      <span className="eu-vote-skip__label" aria-hidden="true">
        Passer
      </span>
      <span className="eu-vote-skip__count" aria-hidden="true">
        {vote.votes}/{vote.needed}
      </span>
    </button>
  );
}

function Transport({ view, size = 'bar' }: { view: PlayerView; size?: 'bar' | 'lcd' }) {
  const salon = view.context === 'salon';
  const can = view.playback;
  const offline = view.waitingForOutput;
  const idle = !view.track;
  const limited = salon && !can.ok;
  // Rien en lecture : contrôles désactivés (DESIGN §5.6) ; « Mélanger la file » exige le droit de réordonner (§7.4).
  const shuffleDisabled = idle || !view.shuffleAllowed.ok;
  const repeatLabel = view.repeat === 'off' ? 'Répéter : désactivé' : view.repeat === 'all' ? 'Répéter : toute la file' : 'Répéter : ce morceau';
  const playState = view.status === 'loading' || view.status === 'buffering' ? view.status : null;
  return (
    <div className="eu-player-bar__buttons">
      {limited ? (
        <IconButton icon={SmilePlus} label="Réagir" size={32} disabled={idle} onClick={reactMenu} />
      ) : (
        <IconButton
          icon={Shuffle}
          label={salon ? 'Mélanger la file' : view.shuffle ? 'Aléatoire : activé' : 'Aléatoire : désactivé'}
          shortcut="Ctrl+S"
          size={32}
          pressed={salon ? undefined : view.shuffle}
          disabled={shuffleDisabled}
          disabledReason={idle ? undefined : view.shuffleAllowed.reason}
          onClick={() => p().toggleShuffle()}
        />
      )}
      <IconButton
        icon={SkipBack}
        filled
        label="Précédent"
        shortcut="Ctrl+←"
        size={36}
        disabled={idle || !can.ok}
        disabledReason={can.reason}
        onClick={() => p().previous()}
      />
      <PlayButton
        playing={view.playing}
        size={size === 'lcd' ? 40 : 40}
        state={playState}
        shortcut="Espace"
        disabled={(idle && view.queueLength === 0) || !can.ok || offline}
        disabledReason={offline ? OUTPUT_WAITING_LABEL : can.reason}
        onClick={() => p().toggle()}
      />
      {view.vote ? (
        <VoteSkipButton vote={view.vote} disabled={idle} size="sm" />
      ) : (
        <IconButton
          icon={SkipForward}
          filled
          label={salon ? 'Passer' : 'Suivant'}
          shortcut="Ctrl+→"
          size={36}
          disabled={idle || !can.ok || !view.hasNext}
          disabledReason={can.reason}
          onClick={() => p().next()}
        />
      )}
      {limited ? (
        <span className="eu-player-bar__spacer" aria-hidden="true" />
      ) : (
        <IconButton
          icon={view.repeat === 'one' ? Repeat1 : Repeat}
          label={repeatLabel}
          shortcut="Ctrl+R"
          size={32}
          pressed={view.repeat !== 'off'}
          disabled={idle}
          onClick={() => p().cycleRepeat()}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------- Progression */

function Progress({ view, variant = 'bar' }: { view: PlayerView; variant?: 'bar' | 'lcd' }) {
  const time = usePlaybackTime(view.context);
  const duration = time.durationMs || view.track?.durationMs || 0;
  const disabled = !view.track || !view.playback.ok;
  const slider = (
    <Slider
      className="eu-player-bar__progress"
      kind="progress"
      label="Progression"
      value={Math.min(time.positionMs, duration)}
      max={Math.max(1, duration)}
      step={5000}
      disabled={disabled}
      disabledReason={view.playback.reason}
      valueText={(v) => progressValueText(v, duration)}
      bubble={(v) => formatDuration(v)}
      onCommit={(v) => p().seek(v)}
    />
  );
  if (variant === 'lcd') return slider;
  return (
    <div className="eu-player-bar__timeline">
      <span className="eu-player-bar__time">{formatDuration(time.positionMs)}</span>
      {slider}
      <span className="eu-player-bar__time" data-end="true">
        {formatDuration(duration)}
      </span>
    </div>
  );
}

/* ----------------------------------------------------------------------------------- Volume */

function VolumeControl({ view, top }: { view: PlayerView; top?: boolean }) {
  // Volume replié en icône + popover : fenêtre < 1100 px (DESIGN §4), ou place insuffisante pour le curseur de 96 px
  // (barre en bas < 1360 px ; « écran LCD » de la barre de titre < 1600 px).
  const narrow = useViewport((s) => s.railForced || s.width < (top ? 1600 : 1360));
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const disabled = !view.playback.ok;
  const Icon = view.muted || view.volume === 0 ? VolumeX : view.volume < 0.5 ? Volume1 : Volume2;
  useEffect(() => {
    if (!open) return;
    // Popover ouvert : le focus va au curseur (DESIGN §12.2) ; clic extérieur = fermeture.
    ref.current?.querySelector<HTMLElement>('.eu-volume__popover [role="slider"]')?.focus();
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [open]);
  useEffect(() => {
    if (!narrow) setOpen(false);
  }, [narrow]);
  // Échap ferme le popover et rend le focus au bouton (sans fermer aussi le panneau superposé).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
    buttonRef.current?.focus();
  };
  const slider = (
    <Slider
      className="eu-volume__slider"
      kind="volume"
      label="Volume"
      value={view.muted ? 0 : view.volume}
      max={1}
      step={0.05}
      disabled={disabled}
      disabledReason={view.playback.reason}
      valueText={(v) => `Volume ${formatPercent(v)}`}
      onChange={(v) => p().setVolume(v)}
      onCommit={(v) => p().setVolume(v)}
    />
  );
  return (
    <div ref={ref} className="eu-volume" data-collapsed={narrow || undefined} data-open={open || undefined} onKeyDown={onKeyDown}>
      <IconButton
        ref={buttonRef}
        icon={Icon}
        label={narrow ? 'Volume' : view.muted ? 'Rétablir le son' : 'Couper le son'}
        shortcut={narrow ? undefined : 'Ctrl+M'}
        size={32}
        disabled={disabled}
        disabledReason={view.playback.reason}
        aria-expanded={narrow ? open : undefined}
        aria-controls={narrow && open ? popoverId : undefined}
        onClick={() => (narrow ? setOpen((o) => !o) : p().toggleMute())}
      />
      {narrow ? (
        open && (
          <div id={popoverId} className="eu-volume__popover" role="group" aria-label="Volume">
            {slider}
          </div>
        )
      ) : (
        slider
      )}
    </div>
  );
}

/* ----------------------------------------------------------------------------------- Extras */

function OutputButton({ view }: { view: PlayerView }) {
  const output = useActiveOutput();
  const speaker = useSpeaker((s) => s.enabled);
  const salon = view.context === 'salon';
  const name = salon ? (output ? shortOutputName(output.name) : 'Aucune enceinte') : thisDeviceLabel();
  const Icon = salon ? Speaker : speaker ? Laptop : Headphones;
  return (
    <button
      type="button"
      className="eu-output-btn"
      data-context={view.context}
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

function Extras({ view, variant = 'bottom' }: { view: PlayerView; variant?: 'bottom' | 'top' }) {
  const panelOpen = useUi((s) => s.panelOpen);
  const tab = useUi((s) => s.panelTab);
  return (
    <div className="eu-player-bar__extras">
      <OutputButton view={view} />
      <IconButton
        icon={ListMusic}
        label={view.context === 'salon' ? 'File du Salon' : 'À suivre'}
        shortcut="Ctrl+U"
        size={32}
        pressed={panelOpen && tab === 'queue'}
        onClick={() => useUi.getState().togglePanel('queue')}
      />
      <IconButton icon={MicVocal} label="Paroles" size={32} pressed={panelOpen && tab === 'lyrics'} onClick={() => useUi.getState().togglePanel('lyrics')} />
      <VolumeControl view={view} top={variant === 'top'} />
      <IconButton icon={Maximize2} label="Plein écran" shortcut="Ctrl+Maj+L" size={32} disabled={!view.track} onClick={() => useUi.getState().setFullscreen(true)} />
    </div>
  );
}

/* --------------------------------------------------------------------------------- Barre */

function useProgressVar(ref: React.RefObject<HTMLElement | null>, context: 'local' | 'salon'): void {
  useEffect(() => {
    const update = () => {
      const t = getPlaybackTime(context);
      const v = t.durationMs > 0 ? Math.min(1, t.positionMs / t.durationMs) : 0;
      ref.current?.style.setProperty('--eu-progress', v.toFixed(4));
    };
    update();
    return subscribePlaybackTime(update);
  }, [ref, context]);
}

function barState(view: PlayerView): string {
  if (!view.track) return 'idle';
  return view.status;
}

export function PlayerBar({ variant = 'bottom' }: { variant?: 'bottom' | 'top' }) {
  const view = usePlayerView();
  const ref = useRef<HTMLDivElement>(null);
  useProgressVar(ref, view.context);
  const offline = view.waitingForOutput;
  const common = {
    ref,
    className: 'eu-player-bar',
    role: 'region' as const,
    'aria-label': 'Lecture',
    'data-variant': variant,
    'data-context': view.context,
    'data-state': barState(view),
    'data-output-state': view.context === 'salon' ? (view.outputState ?? undefined) : undefined,
  };

  if (variant === 'top') {
    return (
      <div {...common}>
        <div className="eu-player-bar__controls">
          <Transport view={view} size="lcd" />
        </div>
        <div className="eu-player-bar__lcd">
          {view.track ? (
            <>
              <Cover key={view.track.id} coverId={view.track.coverId} colors={view.track.colors} size={40} radius="xs" className="eu-player-bar__lcd-cover" />
              <div className="eu-player-bar__lcd-meta">
                <span className="eu-player-bar__lcd-title">{view.track.title}</span>
                {/* Sortie hors ligne : le libellé d'attente remplace l'artiste (le chip central de la barre du bas n'a
                    pas la place dans la barre de titre). */}
                {view.outputNotice ? (
                  <span className="eu-player-bar__lcd-status" role="status">
                    {view.outputNotice}
                  </span>
                ) : (
                  <span className="eu-player-bar__lcd-artist">{view.track.artist}</span>
                )}
              </div>
              <LcdTimes view={view} />
              <Progress view={view} variant="lcd" />
            </>
          ) : (
            <span className="eu-player-bar__empty">{offline ? OUTPUT_WAITING_LABEL : 'Rien en lecture'}</span>
          )}
          {view.context === 'salon' && <span className="eu-player-bar__tag">SALON</span>}
        </div>
        <Extras view={view} variant="top" />
      </div>
    );
  }

  return (
    <div {...common}>
      {view.context === 'salon' && <span className="eu-player-bar__tag">SALON</span>}
      <NowPlaying view={view} />
      <div className="eu-player-bar__controls">
        <Transport view={view} />
        {view.error && view.track ? (
          <div className="eu-player-bar__error" role="alert">
            <span>Lecture impossible</span>
            <button type="button" className="eu-btn" data-variant="ghost" data-size="sm" onClick={() => p().play()}>
              <span className="eu-btn__label">Réessayer</span>
            </button>
          </div>
        ) : (
          <Progress view={view} />
        )}
      </div>
      <Extras view={view} />
      {view.outputNotice && (
        <span className="eu-player-bar__waiting" role="status">
          {view.outputNotice}
        </span>
      )}
    </div>
  );
}

function LcdTimes({ view }: { view: PlayerView }) {
  const time = usePlaybackTime(view.context);
  const duration = time.durationMs || view.track?.durationMs || 0;
  return (
    <span className="eu-player-bar__lcd-times" aria-hidden="true">
      <span>{formatDuration(time.positionMs)}</span>
      <span>-{formatDuration(Math.max(0, duration - time.positionMs))}</span>
    </span>
  );
}

/** Mini-lecteur mobile `.eu-mini-player` (64 px au-dessus des onglets). */
export function MiniPlayer() {
  const view = usePlayerView();
  const ref = useRef<HTMLDivElement>(null);
  useProgressVar(ref, view.context);
  if (!view.track) return null;
  const salon = view.context === 'salon';
  const offline = view.waitingForOutput;
  return (
    <div
      ref={ref}
      className="eu-mini-player"
      data-context={view.context}
      data-state={barState(view)}
      data-output-state={salon ? (view.outputState ?? undefined) : undefined}
      role="region"
      aria-label="Lecture"
    >
      <button type="button" className="eu-mini-player__main" aria-label="Ouvrir le lecteur" onClick={() => useUi.getState().setFullscreen(true)}>
        <Cover coverId={view.track.coverId} colors={view.track.colors} size={44} radius="sm" />
        <span className="eu-mini-player__meta">
          <span className="eu-mini-player__title">{view.track.title}</span>
          {view.outputNotice ? (
            <span className="eu-mini-player__status">{view.outputNotice}</span>
          ) : (
            <span className="eu-mini-player__artist">{view.track.artist}</span>
          )}
        </span>
      </button>
      {salon && view.vote ? (
        <VoteSkipButton vote={view.vote} />
      ) : (
        <PlayButton
          playing={view.playing}
          size={40}
          disabled={!view.playback.ok || offline}
          disabledReason={offline ? OUTPUT_WAITING_LABEL : view.playback.reason}
          onClick={() => p().toggle()}
        />
      )}
      <span className="eu-mini-player__progress" aria-hidden="true" />
    </div>
  );
}
