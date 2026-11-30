/**
 * Carte « En cours » du Salon `.eu-salon-now` (DESIGN §6.2) : pochette (envol des réactions), titre, artiste,
 * « Ajouté par ◉ Léa · il y a 3 min », progression (lecture seule sans droit), contrôles autorisés (Précédent ·
 * Lecture/Pause · Passer ou Voter pour passer), réactions, volume du Salon (droit `playback` et sortie avec volume).
 * Glisser des morceaux sur la carte = « Lire ensuite dans le Salon » (§8.2). Variante compacte (< 1200 px, panneau).
 */
import { useState, type DragEvent } from 'react';
import { Link } from 'react-router';
import { Disc3, Heart, Mic2, MoreHorizontal, SkipForward, SmilePlus } from 'lucide-react';
import { IconButton } from '../../components/Button';
import { Cover, GeneratedCover } from '../../components/Cover';
import { openMenuFromButton, useContextMenu } from '../../components/Menu';
import { draggedTracks, isTrackDrag } from '../../lib/dnd';
import { REACTION_LIST } from '../../lib/reactions';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { navigate } from '../../lib/navigation';
import { toggleFavorite } from '../../state/library';
import { usePlayer } from '../../state/player';
import { OUTPUT_WAITING_LABEL, usePlayerView, type PlayerView } from '../../state/playerView';
import { useActiveOutput, useSalonCan } from '../../state/salon';
import { useUi } from '../../state/ui';
import { AddedBy, playlistSubmenu } from './common';
import { Progress, ReactionLayer, ReactionsBar, Transport, VolumeRow } from './controls';

/** Menu du morceau en cours (DESIGN §8.1). */
export function nowPlayingMenu(view: PlayerView): MenuItem[] {
  const t = view.track;
  if (!t) return [];
  const p = usePlayer.getState();
  const items: MenuItem[] = [];
  if (view.context === 'salon') {
    items.push(
      view.vote
        ? { label: view.vote.voted ? 'Retirer mon vote' : 'Voter pour passer', icon: SkipForward, onSelect: () => p.voteSkip() }
        : { label: 'Passer', icon: SkipForward, disabled: !view.playback.ok, disabledReason: view.playback.reason, onSelect: () => p.next() },
      {
        label: 'Réagir',
        icon: SmilePlus,
        submenu: REACTION_LIST.map((r, i) => ({ label: `${r.emoji}  ${r.label}`, shortcut: String(i + 1), onSelect: () => p.react(r.emoji) })),
      },
      SEPARATOR,
    );
  }
  items.push(
    { label: t.favorite ? 'Retirer des favoris' : 'Ajouter aux favoris', icon: Heart, shortcut: 'Ctrl+D', onSelect: () => void toggleFavorite(t) },
    { label: 'Ajouter à une playlist', submenu: playlistSubmenu([t]) },
    { label: "Aller à l'album", icon: Disc3, onSelect: () => navigate(`/album/${t.albumId}`) },
    { label: "Aller à l'artiste", icon: Mic2, onSelect: () => navigate(`/artist/${t.artistId}`) },
    { label: 'Afficher les paroles', onSelect: () => useUi.getState().setFullscreen(true) },
  );
  return items;
}

const JOIN_REASON = 'Rejoins le Salon pour le piloter';

export function SalonNowCard({ compact, mobile }: { compact?: boolean; mobile?: boolean }) {
  const salonView = usePlayerView('salon');
  const locked = usePlayer((s) => s.context !== 'salon');
  // En écoute perso, la carte montre le Salon mais le transport (qui suit le contexte actif) est verrouillé.
  const view: PlayerView = locked ? { ...salonView, playback: { ok: false, reason: JOIN_REASON }, shuffleAllowed: { ok: false, reason: JOIN_REASON } } : salonView;
  const output = useActiveOutput();
  const enqueue = useSalonCan('enqueue');
  const [drop, setDrop] = useState<'valid' | 'invalid' | null>(null);
  const t = view.track;
  const ctx = useContextMenu(() => nowPlayingMenu(view), t?.title);
  const salon = view.context === 'salon';

  const onDragOver = (e: DragEvent<HTMLElement>) => {
    if (!isTrackDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = enqueue.ok ? 'copy' : 'none';
    setDrop(enqueue.ok ? 'valid' : 'invalid');
  };
  const onDrop = (e: DragEvent<HTMLElement>) => {
    setDrop(null);
    if (!isTrackDrag(e)) return;
    e.preventDefault();
    const tracks = draggedTracks();
    if (tracks?.length && enqueue.ok) usePlayer.getState().enqueue(tracks, 'next', { context: 'salon' });
  };

  return (
    <section
      className="eu-salon-now"
      data-compact={compact || undefined}
      data-mobile={mobile || undefined}
      data-drop={drop ?? undefined}
      data-state={t ? view.status : 'idle'}
      data-tooltip={drop === 'invalid' ? enqueue.reason : undefined}
      aria-label="En cours"
      onDragOver={onDragOver}
      onDragLeave={() => setDrop(null)}
      onDrop={onDrop}
      {...ctx}
    >
      <div className="eu-salon-now__art">
        {t ? (
          <button type="button" className="eu-salon-now__art-btn" aria-label="Plein écran et paroles" data-tooltip="Plein écran" data-shortcut="Ctrl+Maj+L" onClick={() => useUi.getState().setFullscreen(true)}>
            <Cover key={t.id} coverId={t.coverId} colors={t.colors} size={compact ? 120 : 360} radius="hero" eager />
          </button>
        ) : (
          <GeneratedCover kind="salon" radius="hero" />
        )}
        {salon && <ReactionLayer />}
        {drop === 'valid' && <span className="eu-salon-now__drop">Lire ensuite</span>}
      </div>
      <div className="eu-salon-now__body">
        <div className="eu-salon-now__head">
          <div className="eu-salon-now__titles">
            {t ? (
              <>
                <Link to={`/album/${t.albumId}`} className="eu-salon-now__title" title={t.title}>
                  {t.title}
                </Link>
                <Link to={`/artist/${t.artistId}`} className="eu-salon-now__artist">
                  {t.artist}
                </Link>
              </>
            ) : (
              <>
                <span className="eu-salon-now__title" data-empty="true">
                  Rien en lecture
                </span>
                <span className="eu-salon-now__artist">Ajoute un morceau pour lancer la musique{output ? ` sur ${output.name.split('·').pop()?.trim()}` : ''}.</span>
              </>
            )}
          </div>
          {t && <IconButton icon={MoreHorizontal} label="Plus d'actions" size={32} onClick={(e) => openMenuFromButton(e, nowPlayingMenu(view), t.title)} />}
        </div>
        {view.entry && salon && (
          <p className="eu-salon-now__added">
            Ajouté par <AddedBy entry={view.entry} size={20} withTime />
          </p>
        )}
        {t && <Progress view={view} className="eu-salon-now__progress" />}
        {view.waitingForOutput && (
          <p className="eu-salon-now__waiting" role="status">
            {OUTPUT_WAITING_LABEL}
          </p>
        )}
        <Transport view={view} variant="card" playSize={mobile ? 64 : 56} />
        {salon && <ReactionsBar size={mobile ? 44 : 40} disabled={!t} className="eu-salon-now__reactions" />}
        {salon && view.playback.ok && output?.supportsVolume && !compact && <VolumeRow view={view} className="eu-salon-now__volume" />}
      </div>
    </section>
  );
}
