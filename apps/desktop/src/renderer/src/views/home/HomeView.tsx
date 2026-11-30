/**
 * Accueil (DESIGN §6.1) : salutation ; carte « Salon en direct » `.eu-salon-banner` ; étagères `.eu-shelf` d'après
 * `HomeFeed` (Écoutés récemment, Ajouts récents, Tes favoris, Les plus écoutés en lignes 2 × 4, Tes artistes,
 * À redécouvrir, Au hasard avec RefreshCw).
 */
import { useNavigate } from 'react-router';
import { Headphones, ListPlus, RefreshCw, Speaker, TriangleAlert } from 'lucide-react';
import type { QueueContext, Track } from '@eundem/shared';
import { Avatar, AvatarStack, Button, Cover, Equalizer, IconButton, Skeleton, useContextMenu } from '../../components';
import { formatDuration, greeting } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useHome } from '../../lib/queries';
import { usePlayer, usePlayingTrackId } from '../../state/player';
import { useCurrentProfile } from '../../state/profiles';
import { shortOutputName, useActiveOutput, usePresence, useSalon } from '../../state/salon';
import { trackMenu } from '../../features/library/menus';
import { AlbumCard, ArtistCard, LibraryEmpty, Shelf, ShelfItem, TrackCard } from '../../features/library/ui';
import { LoadError } from '../library/common';
import './home.css';

const SOURCE: QueueContext = { type: 'home', name: 'Accueil' };

export function HomeView() {
  const navigate = useNavigate();
  const me = useCurrentProfile();
  const { data, isPending, isError, error, refetch, isFetching } = useHome();
  const skeleton = useDelayedFlag(isPending, 150);
  const empty =
    !!data &&
    !data.recentlyAdded.length &&
    !data.recentlyPlayed.length &&
    !data.randomAlbums.length &&
    !data.mostPlayed.length &&
    !data.topArtists.length;

  return (
    <div className="eu-page eu-home" data-route="home">
      <h1 className="eu-home__greeting">{greeting(me?.name ?? null)}</h1>
      <SalonBanner />
      {isPending ? (
        skeleton && <ShelvesSkeleton />
      ) : !data ? (
        isError ? <LoadError error={error} onRetry={() => void refetch()} /> : null
      ) : empty ? (
        <LibraryEmpty />
      ) : (
        <>
          {data.recentlyPlayed.length > 0 && (
            <Shelf title="Écoutés récemment" label="Écoutés récemment">
              {data.recentlyPlayed.map((a) => (
                <ShelfItem key={a.id}>
                  <AlbumCard album={a} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.recentlyAdded.length > 0 && (
            <Shelf title="Ajouts récents" label="Ajouts récents" action={<ShowAll onClick={() => navigate('/library/recent')} />}>
              {data.recentlyAdded.map((a) => (
                <ShelfItem key={a.id}>
                  <AlbumCard album={a} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.favorites.length > 0 && (
            <Shelf title="Tes favoris" label="Tes favoris" action={<ShowAll onClick={() => navigate('/library/favorites')} />}>
              {data.favorites.map((t, i) => (
                <ShelfItem key={t.id}>
                  <TrackCard track={t} list={data.favorites} index={i} source={{ type: 'favorites', name: 'Favoris' }} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.mostPlayed.length > 0 && (
            <Shelf title="Les plus écoutés" label="Les plus écoutés" kind="rows">
              {data.mostPlayed.slice(0, 8).map((t, i, list) => (
                <ShelfItem key={t.id}>
                  <MostPlayedRow track={t} rank={i + 1} list={list} index={i} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.topArtists.length > 0 && (
            <Shelf title="Tes artistes" label="Tes artistes" action={<ShowAll onClick={() => navigate('/library/artists')} />}>
              {data.topArtists.map((a) => (
                <ShelfItem key={a.id}>
                  <ArtistCard artist={a} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.rediscover.length > 0 && (
            <Shelf title="À redécouvrir" label="À redécouvrir">
              {data.rediscover.map((a) => (
                <ShelfItem key={a.id}>
                  <AlbumCard album={a} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
          {data.randomAlbums.length > 0 && (
            <Shelf
              title="Au hasard"
              label="Au hasard"
              action={<IconButton icon={RefreshCw} label="Autres albums au hasard" size={32} shape="circle" onClick={() => void refetch()} aria-busy={isFetching || undefined} />}
            >
              {data.randomAlbums.map((a) => (
                <ShelfItem key={a.id}>
                  <AlbumCard album={a} />
                </ShelfItem>
              ))}
            </Shelf>
          )}
        </>
      )}
    </div>
  );
}

function ShowAll({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="eu-section-header__link" onClick={onClick}>
      Tout afficher
    </button>
  );
}

function MostPlayedRow({ track, rank, list, index }: { track: Track; rank: number; list: Track[]; index: number }) {
  const playing = usePlayingTrackId();
  const isCurrent = playing.trackId === track.id;
  const ctx = useContextMenu(() => trackMenu([track], { source: SOURCE }), track.title);
  return (
    <button
      type="button"
      className="eu-shelf__row"
      data-playing={isCurrent || undefined}
      onClick={() => usePlayer.getState().activateTrack(list, index, { source: SOURCE })}
      aria-label={`${track.title}, ${track.artist}`}
      {...ctx}
    >
      <span className="eu-shelf__rank">{isCurrent ? <Equalizer playing={playing.playing} tone={playing.context === 'salon' ? 'salon' : undefined} /> : rank}</span>
      <span className="eu-shelf__row-cover">
        <Cover coverId={track.coverId} colors={track.colors} size={48} radius="xs" />
      </span>
      <span className="eu-shelf__row-text">
        <span className="eu-shelf__row-title">{track.title}</span>
        <span className="eu-shelf__row-sub">{track.artist}</span>
      </span>
      <span className="eu-shelf__row-meta">{formatDuration(track.durationMs)}</span>
    </button>
  );
}

/* ---------------------------------------------------------------- Carte Salon */

function SalonBanner() {
  const navigate = useNavigate();
  const session = useSalon((s) => s.session);
  const context = usePlayer((s) => s.context);
  const output = useActiveOutput();
  const presence = usePresence();
  const me = useCurrentProfile();
  if (!session) return null;
  const cur = session.current;
  const outName = output ? shortOutputName(output.name) : null;
  const busy = session.outputState === 'busy';
  const offline = session.outputState === 'offline' || busy;
  const status = session.playback.status;
  const live = !!cur && status === 'playing';
  const label = busy ? 'Salon · enceinte occupée' : offline ? 'Salon · enceinte hors ligne' : !cur ? 'Salon' : live ? 'Salon · en direct' : 'Salon · en pause';
  const offlineText = busy ? `${outName ?? "L'enceinte du Salon"} est occupée par une autre appli.` : "L'enceinte du Salon est hors ligne. La file est conservée.";
  const addedBy = cur?.origin === 'autoplay' ? 'Lecture auto' : cur?.addedBy ? (cur.addedBy.id === me?.id ? 'Toi' : cur.addedBy.name) : null;
  const goAdd = () => {
    navigate('/salon');
    let tries = 10;
    const focus = () => {
      const el = document.querySelector<HTMLInputElement>('.eu-salon-add input');
      if (el) el.focus();
      else if (tries-- > 0) requestAnimationFrame(focus);
    };
    requestAnimationFrame(focus);
  };

  return (
    <section className="eu-salon-banner" data-state={offline ? 'offline' : cur ? (live ? 'playing' : 'paused') : 'idle'} aria-label="Salon">
      <div className="eu-salon-banner__art">
        {cur ? <Cover coverId={cur.track.coverId} colors={cur.track.colors} size={112} radius="sm" /> : <div className="eu-salon-banner__glyph" aria-hidden="true"><Speaker size={40} strokeWidth={1.5} /></div>}
      </div>
      <div className="eu-salon-banner__body">
        <div className="eu-salon-banner__label">
          {offline ? <TriangleAlert size={12} strokeWidth={2.25} aria-hidden="true" /> : live && <span className="eu-salon-banner__dot" aria-hidden="true" />}
          {label}
          {outName && !offline && <span className="eu-salon-banner__output"> · {outName}</span>}
        </div>
        {cur ? (
          <>
            <div className="eu-salon-banner__title">{cur.track.title}</div>
            <div className="eu-salon-banner__artist">{cur.track.artist}</div>
            {addedBy && (
              <div className="eu-salon-banner__added">
                Ajouté par {cur.addedBy && cur.origin !== 'autoplay' && <Avatar profile={cur.addedBy} size={18} decorative />} {addedBy}
              </div>
            )}
          </>
        ) : (
          <p className="eu-salon-banner__calm">
            {offline
              ? offlineText
              : `Le Salon est calme. Ajoute un morceau pour lancer la musique${outName ? ` sur ${outName}` : ''}.`}
          </p>
        )}
        {cur && offline && <p className="eu-salon-banner__calm">{offlineText}</p>}
      </div>
      <div className="eu-salon-banner__side">
        {presence.people.length > 0 && <AvatarStack profiles={presence.people} size={24} label={`${presence.people.length} à l'écoute dans le Salon`} />}
        <div className="eu-salon-banner__actions">
          {context === 'salon' ? (
            <Button variant="salon" icon={Speaker} onClick={() => navigate('/salon')}>
              Ouvrir le Salon
            </Button>
          ) : (
            <Button variant="salon" icon={Headphones} onClick={() => usePlayer.getState().setContext('salon')}>
              Rejoindre le Salon
            </Button>
          )}
          <Button variant="glass" icon={ListPlus} onClick={goAdd}>
            Ajouter des morceaux
          </Button>
        </div>
      </div>
    </section>
  );
}

function ShelvesSkeleton() {
  return (
    <div aria-busy="true" aria-label="Chargement…">
      {[0, 1].map((s) => (
        <div key={s} className="eu-shelf">
          <Skeleton width={200} height={22} className="eu-home__skeleton-title" />
          <div className="eu-shelf__track">
            {Array.from({ length: 7 }, (_, i) => (
              <div key={i} className="eu-shelf__item">
                <Skeleton className="eu-home__skeleton-cover" />
                <Skeleton width="70%" height={12} className="eu-home__skeleton-line" />
                <Skeleton width="45%" height={10} className="eu-home__skeleton-line" />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

