/** Onglet « Activité » du panneau droit (Salon seulement, DESIGN §5.10, §7.6). */
import './panel.css';
import { ActivityFeed } from '../salon/ActivityFeed';

export function ActivityTab() {
  return (
    <div className="eu-panel-tab" data-tab="activity">
      <ActivityFeed variant="panel" />
    </div>
  );
}
