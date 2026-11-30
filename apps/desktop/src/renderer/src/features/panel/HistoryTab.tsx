/** Onglet « Historique » du panneau droit (DESIGN §5.10) : Salon (avec « ajouté par » et réactions) ou écoute perso. */
import './panel.css';
import { usePlayer } from '../../state/player';
import { LocalHistoryList, SalonHistoryList } from '../salon/HistoryList';

export function HistoryTab() {
  const salon = usePlayer((s) => s.context === 'salon');
  return <div className="eu-panel-tab" data-tab="history">{salon ? <SalonHistoryList variant="panel" /> : <LocalHistoryList />}</div>;
}
