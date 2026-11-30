/**
 * Lecteur plein écran + paroles (DESIGN §6.14), rendu en surcouche quand `useUi().fullscreen` est vrai ; Échap le
 * referme (raccourci global), F11 bascule le plein écran système, − / + règlent la synchro des paroles.
 *  Barre du haut (zone de drag) : Réduire · pastille de contexte · « Synchro · +0,0 s [−] [+] » · bascules Paroles / File.
 *  Colonne gauche : pochette (View Transition `eu-now-art`, envol des réactions), titre, artiste, cœur, ⋯, progression,
 *  contrôles 36 / 40 / 64 / 40 / 36, volume, pilule de sortie ; en Salon « Ajouté par », réactions et vote.
 *  Colonne droite : paroles `.eu-lyrics` (ou les 5 prochains morceaux sans paroles), ou la file.
 *  Souris immobile 3 s : chrome et curseur masqués. < 1100 px : une colonne. Mobile : feuille avec onglets
 *  « Lecture · Paroles · File », glisser vers le bas pour fermer.
 */
import './fullscreen.css';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Link } from 'react-router';
import { ChevronDown, Heart, ListMusic, MicVocal, MoreHorizontal } from 'lucide-react';
import { IconButton } from '../../components/Button';
import { ContextPill } from '../../components/ContextPill';
import { Cover } from '../../components/Cover';
import { EmptyState } from '../../components/Feedback';
import { Segmented } from '../../components/Field';
import { openMenuFromButton } from '../../components/Menu';
import { formatDuration } from '../../lib/format';
import { toggleFavorite } from '../../state/library';
import { usePlayer } from '../../state/player';
import { usePlayerView } from '../../state/playerView';
import { getPlaybackTime, subscribePlaybackTime } from '../../state/position';
import { useSalon } from '../../state/salon';
import { useUi } from '../../state/ui';
import { useIsMobile, useViewport } from '../../state/viewport';
import { ArtBackdrop, useIdle } from '../../features/salon/ArtBackdrop';
import { AddedBy } from '../../features/salon/common';
import { OutputPill, Progress, ReactionLayer, ReactionsBar, Transport, VolumeRow } from '../../features/salon/controls';
import { Lyrics, LyricsOffset } from '../../features/salon/Lyrics';
import { nowPlayingMenu } from '../../features/salon/NowCard';
import { LocalQueueSection, SalonQueueList } from '../../features/salon/QueueList';

type Pane = 'lyrics' | 'queue' | 'none';
type MobileTab = 'play' | 'lyrics' | 'queue';

const close = () => useUi.getState().setFullscreen(false);

/** Les 5 prochains morceaux (colonne droite quand le morceau n'a pas de paroles). */
function UpNextPreview() {
  const ctx = usePlayer((s) => s.context);
  const salonQueue = useSalon((s) => s.session?.queue);
  const upNext = usePlayer((s) => s.upNext);
  const queue = usePlayer((s) => s.queue);
  const items = ctx === 'salon' ? (salonQueue ?? []).slice(0, 5).map((e) => ({ id: e.id, track: e.track })) : [...upNext, ...queue].slice(0, 5).map((i) => ({ id: i.uid, track: i.track }));
  if (items.length === 0) return null;
  return (
    <div className="eu-fullscreen__upnext">
      <p className="eu-fullscreen__upnext-label">Ensuite</p>
      <ol>
        {items.map(({ id, track }) => (
          <li key={id}>
            <Cover coverId={track.coverId} colors={track.colors} size={48} radius="xs" />
            <span className="eu-fullscreen__upnext-meta">
              <span className="eu-fullscreen__upnext-title">{track.title}</span>
              <span className="eu-fullscreen__upnext-artist">{track.artist}</span>
            </span>
            <span className="eu-fullscreen__upnext-duration">{formatDuration(track.durationMs)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function QueuePane() {
  const ctx = usePlayer((s) => s.context);
  const upNext = usePlayer((s) => s.upNext);
  const queue = usePlayer((s) => s.queue);
  if (ctx === 'salon') {
    return (
      <div className="eu-fullscreen__queue">
        <p className="eu-fullscreen__upnext-label">File du Salon</p>
        <SalonQueueList variant="panel" />
      </div>
    );
  }
  const all = [...upNext, ...queue];
  return (
    <div className="eu-fullscreen__queue">
      <p className="eu-fullscreen__upnext-label">À suivre</p>
      {all.length === 0 ? (
        <EmptyState icon={ListMusic} title="Rien à suivre" text="Les morceaux ajoutés avec « Lire ensuite » apparaîtront ici." />
      ) : (
        <>
          {upNext.length > 0 && <LocalQueueSection items={upNext} section="upNext" label="Ensuite" />}
          {queue.length > 0 && <LocalQueueSection items={queue} section="queue" label="À suivre" />}
        </>
      )}
    </div>
  );
}

export function FullscreenPlayer() {
  const view = usePlayerView();
  const t = view.track;
  const salon = view.context === 'salon';
  const mobile = useIsMobile();
  const narrow = useViewport((s) => s.width < 1100);
  const idle = useIdle(3000);
  const [pane, setPane] = useState<Pane>('lyrics');
  const [mtab, setMtab] = useState<MobileTab>('play');
  const [synced, setSynced] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const onSynced = useCallback((v: boolean) => setSynced(v), []);

  // --eu-progress (0–1) à 4 Hz sur la surcouche, sans re-rendu.
  useEffect(() => {
    const update = () => {
      const time = getPlaybackTime(view.context);
      const v = time.durationMs > 0 ? Math.min(1, time.positionMs / time.durationMs) : 0;
      rootRef.current?.style.setProperty('--eu-progress', v.toFixed(4));
    };
    update();
    return subscribePlaybackTime(update);
  }, [view.context]);

  // Focus initial sur « Réduire le lecteur » (dialogue).
  useEffect(() => {
    rootRef.current?.querySelector<HTMLElement>('.eu-fullscreen__close')?.focus();
  }, []);

  // Mobile : glisser vers le bas (> 120 px ou 0,5 px/ms) ferme la feuille.
  const drag = useRef<{ y: number; t: number } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!mobile || (e.target as Element).closest('button, a, [role="slider"], .eu-lyrics__scroller, .eu-queue')) return;
    drag.current = { y: e.clientY, t: performance.now() };
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current || !rootRef.current) return;
    const dy = Math.max(0, e.clientY - drag.current.y);
    rootRef.current.style.transform = dy ? `translateY(${dy}px)` : '';
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current || !rootRef.current) return;
    const dy = e.clientY - drag.current.y;
    const v = dy / Math.max(1, performance.now() - drag.current.t);
    drag.current = null;
    rootRef.current.style.transform = '';
    if (dy > 120 || v > 0.5) close();
  };

  const showSide = !mobile && pane !== 'none';
  const layout = mobile ? 'mobile' : narrow || !showSide ? 'stack' : 'split';

  const main = t ? (
    <div className="eu-fullscreen__main">
      <div className="eu-fullscreen__art">
        <Cover key={t.id} coverId={t.coverId} colors={t.colors} size={mobile ? 360 : narrow && showSide ? 96 : 440} radius="hero" eager transitionName="eu-now-art" />
        {salon && <ReactionLayer />}
      </div>
      <div className="eu-fullscreen__meta">
        <div className="eu-fullscreen__titles">
          <Link to={`/album/${t.albumId}`} className="eu-fullscreen__title" onClick={close} title={t.title}>
            {t.title}
          </Link>
          <Link to={`/artist/${t.artistId}`} className="eu-fullscreen__artist" onClick={close}>
            {t.artist}
          </Link>
        </div>
        <IconButton
          icon={Heart}
          filled={t.favorite}
          pressed={t.favorite}
          shape="circle"
          size={40}
          label={t.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris'}
          shortcut="Ctrl+D"
          className="eu-fullscreen__like"
          onClick={() => void toggleFavorite(t)}
        />
        <IconButton icon={MoreHorizontal} label="Plus d'actions" size={40} shape="circle" onClick={(e) => openMenuFromButton(e, nowPlayingMenu(view), t.title)} />
      </div>
      {salon && view.entry && (
        <p className="eu-fullscreen__added">
          Ajouté par <AddedBy entry={view.entry} size={20} />
        </p>
      )}
      <Progress view={view} className="eu-fullscreen__progress" />
      <div className="eu-fullscreen__controls">
        <Transport view={view} variant="full" playSize={64} />
      </div>
      {salon && <ReactionsBar size={mobile ? 44 : 40} className="eu-fullscreen__reactions" />}
      <div className="eu-fullscreen__extras">
        <VolumeRow view={view} className="eu-fullscreen__volume" />
        <OutputPill context={view.context} />
      </div>
    </div>
  ) : (
    <div className="eu-fullscreen__main" data-empty="true">
      <EmptyState icon={ListMusic} title="Rien en lecture" text="Lance un morceau : il s'affichera ici en grand, avec ses paroles." />
    </div>
  );

  const lyrics = <Lyrics variant="fullscreen" listenShortcut onSynced={onSynced} emptyExtra={<UpNextPreview />} />;

  return (
    <div
      ref={rootRef}
      className="eu-fullscreen"
      role="dialog"
      aria-modal="true"
      aria-label="Lecteur plein écran"
      data-context={view.context}
      data-idle={idle || undefined}
      data-layout={layout}
      data-pane={mobile ? mtab : pane}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
    >
      <ArtBackdrop className="eu-fullscreen__bg" coverId={t?.coverId} />
      <div className="eu-fullscreen__top">
        {mobile && <span className="eu-fullscreen__handle" aria-hidden="true" />}
        <IconButton icon={ChevronDown} label="Réduire le lecteur" shortcut="Échap" size={32} className="eu-fullscreen__close" onClick={close} />
        <ContextPill compact={mobile} />
        <div className="eu-fullscreen__center">{t && synced && (mobile ? mtab === 'lyrics' : pane === 'lyrics') && <LyricsOffset trackId={t.id} />}</div>
        {!mobile && (
          <div className="eu-fullscreen__toggles">
            <IconButton icon={MicVocal} label="Paroles" size={32} pressed={pane === 'lyrics'} onClick={() => setPane((p) => (p === 'lyrics' ? 'none' : 'lyrics'))} />
            <IconButton icon={ListMusic} label="File" size={32} pressed={pane === 'queue'} onClick={() => setPane((p) => (p === 'queue' ? 'none' : 'queue'))} />
          </div>
        )}
      </div>
      {mobile && (
        <div className="eu-fullscreen__tabs">
          <Segmented<MobileTab>
            options={[
              { value: 'play', label: 'Lecture' },
              { value: 'lyrics', label: 'Paroles' },
              { value: 'queue', label: 'File' },
            ]}
            value={mtab}
            onChange={setMtab}
            label="Lecteur"
            asTabs
            size="sm"
          />
        </div>
      )}
      <div className="eu-fullscreen__body">
        {mobile ? (
          <>
            {mtab === 'play' && main}
            {mtab === 'lyrics' && <div className="eu-fullscreen__side">{lyrics}</div>}
            {mtab === 'queue' && (
              <div className="eu-fullscreen__side">
                <QueuePane />
              </div>
            )}
          </>
        ) : (
          <>
            {main}
            {showSide && <div className="eu-fullscreen__side">{pane === 'lyrics' ? lyrics : <QueuePane />}</div>}
          </>
        )}
      </div>
    </div>
  );
}
