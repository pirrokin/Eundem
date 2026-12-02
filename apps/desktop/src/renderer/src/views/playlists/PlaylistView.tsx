/**
 * Playlist (DESIGN §6.11) : héros « PLAYLIST » ; titre modifiable en ligne par le propriétaire (clic ou F2, Entrée
 * valide, Échap annule) ; description (« Ajouter une description ») ; « par ◉ Léa · 34 morceaux · 2 h 10 min » ;
 * interrupteur « Collaborative ». Actions : Lire / Ajouter au Salon · Aléatoire · « Tout envoyer au Salon » · ⋯.
 * Réordonner par glisser (ou Alt+↑/↓) seulement en tri « Ordre de la playlist », par le propriétaire ou tout le monde
 * si collaborative ; Suppr retire ; dépôt de morceaux à la position visée ; « Suggestions » en bas.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Ellipsis, ListMusic, ListPlus, Plus, SearchX } from 'lucide-react';
import type { PlaylistDetail, PlaylistEntry, QueueContext, Track } from '@eundem/shared';
import { Avatar, Button, CoverMosaic, EmptyState, Hero, IconButton, ListPanel, SearchField, SectionHeader, Select, Switch, TrackList, openMenuFromButton, useContextMenu } from '../../components';
import type { TrackColumn, TrackRow } from '../../components';
import { api } from '../../lib/api';
import { draggedTracks, isTrackDrag } from '../../lib/dnd';
import { errorMessage } from '../../lib/errors';
import { formatDuration, formatDurationText, quote, sortKey, tracksLabel } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { qk, queryClient, usePlaylist, useTracks } from '../../lib/queries';
import { addToPlaylist, canEditPlaylist } from '../../state/library';
import { usePlayer } from '../../state/player';
import { useSalonCan } from '../../state/salon';
import { usePageArt as usePageArtRaw } from '../../state/theme';
import { toast, useUi } from '../../state/ui';
import { useIsMobile } from '../../state/viewport';
import { RowCover, showCoverViewer } from '../../features/library/dialogs';
import { canManagePlaylist, editPlaylistDescription, playlistMenu, removeFromPlaylist, setPlaylistCollaborative, trackMenu } from '../../features/library/menus';
import { CollectionActions, SelectionBar, playCollection, useFilterShortcut } from '../../features/library/ui';
import { HeroSkeleton } from '../library/AlbumView';
import { NotFound } from '../library/common';
import './playlists.css';

type PlSort = 'order' | 'title' | 'artist' | 'album' | 'added';
type Drop = { key: string; pos: 'before' | 'after' } | { key: null; pos: 'end' } | null;

const REORDER_HINT = 'Trie par ordre de la playlist pour réordonner';

export function PlaylistView() {
  const { id = '' } = useParams();
  const { data: playlist, isPending, isError, error } = usePlaylist(id);
  const skeleton = useDelayedFlag(isPending, 150);
  usePageArt(playlist);
  if (isError) return <NotFound route="playlist" error={error} what="Cette playlist" />;
  if (!playlist) {
    return (
      <div className="eu-page" data-route="playlist" aria-busy="true">
        {skeleton && <HeroSkeleton />}
      </div>
    );
  }
  return <PlaylistPage key={playlist.id} playlist={playlist} />;
}

function usePageArt(p: PlaylistDetail | undefined) {
  usePageArtRaw(p?.coverIds[0], p?.colors);
}

function PlaylistPage({ playlist }: { playlist: PlaylistDetail }) {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const salon = usePlayer((s) => s.context === 'salon');
  const enqueue = useSalonCan('enqueue');
  const [filter, setFilter] = useState('');
  const [sort, setSort] = useState<PlSort>('order');
  const [drop, setDrop] = useState<Drop>(null);
  const [announce, setAnnounce] = useState('');
  const [hint, setHint] = useState(false);
  /** Clés (entryId) glissées depuis cette liste, dans l'ordre de la playlist ; null = glisser venu d'ailleurs. */
  const dragKeys = useRef<string[] | null>(null);
  const filterRef = useRef<HTMLInputElement>(null);
  useFilterShortcut(filterRef);

  const canEdit = canEditPlaylist(playlist).ok;
  const manage = canManagePlaylist(playlist);
  const orderMode = sort === 'order' && !filter.trim();
  const canReorder = canEdit && orderMode && !mobile;
  const source = useMemo<QueueContext>(() => ({ type: 'playlist', id: playlist.id, name: playlist.name }), [playlist.id, playlist.name]);
  const tracks = useMemo(() => playlist.entries.map((e) => e.track), [playlist.entries]);
  const scope = `playlist:${playlist.id}`;

  const rows = useMemo<TrackRow[]>(() => {
    const k = sortKey(filter.trim());
    let list: PlaylistEntry[] = playlist.entries;
    if (k) list = list.filter((e) => sortKey(`${e.track.title} ${e.track.artist} ${e.track.album}`).includes(k));
    const by = (f: (e: PlaylistEntry) => string | number) => [...list].sort((a, b) => {
      const x = f(a);
      const y = f(b);
      return typeof x === 'number' && typeof y === 'number' ? y - x : String(x).localeCompare(String(y), 'fr');
    });
    if (sort === 'title') list = by((e) => sortKey(e.track.title));
    else if (sort === 'artist') list = by((e) => sortKey(e.track.artist));
    else if (sort === 'album') list = by((e) => sortKey(e.track.album));
    else if (sort === 'added') list = by((e) => e.addedAt);
    return list.map((e) => ({ key: e.entryId, track: e.track, addedBy: e.addedBy, addedAt: e.addedAt, number: e.position + 1 }));
  }, [playlist.entries, filter, sort]);

  const columns: TrackColumn[] = playlist.isCollaborative
    ? ['index', 'cover', 'title', 'album', 'addedBy', 'addedAt', 'duration', 'more']
    : ['index', 'cover', 'title', 'album', 'addedAt', 'duration', 'more'];

  /* --------------------------------------------------------------- Déplacements */
  const move = useCallback(
    async (entryId: string, toIndex: number) => {
      const from = playlist.entries.findIndex((e) => e.entryId === entryId);
      const n = playlist.entries.length;
      const to = Math.max(0, Math.min(n - 1, toIndex));
      if (from < 0 || from === to) return;
      // Optimiste : réordonne le cache tout de suite, rétabli si le serveur refuse.
      const before = queryClient.getQueryData<PlaylistDetail>(qk.playlist(playlist.id));
      if (before) {
        const entries = [...before.entries];
        const [moved] = entries.splice(from, 1);
        entries.splice(to, 0, moved!);
        queryClient.setQueryData<PlaylistDetail>(qk.playlist(playlist.id), { ...before, entries: entries.map((e, i) => ({ ...e, position: i })) });
      }
      setAnnounce(`Déplacé en position ${to + 1} sur ${n}`);
      try {
        const detail = await api.playlists.moveEntry(playlist.id, { entryId, toIndex: to });
        queryClient.setQueryData(qk.playlist(playlist.id), detail);
        void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
      } catch (err) {
        if (before) queryClient.setQueryData(qk.playlist(playlist.id), before);
        toast({ message: errorMessage(err), kind: 'error' });
      }
    },
    [playlist.entries, playlist.id],
  );

  /** Déplace un bloc d'entrées (multi-sélection) pour l'insérer avant l'entrée d'index `target` (ou à la fin). */
  const moveBlock = useCallback(
    async (keys: string[], target: number) => {
      const order = playlist.entries.map((e) => e.entryId);
      const sel = new Set(keys);
      const moving = order.filter((k) => sel.has(k));
      if (moving.length === 0) return;
      const rest = order.filter((k) => !sel.has(k));
      const p = order.slice(0, target).filter((k) => !sel.has(k)).length;
      const finalOrder = [...rest.slice(0, p), ...moving, ...rest.slice(p)];
      if (finalOrder.every((k, i) => k === order[i])) return;
      // Suite de déplacements unitaires (sémantique splice du serveur) : chaque entrée vient juste après la précédente.
      const cur = [...order];
      const steps: Array<{ entryId: string; toIndex: number }> = [];
      const anchor = rest[p];
      moving.forEach((k, j) => {
        const from = cur.indexOf(k);
        cur.splice(from, 1);
        const to = j > 0 ? cur.indexOf(moving[j - 1]!) + 1 : anchor === undefined ? cur.length : cur.indexOf(anchor);
        cur.splice(to, 0, k);
        if (to !== from) steps.push({ entryId: k, toIndex: to });
      });
      const before = queryClient.getQueryData<PlaylistDetail>(qk.playlist(playlist.id));
      if (before) {
        const byId = new Map(before.entries.map((e) => [e.entryId, e]));
        const entries = finalOrder.map((k) => byId.get(k)).filter((e): e is PlaylistEntry => !!e);
        if (entries.length === before.entries.length) queryClient.setQueryData<PlaylistDetail>(qk.playlist(playlist.id), { ...before, entries: entries.map((e, i) => ({ ...e, position: i })) });
      }
      const first = finalOrder.indexOf(moving[0]!);
      setAnnounce(`${tracksLabel(moving.length)} déplacés en position ${first + 1} sur ${order.length}`);
      try {
        let detail: PlaylistDetail | null = null;
        for (const step of steps) detail = await api.playlists.moveEntry(playlist.id, step);
        if (detail) queryClient.setQueryData(qk.playlist(playlist.id), detail);
        void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
      } catch (err) {
        // Une partie a pu passer : on relit l'état du serveur.
        void queryClient.invalidateQueries({ queryKey: qk.playlist(playlist.id) });
        toast({ message: errorMessage(err), kind: 'error' });
      }
    },
    [playlist.entries, playlist.id],
  );

  const onMove = (row: TrackRow, delta: -1 | 1) => {
    if (!canEdit) return toast({ message: canEditPlaylist(playlist).reason ?? 'Action impossible.', kind: 'warning' });
    if (!orderMode) return toast({ message: REORDER_HINT, kind: 'info' });
    const i = playlist.entries.findIndex((e) => e.entryId === row.key);
    void move(row.key, i + delta);
  };

  /* -------------------------------------------------- Glisser-déposer natif */
  const targetOf = (e: DragEvent<HTMLElement>): Drop => {
    const rowEl = (e.target as HTMLElement).closest<HTMLElement>('.eu-track-row');
    if (!rowEl) return { key: null, pos: 'end' };
    const idx = Number(rowEl.dataset.rowIndex);
    const r = rows[idx];
    if (!r) return null;
    const box = rowEl.getBoundingClientRect();
    return { key: r.key, pos: e.clientY < box.top + box.height / 2 ? 'before' : 'after' };
  };
  const onDragStartCapture = (e: DragEvent<HTMLDivElement>) => {
    const rowEl = (e.target as HTMLElement).closest<HTMLElement>('.eu-track-row');
    const r = rowEl ? rows[Number(rowEl.dataset.rowIndex)] : undefined;
    if (!r) {
      dragKeys.current = null;
      return;
    }
    // TrackList transporte toute la sélection si la ligne saisie en fait partie : on déplace le même ensemble.
    const sel = useUi.getState().selection;
    dragKeys.current = sel?.scope === scope && sel.keys && sel.keys.length > 1 && sel.keys.includes(r.key) ? [...sel.keys] : [r.key];
  };
  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!isTrackDrag(e)) return;
    const internal = dragKeys.current !== null;
    if (internal && !canReorder) {
      if (canEdit && !hint) setHint(true);
      return;
    }
    if (!internal && !canEdit) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = internal ? 'move' : 'copy';
    const t = targetOf(e);
    setDrop((d) => (d?.key === t?.key && d?.pos === t?.pos ? d : t));
  };
  const clearDrag = () => {
    setDrop(null);
    setHint(false);
  };
  const onDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
  };
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const t = drop;
    clearDrag();
    if (!t) return;
    e.preventDefault();
    const keys = dragKeys.current;
    dragKeys.current = null;
    const targetIndex = t.key === null ? playlist.entries.length : playlist.entries.findIndex((x) => x.entryId === t.key) + (t.pos === 'after' ? 1 : 0);
    if (keys) {
      if (keys.length === 1) {
        const from = playlist.entries.findIndex((x) => x.entryId === keys[0]);
        if (from < 0) return;
        void move(keys[0]!, targetIndex > from ? targetIndex - 1 : targetIndex);
      } else void moveBlock(keys, targetIndex);
      return;
    }
    const dragged = draggedTracks();
    if (dragged?.length) void insertTracks(playlist, dragged, targetIndex);
  };

  const rowAttributes = useCallback(
    (row: TrackRow) => {
      if (!drop) return {};
      if (drop.key === row.key) return { 'data-drop': drop.pos };
      if (drop.key === null && row.key === rows[rows.length - 1]?.key) return { 'data-drop': 'after' };
      return {};
    },
    [drop, rows],
  );

  /* ------------------------------------------------------------------ Titre */
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    const on = () => manage.ok && setEditing(true);
    window.addEventListener('eu:rename', on);
    return () => window.removeEventListener('eu:rename', on);
  }, [manage.ok]);

  const owner = playlist.owner;
  const duration = playlist.entries.reduce((s, e) => s + e.track.durationMs, 0);
  const entryIdsOf = (sel: Track[]) => {
    const published = useUi.getState().selection;
    if (published?.scope === scope && published.keys?.length === sel.length) return published.keys;
    const ids = new Set(sel.map((t) => t.id));
    return playlist.entries.filter((e) => ids.has(e.track.id)).map((e) => e.entryId);
  };

  return (
    <div className="eu-page eu-playlist" data-route="playlist">
      <Hero
        label={playlist.isCollaborative ? 'Playlist collaborative' : 'Playlist'}
        title={editing ? <TitleEditor playlist={playlist} onDone={() => setEditing(false)} /> : manage.ok ? (
          <button type="button" className="eu-playlist__title-btn" onClick={() => setEditing(true)} data-tooltip="Renommer" data-shortcut="F2">
            {playlist.name}
          </button>
        ) : (
          playlist.name
        )}
        subtitle={
          <div className="eu-playlist__sub">
            {playlist.description ? (
              manage.ok ? (
                <button type="button" className="eu-playlist__desc" onClick={() => void editPlaylistDescription(playlist)} data-tooltip="Modifier la description">
                  {playlist.description}
                </button>
              ) : (
                <p className="eu-playlist__desc">{playlist.description}</p>
              )
            ) : (
              manage.ok && (
                <button type="button" className="eu-playlist__desc" data-empty="true" onClick={() => void editPlaylistDescription(playlist)}>
                  Ajouter une description
                </button>
              )
            )}
            <div className="eu-playlist__meta">
              {owner && (
                <span className="eu-playlist__owner">
                  par <Avatar profile={owner} size={20} decorative /> {owner.name}
                </span>
              )}
              <span>
                {owner ? ' · ' : ''}
                {tracksLabel(playlist.entries.length)}
                {playlist.entries.length > 0 ? ` · ${formatDurationText(duration)}` : ''}
              </span>
              {manage.ok && (
                <span className="eu-playlist__collab">
                  <span aria-hidden="true">Collaborative</span>
                  <Switch checked={playlist.isCollaborative} onChange={(on) => void setPlaylistCollaborative(playlist, on)} label="Collaborative" />
                </span>
              )}
            </div>
          </div>
        }
        cover={<CoverMosaic coverIds={playlist.coverIds} size={232} radius="hero" alt={`Pochette de ${quote(playlist.name)}`} />}
        onCoverClick={playlist.coverIds.length === 1 ? () => showCoverViewer(playlist.coverIds[0]!, playlist.name) : undefined}
        compact={{ title: playlist.name, coverId: playlist.coverIds[0] ?? null, onPlay: playCollection(tracks, source), playLabel: salon ? 'Ajouter au Salon' : 'Lire' }}
        actions={
          <>
            <CollectionActions tracks={tracks} source={source} disabled={tracks.length === 0} disabledReason="Cette playlist est vide" size="md" />
            {!salon && !mobile && (
              <Button
                variant="glass"
                icon={ListPlus}
                className="eu-playlist__to-salon"
                disabled={!enqueue.ok || tracks.length === 0}
                disabledReason={tracks.length === 0 ? 'Cette playlist est vide' : enqueue.reason}
                onClick={() => usePlayer.getState().addToSalon(tracks, { source })}
              >
                Tout envoyer au Salon
              </Button>
            )}
            <IconButton icon={Ellipsis} size={40} shape="circle" label="Plus d'options" aria-haspopup="menu" onClick={(e) => openMenuFromButton(e, playlistMenu(playlist), playlist.name)} />
          </>
        }
        actionsEnd={
          mobile || playlist.entries.length === 0 ? undefined : (
            <>
              <SearchField value={filter} onChange={setFilter} placeholder="Rechercher dans la playlist" width={270} inputRef={filterRef} />
              <Select<PlSort>
                label="Trier"
                value={sort}
                onChange={setSort}
                options={[
                  { value: 'order', label: 'Ordre de la playlist' },
                  { value: 'title', label: 'Titre' },
                  { value: 'artist', label: 'Artiste' },
                  { value: 'album', label: 'Album' },
                  { value: 'added', label: 'Ajouté le' },
                ]}
              />
            </>
          )
        }
      />

      <div
        className="eu-playlist__drop"
        data-drop-active={drop ? true : undefined}
        onDragStartCapture={onDragStartCapture}
        onDragEndCapture={() => {
          dragKeys.current = null;
          clearDrag();
        }}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {playlist.entries.length === 0 ? (
          <div className="eu-playlist__empty" data-drop={drop ? 'valid' : undefined}>
            <EmptyState
              icon={ListMusic}
              title="Cette playlist est vide"
              text="Glisse des morceaux ici ou sur son nom dans la barre latérale."
              action={{ label: 'Parcourir les morceaux', onClick: () => navigate('/library/songs') }}
            />
          </div>
        ) : (
          <ListPanel footer={`${tracksLabel(playlist.entries.length)} · ${formatDurationText(duration)}`}>
            {hint && <div className="eu-playlist__hint" role="status">{REORDER_HINT}</div>}
            <TrackList
              rows={rows}
              label={`Morceaux de la playlist ${playlist.name}`}
              columns={columns}
              source={source}
              scope={scope}
              menu={(sel, selRows) => trackMenu(sel, { source, playlistId: canEdit ? playlist.id : undefined, entryIds: selRows.map((r) => r.key) })}
              onRemove={canEdit ? (sel) => void removeFromPlaylist(playlist.id, sel.map((r) => r.key)) : undefined}
              onMove={onMove}
              rowAttributes={rowAttributes}
              emptyState={<EmptyState icon={SearchX} title={`Aucun résultat pour ${quote(filter.trim())}`} text="Vérifie l'orthographe ou essaie un autre mot." />}
            />
          </ListPanel>
        )}
      </div>
      <div className="eu-playlist__live" aria-live="polite">
        {announce}
      </div>
      <SelectionBar scope={scope} source={source} menuExtra={{ playlistId: canEdit ? playlist.id : undefined, entryIds: entryIdsOf }} />
      {canEdit && <Suggestions playlist={playlist} />}
    </div>
  );
}

async function insertTracks(playlist: PlaylistDetail, tracks: Track[], position: number) {
  if (position >= playlist.entries.length) return addToPlaylist(playlist, tracks);
  try {
    const detail = await api.playlists.addEntries(playlist.id, { trackIds: tracks.map((t) => t.id), position });
    queryClient.setQueryData(qk.playlist(playlist.id), detail);
    void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
    toast({ message: tracks.length === 1 ? `Ajouté à ${quote(playlist.name)}` : `${tracksLabel(tracks.length)} ajoutés à ${quote(playlist.name)}`, kind: 'success' });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

/* --------------------------------------------------------------- Titre en ligne */

function TitleEditor({ playlist, onDone }: { playlist: PlaylistDetail; onDone: () => void }) {
  const [value, setValue] = useState(playlist.name);
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const commit = async () => {
    if (done.current) return;
    done.current = true;
    const name = value.trim();
    onDone();
    if (!name || name === playlist.name) return;
    try {
      const updated = await api.playlists.update(playlist.id, { name });
      queryClient.setQueryData<PlaylistDetail>(qk.playlist(playlist.id), (old) => (old ? { ...old, ...updated } : old));
      void queryClient.invalidateQueries({ queryKey: qk.playlistList() });
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void commit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      done.current = true;
      onDone();
    }
  };
  return (
    <input
      ref={ref}
      className="eu-playlist__title-input"
      value={value}
      maxLength={100}
      aria-label="Nom de la playlist"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={onKeyDown}
      onBlur={() => void commit()}
    />
  );
}

/* ------------------------------------------------------------------ Suggestions */

function Suggestions({ playlist }: { playlist: PlaylistDetail }) {
  const genre = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of playlist.entries) if (e.track.genre) counts.set(e.track.genre, (counts.get(e.track.genre) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  }, [playlist.entries]);
  const { data } = useTracks({ genre: genre ?? undefined, sort: 'plays', order: 'desc', limit: 60 }, playlist.entries.length > 0);
  const list = useMemo(() => {
    const inPl = new Set(playlist.entries.map((e) => e.track.id));
    return (data?.items ?? []).filter((t) => !inPl.has(t.id)).slice(0, 5);
  }, [data, playlist.entries]);
  if (playlist.entries.length === 0 || list.length === 0) return null;
  const source: QueueContext = { type: 'playlist', id: playlist.id, name: playlist.name };
  return (
    <section className="eu-playlist__suggestions" aria-label="Suggestions">
      <SectionHeader title="Suggestions" />
      <p className="eu-playlist__suggestions-sub">{genre ? `Dans le même style (${genre})` : 'Les plus écoutés de la bibliothèque'}</p>
      <ul className="eu-suggestions">
        {list.map((t, i) => (
          <SuggestionRow key={t.id} track={t} list={list} index={i} playlist={playlist} source={source} />
        ))}
      </ul>
    </section>
  );
}

/** Ligne de suggestion : double-clic ou Entrée = geste par défaut ; clic droit, touche Menu ou Maj+F10 = menu. */
function SuggestionRow({ track: t, list, index, playlist, source }: { track: Track; list: Track[]; index: number; playlist: PlaylistDetail; source: QueueContext }) {
  const ctx = useContextMenu(() => trackMenu([t], { source }), t.title);
  const activate = () => usePlayer.getState().activateTrack(list, index, { source });
  return (
    <li
      className="eu-suggestions__row"
      tabIndex={0}
      aria-label={`${t.title}, ${t.artist}`}
      onDoubleClick={() => usePlayer.getState().doubleClickTrack(list, index, { source })}
      onContextMenu={ctx.onContextMenu}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target === e.currentTarget) {
          e.preventDefault();
          activate();
        } else ctx.onKeyDown(e);
      }}
    >
      <RowCover coverId={t.coverId} colors={t.colors} />
      <span className="eu-suggestions__text">
        <span className="eu-suggestions__title">{t.title}</span>
        <span className="eu-suggestions__artist">{t.artist}</span>
      </span>
      <span className="eu-suggestions__album">{t.album}</span>
      <span className="eu-suggestions__duration">{formatDuration(t.durationMs)}</span>
      <IconButton icon={Plus} size={32} shape="circle" label={`Ajouter ${quote(t.title)} à la playlist`} tooltip="Ajouter à la playlist" onClick={() => void addToPlaylist(playlist, [t])} />
    </li>
  );
}
