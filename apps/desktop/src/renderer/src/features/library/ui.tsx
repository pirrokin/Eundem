/**
 * Briques d'interface des vues bibliothèque : actions principales (Lire / Ajouter au Salon + Aléatoire), étagères
 * `.eu-shelf`, index A–Z `.eu-alpha-index`, barre de sélection `.eu-selection-bar`, cartes album / artiste / playlist /
 * morceau, état vide « bibliothèque », raccourci Ctrl+F.
 */
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Copy, Library, ListPlus, ListStart, Play, Shuffle, Trash2, Users, X, CirclePlay, TriangleAlert } from 'lucide-react';
import type { Album, Artist, Playlist, QueueContext, Track } from '@eundem/shared';
import { Avatar, Button, Card, Cover, CoverMosaic, EmptyState, IconButton, SplitButton } from '../../components';
import { api } from '../../lib/api';
import { copyText } from '../../lib/dom';
import { errorMessage } from '../../lib/errors';
import { count, formatNumber, sortKey, tracksLabel } from '../../lib/format';
import { qk, queryClient, useServerInfoQuery, useZones } from '../../lib/queries';
import type { MenuItem } from '../../lib/ui-types';
import { usePlayer } from '../../state/player';
import { otherListenersCount, salonCan, useSalonCan } from '../../state/salon';
import { useSpeaker } from '../../state/speaker';
import { toast, useUi } from '../../state/ui';
import { albumMenu, artistMenu, playlistMenu, playlistSubmenu, trackMenu } from './menus';
import './library.css';

const player = () => usePlayer.getState();
export const SPEAKER_REASON = 'Indisponible : Mode Enceinte actif';

type Loader = ReadonlyArray<Track> | (() => Promise<Track[]> | Track[]);

const resolve = (l: Loader): Promise<Track[]> => Promise.resolve(typeof l === 'function' ? l() : [...l]);

function run(load: Loader, fn: (tracks: Track[]) => void): () => void {
  return () => {
    resolve(load).then(
      (tracks) => (tracks.length ? fn(tracks) : toast({ message: 'Aucun morceau à lire.', kind: 'info' })),
      (err: unknown) => toast({ message: errorMessage(err), kind: 'error' }),
    );
  };
}

/* ------------------------------------------------------------- Actions principales */

export interface CollectionActionsProps {
  /** Morceaux déjà chargés, ou chargeur. */
  tracks: Loader;
  source: QueueContext;
  /** « Tout lire » (Favoris). */
  playLabel?: string;
  salonLabel?: string;
  shuffle?: boolean;
  size?: 'md' | 'lg';
  disabled?: boolean;
  disabledReason?: string;
}

/** Perso : « Lire » (primary) · Aléatoire. Salon : « Ajouter au Salon » ▾ (salon) · Aléatoire (DESIGN §7.2, §5.2). */
export function CollectionActions({ tracks, source, playLabel = 'Lire', salonLabel = 'Ajouter au Salon', shuffle = true, size = 'md', disabled, disabledReason }: CollectionActionsProps) {
  const salon = usePlayer((s) => s.context === 'salon');
  const speaker = useSpeaker((s) => s.enabled);
  const enqueue = useSalonCan('enqueue');
  const off = disabled || (salon ? !enqueue.ok : speaker);
  const reason = disabled ? disabledReason : salon ? enqueue.reason : SPEAKER_REASON;
  const play = run(tracks, (t) => player().playTracks(t, 0, { source }));
  const shuffled = run(tracks, (t) => player().playTracks(t, 0, { source, shuffle: true }));
  return (
    <>
      {salon ? (
        <SplitButton
          variant="salon"
          size={size}
          icon={ListPlus}
          label={salonLabel}
          onClick={play}
          disabled={off}
          disabledReason={reason}
          menuLabel="Autres façons d'ajouter au Salon"
          menu={() => salonPlayMenu(tracks, source)}
        />
      ) : (
        <Button variant="primary" size={size} icon={Play} onClick={play} disabled={off} disabledReason={reason}>
          {playLabel}
        </Button>
      )}
      {shuffle && (
        <Button variant="glass" size={size} icon={Shuffle} onClick={shuffled} disabled={off} disabledReason={reason}>
          Aléatoire
        </Button>
      )}
    </>
  );
}

/** Menu du chevron « Ajouter au Salon » ▾ : Lire ensuite dans le Salon · Lire maintenant pour tout le monde… */
export function salonPlayMenu(tracks: Loader, source: QueueContext): MenuItem[] {
  const enqueue = salonCan('enqueue');
  const now = salonCan('playNow');
  const others = otherListenersCount() > 0;
  return [
    { label: 'Lire ensuite dans le Salon', icon: ListStart, disabled: !enqueue.ok, disabledReason: enqueue.reason, onSelect: run(tracks, (t) => player().enqueue(t, 'next', { source, context: 'salon' })) },
    {
      label: 'Lire maintenant pour tout le monde…',
      icon: others ? TriangleAlert : CirclePlay,
      tone: others ? 'warning' : undefined,
      disabled: !now.ok,
      disabledReason: now.reason,
      onSelect: run(tracks, (t) => void player().playNowSalon(t, 0, { source })),
    },
  ];
}

/** Bouton rond / carte : Perso = lire, Salon = ajouter (playTracks applique la règle du contexte). */
export function playCollection(tracks: Loader, source: QueueContext): () => void {
  return run(tracks, (t) => player().playTracks(t, 0, { source }));
}

/* ------------------------------------------------------------------- Chargeurs */

export const loadAlbumTracks = (id: string) => async () => (await queryClient.fetchQuery({ queryKey: qk.album(id), queryFn: () => api.albums.get(id) })).tracks;
export const loadArtistTracks = (id: string) => async () => (await queryClient.fetchQuery({ queryKey: qk.artist(id), queryFn: () => api.artists.get(id) })).topTracks;
export const loadPlaylistTracks = (id: string) => async () =>
  (await queryClient.fetchQuery({ queryKey: qk.playlist(id), queryFn: () => api.playlists.get(id), staleTime: 5_000 })).entries.map((e) => e.track);

/* ------------------------------------------------------------------------ Cartes */

export function AlbumCard({ album, subtitle, badge, current }: { album: Album; subtitle?: ReactNode; badge?: ReactNode; current?: boolean }) {
  return (
    <Card
      kind="album"
      title={album.title}
      subtitle={subtitle ?? album.artist}
      cover={<Cover coverId={album.coverId} colors={album.colors} size={240} alt="" transitionName={`eu-art-${album.id}`} />}
      to={`/album/${album.id}`}
      onPlay={playCollection(loadAlbumTracks(album.id), { type: 'album', id: album.id, name: album.title })}
      menu={() => albumMenu(album)}
      badge={badge}
      current={current}
    />
  );
}

export function ArtistCard({ artist }: { artist: Artist }) {
  return (
    <Card
      kind="artist"
      title={artist.name}
      subtitle={count(artist.albumCount, 'album', 'albums')}
      cover={<Cover coverId={artist.coverId} colors={artist.colors} size={240} radius="round" />}
      to={`/artist/${artist.id}`}
      onPlay={playCollection(loadArtistTracks(artist.id), { type: 'artist', id: artist.id, name: artist.name })}
      menu={() => artistMenu(artist)}
    />
  );
}

export function PlaylistCard({ playlist }: { playlist: Playlist }) {
  return (
    <Card
      kind="playlist"
      title={playlist.name}
      subtitle={
        <span className="eu-card-meta">
          {playlist.isCollaborative && <Users size={12} strokeWidth={2} aria-label="Collaborative" />}
          {playlist.owner ? `par ${playlist.owner.name} · ` : ''}
          {tracksLabel(playlist.trackCount)}
        </span>
      }
      cover={<CoverMosaic coverIds={playlist.coverIds} size={240} />}
      badge={playlist.owner ? <Avatar profile={playlist.owner} size={20} title={`Playlist de ${playlist.owner.name}`} /> : undefined}
      to={`/playlist/${playlist.id}`}
      onPlay={playCollection(loadPlaylistTracks(playlist.id), { type: 'playlist', id: playlist.id, name: playlist.name })}
      menu={() => playlistMenu(playlist)}
    />
  );
}

/** Morceau présenté en carte (étagère « Tes favoris ») : clic = geste par défaut, pochette = album. */
export function TrackCard({ track, list, index, source }: { track: Track; list: Track[]; index: number; source: QueueContext }) {
  return (
    <Card
      kind="album"
      title={track.title}
      subtitle={track.artist}
      cover={<Cover coverId={track.coverId} colors={track.colors} size={240} />}
      onOpen={() => player().activateTrack(list, index, { source })}
      onPlay={() => player().activateTrack(list, index, { source })}
      menu={() => trackMenu([track], { source })}
    />
  );
}

/* ---------------------------------------------------------------------- Étagère */

export interface ShelfProps {
  title: ReactNode;
  /** Nom accessible de la liste. */
  label: string;
  action?: ReactNode;
  children: ReactNode;
  /** 'rows' : « Les plus écoutés » (lignes 2 colonnes × 4). */
  kind?: 'cards' | 'rows';
  className?: string;
}

const SHELF_ITEMS = ':scope > * > .eu-card, :scope > * > .eu-shelf__row';

/**
 * Étagère `.eu-shelf` : défilement horizontal par carte (scroll-snap), flèches de verre au survol. Roving tabindex
 * (DESIGN §6.1) : Tab entre dans l'étagère sur la dernière carte visitée, ←/→ (Début/Fin) s'y déplacent.
 */
export function Shelf({ title, label, action, children, kind = 'cards', className }: ShelfProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const current = useRef(0);
  const [edges, setEdges] = useState({ start: true, end: true });
  const itemsOf = () => Array.from(trackRef.current?.querySelectorAll<HTMLElement>(SHELF_ITEMS) ?? []);
  // Les cartes posent tabIndex=0 elles-mêmes : on corrige le DOM (React ne réécrit pas un attribut inchangé).
  const roving = useCallback(() => {
    const items = Array.from(trackRef.current?.querySelectorAll<HTMLElement>(SHELF_ITEMS) ?? []);
    if (current.current >= items.length) current.current = Math.max(0, items.length - 1);
    items.forEach((el, i) => {
      const t = i === current.current ? 0 : -1;
      if (el.tabIndex !== t) el.tabIndex = t;
    });
  }, []);
  const update = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    const start = el.scrollLeft <= 2;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2;
    setEdges((p) => (p.start === start && p.end === end ? p : { start, end }));
  }, []);
  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    update();
    roving();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    // Cartes ajoutées / retirées (nouvelles données) : bords et tabindex recalculés.
    const mo = new MutationObserver(() => {
      update();
      roving();
    });
    mo.observe(el, { childList: true, subtree: true });
    return () => {
      ro.disconnect();
      mo.disconnect();
    };
  }, [update, roving]);
  const scrollBy = (dir: 1 | -1) => {
    const el = trackRef.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: 'smooth' });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft' && e.key !== 'Home' && e.key !== 'End') return;
    const items = itemsOf();
    const i = items.findIndex((el) => el === document.activeElement);
    if (i < 0) return;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : i + (e.key === 'ArrowRight' ? 1 : -1);
    const next = items[j];
    if (next) {
      e.preventDefault();
      current.current = j;
      roving();
      next.focus();
      next.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  };
  const onFocus = (e: FocusEvent<HTMLDivElement>) => {
    const i = itemsOf().findIndex((el) => el === e.target);
    if (i >= 0 && i !== current.current) {
      current.current = i;
      roving();
    }
  };
  return (
    <section className={['eu-shelf', className].filter(Boolean).join(' ')} data-kind={kind} aria-label={label}>
      <div className="eu-section-header eu-shelf__header">
        <h2 className="eu-section-title">{title}</h2>
        <div className="eu-shelf__tools">
          {action}
          <span className="eu-shelf__arrows">
            <IconButton icon={ChevronLeft} label="Précédents" size={32} shape="circle" disabled={edges.start} onClick={() => scrollBy(-1)} tabIndex={-1} />
            <IconButton icon={ChevronRight} label="Suivants" size={32} shape="circle" disabled={edges.end} onClick={() => scrollBy(1)} tabIndex={-1} />
          </span>
        </div>
      </div>
      <div ref={trackRef} className="eu-shelf__track" role="list" aria-label={label} onScroll={update} onKeyDown={onKeyDown} onFocus={onFocus}>
        {children}
      </div>
    </section>
  );
}

/** Élément d'étagère (largeur de carte fixe, point d'accroche). */
export function ShelfItem({ children }: { children: ReactNode }) {
  return (
    <div className="eu-shelf__item" role="listitem">
      {children}
    </div>
  );
}

/* --------------------------------------------------------------------- Index A–Z */

export const ALPHABET = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

/** Lettre d'index d'un nom (accents ignorés ; chiffres et symboles → « # »). */
export function letterOf(name: string): string {
  const c = sortKey(name).charAt(0).toUpperCase();
  return c >= 'A' && c <= 'Z' ? c : '#';
}

/** Index A–Z collant à droite (16 px) : saut au clic ou au glisser ; lettres absentes atténuées. */
export function AlphaIndex({ present, onJump, label = 'Index alphabétique' }: { present: ReadonlySet<string>; onJump: (letter: string) => void; label?: string }) {
  const dragging = useRef(false);
  const last = useRef('');
  const jumpAt = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const letter = el?.closest<HTMLElement>('[data-letter]')?.dataset.letter;
    if (letter && letter !== last.current && present.has(letter)) {
      last.current = letter;
      onJump(letter);
    }
  };
  return (
    <nav
      className="eu-alpha-index"
      aria-label={label}
      onPointerDown={(e) => {
        dragging.current = true;
        last.current = '';
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        jumpAt(e.clientX, e.clientY);
      }}
      onPointerMove={(e) => dragging.current && jumpAt(e.clientX, e.clientY)}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
    >
      {ALPHABET.map((l) => (
        <button
          key={l}
          type="button"
          className="eu-alpha-index__letter"
          data-letter={l}
          aria-disabled={!present.has(l) || undefined}
          aria-label={l === '#' ? 'Chiffres et symboles' : l}
          tabIndex={-1}
          onClick={() => present.has(l) && onJump(l)}
        >
          {l}
        </button>
      ))}
    </nav>
  );
}

/* --------------------------------------------------------------- Barre de sélection */

/**
 * Vide la sélection de la liste de morceaux de portée `scope` (TrackList garde sa sélection en interne : Échap simulé
 * sur la liste qui porte `data-scope`). Repli : publication effacée si la liste est introuvable.
 */
export function clearTrackSelection(scope: string, opts?: { focusList?: boolean }): void {
  const grid = document.querySelector<HTMLElement>(`.eu-track-list[data-scope="${CSS.escape(scope)}"]`);
  if (grid) {
    grid.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    // La barre disparaît avec son bouton ✕ : le focus revient sur la ligne courante de la liste.
    if (opts?.focusList) grid.querySelector<HTMLElement>('.eu-track-row[tabindex="0"]')?.focus({ preventScroll: true });
  } else if (useUi.getState().selection?.scope === scope) useUi.getState().setSelection(null);
}

/**
 * `.eu-selection-bar` (DESIGN §6.9) : pilule flottante au-dessus du lecteur dès 2 morceaux sélectionnés dans la
 * liste `scope` : « 3 sélectionnés · Lire (Ajouter au Salon) · Lire ensuite · Ajouter à une playlist · Supprimer… · ✕ ».
 */
export function SelectionBar({ scope, source, menuExtra }: { scope: string; source: QueueContext; menuExtra?: { playlistId?: string; entryIds?: (tracks: Track[]) => string[] } }) {
  const selection = useUi((s) => (s.selection?.scope === scope ? s.selection : null));
  const salon = usePlayer((s) => s.context === 'salon');
  const speaker = useSpeaker((s) => s.enabled);
  const enqueue = useSalonCan('enqueue');
  const rootRef = useRef<HTMLDivElement>(null);
  const tracks = selection?.tracks ?? [];
  if (tracks.length < 2) return null;
  const off = salon ? !enqueue.ok : speaker;
  const reason = salon ? enqueue.reason : SPEAKER_REASON;
  const clear = () => clearTrackSelection(scope, { focusList: true });
  const full = trackMenu(tracks, { source, playlistId: menuExtra?.playlistId, entryIds: menuExtra?.entryIds?.(tracks) });
  const del = full.find((i) => 'label' in i && i.kind !== 'label' && i.label.startsWith('Supprimer'));
  const host = document.querySelector('.eu-app') ?? document.body;
  return createPortal(
    <div ref={rootRef} className="eu-selection-bar" role="toolbar" aria-label="Sélection">
      <span className="eu-selection-bar__count" aria-live="polite">
        {count(tracks.length, 'sélectionné', 'sélectionnés')}
      </span>
      <span className="eu-selection-bar__sep" aria-hidden="true" />
      {salon ? (
        <Button variant="salon" size="sm" icon={ListPlus} disabled={off} disabledReason={reason} onClick={() => player().addToSalon(tracks, { source })}>
          Ajouter au Salon
        </Button>
      ) : (
        <Button variant="primary" size="sm" icon={Play} disabled={off} disabledReason={reason} onClick={() => player().playTracks(tracks, 0, { source })}>
          Lire
        </Button>
      )}
      <Button variant="ghost" size="sm" icon={ListStart} disabled={off} disabledReason={reason} onClick={() => player().enqueue(tracks, 'next', { source })}>
        {salon ? 'Lire ensuite dans le Salon' : 'Lire ensuite'}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        icon={ListPlus}
        aria-haspopup="menu"
        onClick={(e) => {
          const items = playlistSubmenu(() => tracks, menuExtra?.playlistId)();
          const r = e.currentTarget.getBoundingClientRect();
          useUi.getState().openMenu({ items, anchor: { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, placement: 'top-start' }, label: 'Ajouter à une playlist', returnFocus: e.currentTarget });
        }}
      >
        Ajouter à une playlist
      </Button>
      {del && 'onSelect' in del && (
        <Button variant="ghost" size="sm" icon={Trash2} disabled={del.disabled} disabledReason={del.disabledReason} onClick={() => del.onSelect?.()}>
          Supprimer…
        </Button>
      )}
      <IconButton icon={X} label="Vider la sélection" shortcut="Échap" size={28} shape="circle" onClick={clear} />
    </div>,
    host,
  );
}

/* --------------------------------------------------------------------- États vides */

/** « Ta bibliothèque est vide » + « Copier le chemin » (chemin réseau de la zone d'envoi, §10.4). */
export function LibraryEmpty() {
  const info = useServerInfoQuery().data;
  const zones = useZones(false).data;
  const hint = zones?.find((z) => z.isUploadTarget)?.accessHint ?? info?.accessHints[0] ?? null;
  return (
    <EmptyState
      icon={Library}
      title="Ta bibliothèque est vide"
      text={
        hint
          ? `Glisse des fichiers audio dans cette fenêtre, ou copie-les dans ${hint} : ils apparaîtront à la prochaine analyse.`
          : 'Glisse des fichiers audio dans cette fenêtre : ils apparaîtront à la prochaine analyse.'
      }
      action={
        hint
          ? {
              label: 'Copier le chemin',
              icon: Copy,
              onClick: () => void copyText(hint).then((ok) => toast(ok ? { message: 'Chemin copié', kind: 'success' } : { message: 'Impossible de copier.', kind: 'error' })),
            }
          : undefined
      }
    />
  );
}

/* ---------------------------------------------------------------------- Ctrl+F, F2 */

/** Ctrl+F (événement « eu:filter ») → focus du champ de filtre de la vue. */
export function useFilterShortcut(ref: RefObject<HTMLInputElement | null>): void {
  useEffect(() => {
    const on = () => {
      ref.current?.focus();
      ref.current?.select();
    };
    window.addEventListener('eu:filter', on);
    return () => window.removeEventListener('eu:filter', on);
  }, [ref]);
}

/** Sous-titre de page « 812 albums ». */
export function countLabel(n: number, singular: string, plural: string): string {
  return n > 0 ? count(n, singular, plural) : `0 ${singular}`;
}

export { formatNumber };
