/**
 * Pastille de contexte `.eu-context-pill[data-context]` (DESIGN §5.5) : PERSO · Ce PC, ou SALON · nom court de la
 * sortie + point « en direct » + présence ; alerte (hôte hors ligne, enceinte déconnectée, occupée, serveur
 * injoignable) : « SALON · Hôte hors ligne », la raison n'est jamais masquée. Un clic ouvre le sélecteur « Écouter sur »
 * (Ctrl+Maj+O). Compacte (barre du haut mobile) : « PERSO » / « SALON », ou la seule raison en cas d'alerte.
 */
import { Headphones, Speaker, TriangleAlert } from 'lucide-react';
import { cx } from '../lib/dom';
import { clientPlatform, thisDeviceLabel } from '../lib/env';
import { NNBSP } from '../lib/format';
import { rectOf } from '../lib/ui-types';
import { useWsOpen } from '../state/connection';
import { usePlayer } from '../state/player';
import { SALON_ALERT_LABELS, salonAlert, shortOutputName, useActiveOutput, usePresence, useSalon } from '../state/salon';
import { useUi } from '../state/ui';
import { AvatarStack } from './Avatar';

export function ContextPill({ compact, className }: { compact?: boolean; className?: string }) {
  const ctx = usePlayer((s) => s.context);
  const session = useSalon((s) => s.session);
  const output = useActiveOutput();
  const wsOpen = useWsOpen();
  const presence = usePresence();
  const alert = ctx === 'salon' ? salonAlert(session, wsOpen) : null;
  const live = session?.playback.status === 'playing' && !alert;
  const outName = output ? shortOutputName(output.name) : session?.outputId ? 'Enceinte' : 'Aucune enceinte';
  const device = clientPlatform() === 'mobile' ? 'ce téléphone' : 'ce PC';

  const label =
    ctx === 'local'
      ? `Écoute perso sur ${device}. Changer de sortie`
      : alert
        ? `Salon${NNBSP}: ${SALON_ALERT_LABELS[alert]}. Changer de sortie`
        : `Salon sur ${outName}. Changer de sortie`;
  // Compacte : pas de détail, sauf la raison d'une alerte (qui remplace alors « SALON », faute de place).
  const detail = compact ? (alert ? SALON_ALERT_LABELS[alert] : null) : ctx === 'local' ? thisDeviceLabel() : alert ? SALON_ALERT_LABELS[alert] : outName;
  const showLabel = !(compact && alert);

  return (
    <button
      type="button"
      className={cx('eu-context-pill', className)}
      data-context={ctx}
      data-alert={alert ?? undefined}
      data-compact={compact || undefined}
      data-live={live || undefined}
      aria-label={label}
      aria-haspopup="dialog"
      data-tooltip="Écouter sur…"
      data-shortcut="Ctrl+Maj+O"
      data-tooltip-placement="bottom"
      onClick={(e) => useUi.getState().openOutputPicker(rectOf(e.currentTarget))}
    >
      <span className="eu-context-pill__icon" aria-hidden="true">
        {alert ? <TriangleAlert size={14} strokeWidth={2} /> : ctx === 'local' ? <Headphones size={14} strokeWidth={2} /> : <Speaker size={14} strokeWidth={2} />}
      </span>
      {showLabel && <span className="eu-context-pill__label">{ctx === 'local' ? 'PERSO' : 'SALON'}</span>}
      {detail && <span className="eu-context-pill__detail">{detail}</span>}
      {ctx === 'salon' && !alert && <span className="eu-live-dot" data-live={live || undefined} aria-hidden="true" />}
      {ctx === 'salon' && !compact && presence.people.length > 0 && <AvatarStack profiles={presence.people} size={20} />}
    </button>
  );
}
