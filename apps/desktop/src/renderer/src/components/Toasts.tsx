/**
 * Pile de toasts `.eu-toast-stack` (centrée en bas, 16 px au-dessus de la barre de lecture, 3 visibles) —
 * DESIGN §5.12 : 44 px (56 avec description), pause au survol, role="status" (alert pour les erreurs).
 */
import { CircleAlert, CircleCheck, Info, TriangleAlert, type LucideIcon } from 'lucide-react';
import { dismissToast, pauseToast, useUi, type Toast } from '../state/ui';
import { Avatar } from './Avatar';

const KIND_ICON: Record<Toast['kind'], LucideIcon | null> = {
  activity: null,
  success: CircleCheck,
  warning: TriangleAlert,
  error: CircleAlert,
  info: Info,
};

function ToastView({ t }: { t: Toast }) {
  const Icon = t.icon ?? KIND_ICON[t.kind];
  return (
    <div
      className="eu-toast"
      data-kind={t.kind}
      data-has-description={t.description ? true : undefined}
      role={t.kind === 'error' ? 'alert' : 'status'}
      onPointerEnter={() => pauseToast(t.id, true)}
      onPointerLeave={() => pauseToast(t.id, false)}
      onFocus={() => pauseToast(t.id, true)}
      onBlur={() => pauseToast(t.id, false)}
    >
      {t.profile ? (
        <Avatar profile={t.profile} size={20} />
      ) : Icon ? (
        <Icon className="eu-toast__icon" size={20} strokeWidth={1.75} aria-hidden="true" />
      ) : null}
      <div className="eu-toast__text">
        <span className="eu-toast__message">{t.message}</span>
        {t.description && <span className="eu-toast__description">{t.description}</span>}
      </div>
      {t.action && (
        <button
          type="button"
          className="eu-toast__action"
          onClick={() => {
            dismissToast(t.id);
            t.action!.onClick();
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  );
}

export function ToastStack() {
  const toasts = useUi((s) => s.toasts);
  return (
    <div className="eu-toast-stack" aria-live="polite" aria-relevant="additions text">
      {toasts.map((t) => (
        <ToastView key={t.id} t={t} />
      ))}
    </div>
  );
}
