/** Onglet « Paroles » du panneau droit (DESIGN §5.10, §6.14) : paroles du morceau en cours, synchronisées si possible. */
import './panel.css';
import { Lyrics } from '../salon/Lyrics';

export function LyricsTab() {
  return (
    <div className="eu-panel-tab" data-tab="lyrics">
      <Lyrics variant="panel" />
    </div>
  );
}
