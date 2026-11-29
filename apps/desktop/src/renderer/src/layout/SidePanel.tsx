/**
 * Panneau droit `.eu-side-panel[data-tab]` (DESIGN §4, §5.10) : onglets À suivre (« File du Salon » en Salon) ·
 * Historique · Paroles · Activité (Salon seulement) + Fermer ; redimensionnable 300–420 px ; poussé (≥ 1280 px) ou
 * superposé avec voile (Échap ferme). Le contenu des onglets est fourni par features/panel/*.
 */
import type { PointerEvent } from 'react';
import { X } from 'lucide-react';
import { ActivityTab } from '../features/panel/ActivityTab';
import { HistoryTab } from '../features/panel/HistoryTab';
import { LyricsTab } from '../features/panel/LyricsTab';
import { QueueTab } from '../features/panel/QueueTab';
import { IconButton } from '../components/Button';
import { Segmented, type SegmentedOption } from '../components/Field';
import type { PanelTab } from '../lib/storage';
import { usePlayer } from '../state/player';
import { useUi } from '../state/ui';

export function SidePanel({ overlay }: { overlay: boolean }) {
  const tab = useUi((s) => s.panelTab);
  const salon = usePlayer((s) => s.context === 'salon');
  const options: SegmentedOption<PanelTab>[] = [
    { value: 'queue', label: salon ? 'File du Salon' : 'À suivre' },
    { value: 'history', label: 'Historique' },
    { value: 'lyrics', label: 'Paroles' },
    ...(salon ? [{ value: 'activity' as const, label: 'Activité' }] : []),
  ];
  const current: PanelTab = !salon && tab === 'activity' ? 'queue' : tab;

  const onResizeStart = (e: PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = useUi.getState().panelWidth;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: globalThis.PointerEvent) => useUi.getState().setPanelWidth(startW - (ev.clientX - startX));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };

  return (
    <>
      {overlay && <div className="eu-side-panel__scrim" onClick={() => useUi.getState().closePanel()} aria-hidden="true" />}
      <aside
        className="eu-side-panel"
        data-tab={current}
        data-context={salon ? 'salon' : 'local'}
        data-overlay={overlay || undefined}
        aria-label="Panneau"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && overlay) {
            e.stopPropagation();
            useUi.getState().closePanel();
          }
        }}
      >
        <div className="eu-side-panel__resizer" role="separator" aria-orientation="vertical" aria-label="Redimensionner le panneau" onPointerDown={onResizeStart} />
        <div className="eu-side-panel__header">
          <Segmented options={options} value={current} onChange={(v) => useUi.getState().openPanel(v)} label="Panneau" asTabs size="sm" />
          <IconButton icon={X} label="Fermer" size={28} onClick={() => useUi.getState().closePanel()} />
        </div>
        {salon && current === 'queue' && <div className="eu-side-panel__context">À SUIVRE · SALON</div>}
        <div className="eu-side-panel__body" role="tabpanel">
          {current === 'queue' && <QueueTab />}
          {current === 'history' && <HistoryTab />}
          {current === 'lyrics' && <LyricsTab />}
          {current === 'activity' && <ActivityTab />}
        </div>
      </aside>
    </>
  );
}
