/**
 * Ajouts récents (DESIGN §6.13) : sections « Aujourd'hui · Cette semaine · Ce mois-ci · Plus ancien » ; grille d'albums
 * avec pastille « Nouveau » (7 jours) ; analyse en cours en tête (cartes squelettes + « Analyse… 128 sur 400 fichiers »,
 * barre 3 px) ; bascule « Albums / Morceaux ».
 */
import { useMemo } from 'react';
import { Clock } from 'lucide-react';
import type { Album, QueueContext, Track } from '@eundem/shared';
import { CardGrid, PageHeader, Segmented, SkeletonCards, SkeletonRows, TrackList } from '../../components';
import type { TrackRow } from '../../components';
import { formatNumber } from '../../lib/format';
import { useDelayedFlag } from '../../lib/hooks';
import { useAlbums, useScanStatus, useTracks } from '../../lib/queries';
import { useSetting } from '../../lib/storage';
import { EmptyState } from '../../components';
import { AlbumCard, LibraryEmpty, SelectionBar } from '../../features/library/ui';
import { LoadError } from './common';
import './library.css';

const DAY = 86_400_000;
const SOURCE: QueueContext = { type: 'library', name: 'Ajouts récents' };
type Bucket = "Aujourd'hui" | 'Cette semaine' | 'Ce mois-ci' | 'Plus ancien';
const BUCKETS: Bucket[] = ["Aujourd'hui", 'Cette semaine', 'Ce mois-ci', 'Plus ancien'];

function bucketOf(ts: number, now = new Date()): Bucket {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ts >= today) return "Aujourd'hui";
  const weekStart = today - ((now.getDay() + 6) % 7) * DAY;
  if (ts >= weekStart) return 'Cette semaine';
  if (ts >= new Date(now.getFullYear(), now.getMonth(), 1).getTime()) return 'Ce mois-ci';
  return 'Plus ancien';
}

export function RecentView() {
  const [mode, setMode] = useSetting('library.recentMode', 'albums');
  const scan = useScanStatus().data;
  const scanning = !!scan?.running;

  return (
    <div className="eu-page" data-route="recent">
      <PageHeader
        title="Ajouts récents"
        actions={
          <Segmented
            label="Afficher"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'albums', label: 'Albums' },
              { value: 'tracks', label: 'Morceaux' },
            ]}
          />
        }
      />
      {scanning && scan && (
        <section className="eu-recent__scan" aria-live="polite">
          <div className="eu-recent__scan-text">
            {scan.total > 0 ? `Analyse… ${formatNumber(scan.processed)} sur ${formatNumber(scan.total)} fichiers` : 'Analyse…'}
            {scan.added > 0 && <span> · {formatNumber(scan.added)} ajoutés</span>}
          </div>
          <div className="eu-recent__scan-bar" role="progressbar" aria-valuemin={0} aria-valuemax={scan.total || 1} aria-valuenow={scan.processed} aria-label="Analyse de la bibliothèque">
            <span style={{ transform: `scaleX(${scan.total ? Math.min(1, scan.processed / scan.total) : 0.05})` }} />
          </div>
          {mode === 'albums' && <SkeletonCards count={4} />}
        </section>
      )}
      {mode === 'albums' ? <RecentAlbums /> : <RecentTracks />}
    </div>
  );
}

function RecentAlbums() {
  const { data, isPending, isError, error, refetch } = useAlbums({ sort: 'added', order: 'desc', limit: 200 });
  const skeleton = useDelayedFlag(isPending, 150);
  const groups = useMemo(() => {
    const now = new Date();
    const m = new Map<Bucket, Album[]>();
    for (const a of data?.items ?? []) {
      const b = bucketOf(a.addedAt, now);
      const list = m.get(b) ?? [];
      list.push(a);
      m.set(b, list);
    }
    return BUCKETS.filter((b) => m.has(b)).map((b) => [b, m.get(b)!] as const);
  }, [data]);
  if (isError) return <LoadError error={error} onRetry={() => void refetch()} />;
  if (isPending) return skeleton ? <SkeletonCards count={12} /> : null;
  if (groups.length === 0) return <LibraryEmpty />;
  const fresh = Date.now() - 7 * DAY;
  return (
    <>
      {groups.map(([bucket, albums]) => (
        <section key={bucket} className="eu-recent__section" aria-label={bucket}>
          <h2 className="eu-recent__title">{bucket}</h2>
          <CardGrid
            items={albums}
            getKey={(a) => a.id}
            label={`Albums ajoutés · ${bucket}`}
            static={albums.length <= 24}
            renderCard={(a) => <AlbumCard album={a} badge={a.addedAt >= fresh ? <span className="eu-badge-new">Nouveau</span> : undefined} />}
          />
        </section>
      ))}
    </>
  );
}

function RecentTracks() {
  const { data, isPending, isError, error, refetch } = useTracks({ sort: 'added', order: 'desc', limit: 500 });
  const skeleton = useDelayedFlag(isPending, 150);
  const rows = useMemo<TrackRow[]>(() => {
    const now = new Date();
    let last: Bucket | null = null;
    return (data?.items ?? []).map((t: Track) => {
      const b = bucketOf(t.addedAt, now);
      const divider = b !== last ? b.toUpperCase() : undefined;
      last = b;
      return { key: t.id, track: t, divider };
    });
  }, [data]);
  if (isError) return <LoadError error={error} onRetry={() => void refetch()} />;
  if (isPending) return skeleton ? <SkeletonRows rows={12} art /> : null;
  if (rows.length === 0) return <EmptyState icon={Clock} title="Rien d'ajouté récemment" text="Les morceaux envoyés ou trouvés à l'analyse apparaîtront ici." />;
  return (
    <>
      <TrackList rows={rows} label="Morceaux ajoutés récemment" columns={['index', 'cover', 'title', 'artist', 'album', 'addedAt', 'like', 'duration', 'more']} source={SOURCE} scope="recent" />
      <SelectionBar scope="recent" source={SOURCE} />
    </>
  );
}
