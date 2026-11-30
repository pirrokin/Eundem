/**
 * Historiques (DESIGN §5.10, §6.2) : Salon (50 derniers, « ajouté par », réactions reçues, « Rajouter à la file »,
 * « Enregistrer la soirée en playlist… ») et écoute perso (clic = relire).
 */
import { History, ListPlus, Play, Save } from 'lucide-react';
import type { QueueEntry, Track } from '@eundem/shared';
import { Button, IconButton } from '../../components/Button';
import { Cover } from '../../components/Cover';
import { EmptyState } from '../../components/Feedback';
import { useContextMenu } from '../../components/Menu';
import { api } from '../../lib/api';
import { errorMessage } from '../../lib/errors';
import { formatDuration, quote } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { SEPARATOR, type MenuItem } from '../../lib/ui-types';
import { usePlayer, type LocalItem } from '../../state/player';
import { useSalonCan, useSalon } from '../../state/salon';
import { promptDialog, toast } from '../../state/ui';
import { AddedBy, playlistSubmenu, ReactionTally } from './common';

function historyMenu(track: Track, onReplay: () => void, replayLabel: string): MenuItem[] {
  return [
    { label: replayLabel, icon: ListPlus, default: true, onSelect: onReplay },
    SEPARATOR,
    { label: 'Ajouter à une playlist', icon: ListPlus, submenu: playlistSubmenu([track]) },
    { label: "Aller à l'album", onSelect: () => navigate(`/album/${track.albumId}`) },
    { label: "Aller à l'artiste", onSelect: () => navigate(`/artist/${track.artistId}`) },
  ];
}

function SalonHistoryRow({ entry }: { entry: QueueEntry }) {
  const enqueue = useSalonCan('enqueue');
  const replay = () => usePlayer.getState().addToSalon([entry.track], { source: entry.context });
  const ctx = useContextMenu(() => historyMenu(entry.track, replay, 'Rajouter à la file'), entry.track.title);
  return (
    <div className="eu-queue-item" data-history="true" role="listitem" tabIndex={0} {...ctx} onDoubleClick={() => enqueue.ok && replay()}>
      <span className="eu-queue-item__cover">
        <Cover coverId={entry.track.coverId} colors={entry.track.colors} size={40} radius="xs" />
      </span>
      <span className="eu-queue-item__meta">
        <span className="eu-queue-item__title">{entry.track.title}</span>
        <span className="eu-queue-item__artist">
          {entry.track.artist}
          <ReactionTally entryId={entry.id} />
        </span>
      </span>
      <AddedBy entry={entry} />
      <span className="eu-queue-item__duration">{formatDuration(entry.track.durationMs)}</span>
      <IconButton
        icon={ListPlus}
        label={`Rajouter ${quote(entry.track.title)} à la file`}
        tooltip="Rajouter à la file"
        size={28}
        className="eu-queue-item__more"
        disabled={!enqueue.ok}
        disabledReason={enqueue.reason}
        onClick={replay}
      />
    </div>
  );
}

/** Nom proposé : « Salon du 29 nov. ». */
function partyName(): string {
  const d = new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  return `Salon du ${d}`;
}

export async function saveEveningAsPlaylist(): Promise<void> {
  const history = useSalon.getState().session?.history ?? [];
  const current = useSalon.getState().session?.current;
  // Ordre chronologique, sans doublons.
  const seen = new Set<string>();
  const tracks = [...history].reverse().concat(current ? [current] : []).map((e) => e.track).filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  if (tracks.length === 0) {
    toast({ message: "Rien à enregistrer pour l'instant.", kind: 'info' });
    return;
  }
  const name = await promptDialog({
    title: 'Enregistrer la soirée en playlist',
    label: 'Nom de la playlist',
    initialValue: partyName(),
    confirmLabel: 'Enregistrer',
    validate: (v) => (v.trim() ? null : 'Donne un nom à la playlist.'),
  });
  if (!name) return;
  try {
    const pl = await api.playlists.create({ name: name.trim(), trackIds: tracks.map((t) => t.id) });
    toast({
      message: `Playlist ${quote(pl.name)} créée · ${tracks.length} ${tracks.length > 1 ? 'morceaux' : 'morceau'}`,
      kind: 'success',
      action: { label: 'Voir', onClick: () => navigate(`/playlist/${pl.id}`) },
    });
  } catch (err) {
    toast({ message: errorMessage(err), kind: 'error' });
  }
}

export function SalonHistoryList({ variant }: { variant: 'page' | 'panel' }) {
  const history = useSalon((s) => s.session?.history ?? null);
  if (!history) return null;
  if (history.length === 0) {
    return <EmptyState icon={History} title="Rien d'écouté pour l'instant" text="Les 50 derniers morceaux du Salon s'afficheront ici." className="eu-queue__empty" />;
  }
  return (
    <div className="eu-history">
      {variant === 'page' && (
        <div className="eu-history__actions">
          <Button variant="glass" size="sm" icon={Save} onClick={() => void saveEveningAsPlaylist()}>
            Enregistrer la soirée en playlist…
          </Button>
        </div>
      )}
      <div className="eu-queue" role="list" aria-label="Historique du Salon" data-variant={variant}>
        {history.map((e) => (
          <SalonHistoryRow key={e.id} entry={e} />
        ))}
      </div>
    </div>
  );
}

function LocalHistoryRow({ item }: { item: LocalItem }) {
  const p = usePlayer.getState;
  const replay = () => p().playLocalItem(item.uid);
  const ctx = useContextMenu(() => historyMenu(item.track, replay, 'Lire ce morceau'), item.track.title);
  return (
    <div className="eu-queue-item" data-history="true" role="listitem" tabIndex={0} {...ctx} onDoubleClick={replay}>
      <span className="eu-queue-item__cover">
        <Cover coverId={item.track.coverId} colors={item.track.colors} size={40} radius="xs" />
      </span>
      <span className="eu-queue-item__meta">
        <span className="eu-queue-item__title">{item.track.title}</span>
        <span className="eu-queue-item__artist">{item.track.artist}</span>
      </span>
      <span className="eu-queue-item__duration">{formatDuration(item.track.durationMs)}</span>
      <IconButton icon={Play} label={`Lire ${quote(item.track.title)}`} tooltip="Lire" size={28} className="eu-queue-item__more" onClick={replay} />
    </div>
  );
}

export function LocalHistoryList() {
  const history = usePlayer((s) => s.history);
  if (history.length === 0) {
    return <EmptyState icon={History} title="Rien d'écouté pour l'instant" text="Tes 50 derniers morceaux s'afficheront ici." className="eu-queue__empty" />;
  }
  return (
    <div className="eu-queue" role="list" aria-label="Historique" data-variant="panel">
      {history.map((item) => (
        <LocalHistoryRow key={item.uid} item={item} />
      ))}
    </div>
  );
}

