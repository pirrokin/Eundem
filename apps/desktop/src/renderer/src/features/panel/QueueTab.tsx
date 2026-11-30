/**
 * Onglet « À suivre » / « File du Salon » du panneau droit (DESIGN §5.10) :
 *  carte « En cours » (pochette 56 ; en Salon ajouté par + réactions reçues) → perso : « Ensuite » (les « Lire
 *  ensuite », bouton « Effacer ») puis « À suivre depuis {source} » ; Salon : la file commune → interrupteur
 *  « Lecture automatique ».
 */
import './panel.css';
import { ListMusic } from 'lucide-react';
import { Button } from '../../components/Button';
import { Cover } from '../../components/Cover';
import { EmptyState, Equalizer } from '../../components/Feedback';
import { Switch } from '../../components/Field';
import { useContextMenu } from '../../components/Menu';
import { useSetting } from '../../lib/storage';
import { salonCommand, usePlayer } from '../../state/player';
import { usePlayerView } from '../../state/playerView';
import { useSalon, useSalonCan } from '../../state/salon';
import { useUi } from '../../state/ui';
import { AddedBy, ReactionTally } from '../salon/common';
import { nowPlayingMenu } from '../salon/NowCard';
import { LocalQueueSection, SalonQueueFooter, SalonQueueList } from '../salon/QueueList';

function NowCard() {
  const view = usePlayerView();
  const ctx = useContextMenu(() => nowPlayingMenu(view), view.track?.title);
  const t = view.track;
  if (!t) return null;
  return (
    <div className="eu-panel-now" {...ctx}>
      <p className="eu-panel__section">EN COURS</p>
      <div className="eu-panel-now__row">
        <button type="button" className="eu-panel-now__cover" aria-label="Plein écran" data-tooltip="Plein écran" onClick={() => useUi.getState().setFullscreen(true)}>
          <Cover coverId={t.coverId} colors={t.colors} size={56} radius="sm" />
          <Equalizer playing={view.playing} tone={view.context === 'salon' ? 'salon' : undefined} />
        </button>
        <span className="eu-panel-now__meta">
          <span className="eu-panel-now__title">{t.title}</span>
          <span className="eu-panel-now__artist">{t.artist}</span>
          {view.context === 'salon' && view.entry && (
            <span className="eu-panel-now__extra">
              <AddedBy entry={view.entry} size={20} />
              <ReactionTally entryId={view.entry.id} />
            </span>
          )}
        </span>
      </div>
    </div>
  );
}

function SalonQueuePanel() {
  const autoplay = useSalon((s) => s.session?.settings.autoplay ?? false);
  const playback = useSalonCan('playback');
  return (
    <>
      <NowCard />
      <p className="eu-panel__section" data-tone="salon">
        FILE DU SALON
      </p>
      <SalonQueueList variant="panel" />
      <SalonQueueFooter />
      <label className="eu-panel__autoplay">
        <span>
          Lecture automatique
          <small>Quand la file est vide, le Salon continue avec des morceaux proches.</small>
        </span>
        <Switch
          checked={autoplay}
          label="Lecture automatique du Salon"
          disabled={!playback.ok}
          disabledReason={playback.reason}
          onChange={(on) => void salonCommand({ type: 'settings', patch: { autoplay: on } }, 'playback')}
        />
      </label>
    </>
  );
}

function LocalQueuePanel() {
  const upNext = usePlayer((s) => s.upNext);
  const queue = usePlayer((s) => s.queue);
  const source = usePlayer((s) => s.source);
  const current = usePlayer((s) => s.current);
  const [autoplay, setAutoplay] = useSetting('player.autoplay', true);
  const empty = upNext.length === 0 && queue.length === 0;
  return (
    <>
      <NowCard />
      {upNext.length > 0 && (
        <>
          <div className="eu-panel__section-row">
            <p className="eu-panel__section">ENSUITE</p>
            <Button variant="ghost" size="sm" onClick={() => usePlayer.getState().clearUpNext()}>
              Effacer
            </Button>
          </div>
          <LocalQueueSection items={upNext} section="upNext" label="Ensuite" />
        </>
      )}
      {queue.length > 0 && (
        <>
          <p className="eu-panel__section">{source?.name ? `À SUIVRE DEPUIS ${source.name.toUpperCase()}` : 'À SUIVRE'}</p>
          <LocalQueueSection items={queue} section="queue" label={source?.name ? `À suivre depuis ${source.name}` : 'À suivre'} />
        </>
      )}
      {empty && (
        <EmptyState
          icon={ListMusic}
          title="Rien à suivre"
          text={current ? 'Les morceaux ajoutés avec « Lire ensuite » apparaîtront ici.' : 'Lance un album ou une playlist : la suite apparaîtra ici.'}
          className="eu-queue__empty"
        />
      )}
      <label className="eu-panel__autoplay">
        <span>
          Lecture automatique
          <small>Quand ta file est finie, continue avec des morceaux proches.</small>
        </span>
        <Switch checked={autoplay} label="Lecture automatique" onChange={setAutoplay} />
      </label>
    </>
  );
}

export function QueueTab() {
  const salon = usePlayer((s) => s.context === 'salon');
  return <div className="eu-panel-tab" data-tab="queue">{salon ? <SalonQueuePanel /> : <LocalQueuePanel />}</div>;
}
