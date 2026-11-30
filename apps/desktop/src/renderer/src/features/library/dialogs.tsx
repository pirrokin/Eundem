/**
 * Dialogues de la bibliothèque : « Rechercher une playlist… », paroles d'un morceau, visionneuse de pochette,
 * et petites actions partagées (copier un lien, exporter en M3U).
 */
import { useMemo, useState } from 'react';
import { ListMusic, Users } from 'lucide-react';
import type { Playlist, PlaylistDetail, Track } from '@eundem/shared';
import { Cover, CoverMosaic, EmptyState, SearchField, SkeletonRows } from '../../components';
import { coverUrl, serverUrl } from '../../lib/api';
import { copyText } from '../../lib/dom';
import { quote, sortKey, tracksLabel } from '../../lib/format';
import { useLyrics } from '../../lib/queries';
import { useConnection } from '../../state/connection';
import { canEditPlaylist } from '../../state/library';
import { customDialog, toast } from '../../state/ui';
import './library.css';

/* ------------------------------------------------------------------------- Liens */

/** Adresse publique de l'appli (celle du QR code) + route. */
export function shareUrl(path: string): string {
  const info = useConnection.getState().info;
  const base = (info?.publicUrl || serverUrl('')).replace(/\/+$/, '');
  return `${base}/#${path.startsWith('/') ? path : `/${path}`}`;
}

export async function copyLink(path: string): Promise<void> {
  const ok = await copyText(shareUrl(path));
  toast(ok ? { message: 'Lien copié', kind: 'success' } : { message: 'Impossible de copier le lien.', kind: 'error' });
}

/* -------------------------------------------------------------------------- M3U */

export function exportM3U(playlist: PlaylistDetail): void {
  const lines = ['#EXTM3U', `#PLAYLIST:${playlist.name}`];
  for (const e of playlist.entries) {
    lines.push(`#EXTINF:${Math.round(e.track.durationMs / 1000)},${e.track.artist} - ${e.track.title}`);
    lines.push(serverUrl(`/api/tracks/${encodeURIComponent(e.track.id)}/stream`));
  }
  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'audio/x-mpegurl' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${playlist.name.replace(/[\\/:*?"<>|]+/g, '_') || 'playlist'}.m3u`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast({ message: `${quote(playlist.name)} exportée en M3U`, description: tracksLabel(playlist.entries.length), kind: 'success' });
}

/* ------------------------------------------------------------- Choix de playlist */

function PlaylistPicker({ playlists, onPick }: { playlists: Playlist[]; onPick: (p: Playlist) => void }) {
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const k = sortKey(q.trim());
    return playlists.filter((p) => canEditPlaylist(p).ok && (!k || sortKey(p.name).includes(k)));
  }, [playlists, q]);
  return (
    <div className="eu-playlist-picker">
      <SearchField value={q} onChange={setQ} placeholder="Rechercher une playlist" className="eu-playlist-picker__field" inputRef={(el) => el?.setAttribute('data-autofocus', '')} />
      <ul className="eu-playlist-picker__list" role="listbox" aria-label="Playlists">
        {list.map((p) => (
          <li key={p.id}>
            <button type="button" className="eu-playlist-picker__item" onClick={() => onPick(p)}>
              <span className="eu-playlist-picker__cover">
                <CoverMosaic coverIds={p.coverIds} size={40} radius="xs" />
              </span>
              <span className="eu-playlist-picker__name">{p.name}</span>
              {p.isCollaborative && <Users size={14} strokeWidth={2} aria-label="Collaborative" />}
              <span className="eu-playlist-picker__count">{tracksLabel(p.trackCount)}</span>
            </button>
          </li>
        ))}
      </ul>
      {list.length === 0 && <p className="eu-playlist-picker__empty">Aucune playlist modifiable ne correspond.</p>}
    </div>
  );
}

/** « Rechercher une playlist… » → la playlist choisie (ou undefined). */
export function pickPlaylist(playlists: Playlist[], title = 'Ajouter à une playlist'): Promise<Playlist | undefined> {
  return customDialog<Playlist>({ title, size: 'md', render: (close) => <PlaylistPicker playlists={playlists} onPick={(p) => close(p)} /> });
}

/* ------------------------------------------------------------------------ Paroles */

function LyricsBody({ track }: { track: Track }) {
  const { data, isPending, isError } = useLyrics(track.id);
  if (isPending) return <SkeletonRows rows={6} />;
  const lines = data?.synced?.map((l) => l.text) ?? data?.plain?.split(/\r?\n/) ?? [];
  if (isError || lines.length === 0) {
    return <EmptyState icon={ListMusic} title="Pas de paroles pour ce morceau" text="Place un fichier .lrc portant le même nom à côté du fichier audio." />;
  }
  return (
    <div className="eu-lyrics-dialog" tabIndex={0} data-autofocus aria-label={`Paroles de ${quote(track.title)}`}>
      {lines.map((l, i) => (l.trim() ? <p key={i}>{l}</p> : <p key={i} className="eu-lyrics-dialog__gap" aria-hidden="true" />))}
    </div>
  );
}

export function showLyricsDialog(track: Track): void {
  void customDialog({ title: `${track.title} · ${track.artist}`, size: 'md', render: () => <LyricsBody track={track} /> });
}

/* --------------------------------------------------------------- Visionneuse */

export function showCoverViewer(coverId: string | null, title: string): void {
  if (!coverId) return;
  void customDialog({
    label: `Pochette de ${quote(title)}`,
    size: 'lg',
    render: (close) => (
      <button type="button" className="eu-cover-viewer" onClick={() => close()} aria-label="Fermer" data-autofocus>
        <img src={coverUrl(coverId, 1200)} alt={`Pochette de ${quote(title)}`} decoding="async" />
      </button>
    ),
  });
}

/** Petite pochette réutilisée dans les lignes maison (liste d'albums, suggestions). */
export function RowCover({ coverId, colors, size = 40 }: { coverId: string | null; colors?: Track['colors']; size?: number }) {
  return (
    <span className="eu-row-cover" style={{ width: size, height: size }}>
      <Cover coverId={coverId} colors={colors ?? null} size={size} radius="xs" />
    </span>
  );
}
