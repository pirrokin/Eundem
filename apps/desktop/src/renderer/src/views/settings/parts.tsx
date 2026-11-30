/**
 * Briques des Réglages (DESIGN §6.15) : groupe `.eu-setting-group` (panneau de lignes), ligne `.eu-setting-row`
 * (56 px min : libellé 14/500, aide 13 `--eu-text-3`, contrôle à droite), avis en tête de section, garde admin.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Lock, TriangleAlert, Info, type LucideIcon } from 'lucide-react';
import { Button } from '../../components/Button';
import { unlockAdminInteractive } from '../../app/adminCode';
import { cx } from '../../lib/dom';
import { NNBSP } from '../../lib/format';
import { useConnection } from '../../state/connection';
import { useCurrentProfile, useIsAdmin, useProfiles } from '../../state/profiles';

/** Raison affichée sur un contrôle réservé aux admins. */
export const ADMIN_REASON = 'Réservé aux admins';

export function SettingGroup({
  title,
  description,
  children,
  footer,
  className,
  kind,
}: {
  title?: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
  /** 'bare' : pas de panneau (cartes, grilles). */
  kind?: 'bare';
}) {
  const id = useId();
  return (
    <section className={cx('eu-setting-group', className)} data-kind={kind} aria-labelledby={title ? id : undefined}>
      {(title || description) && (
        <header className="eu-setting-group__header">
          {title && (
            <h2 className="eu-setting-group__title" id={id}>
              {title}
            </h2>
          )}
          {description && <p className="eu-setting-group__description">{description}</p>}
        </header>
      )}
      <div className="eu-setting-group__body">{children}</div>
      {footer && <div className="eu-setting-group__footer">{footer}</div>}
    </section>
  );
}

export function SettingRow({
  label,
  help,
  children,
  htmlFor,
  stack,
  className,
  icon: Icon,
}: {
  label: ReactNode;
  help?: ReactNode;
  children?: ReactNode;
  /** Associe le libellé à un champ (<label for>). */
  htmlFor?: string;
  /** Contrôle sous le libellé (champ large, curseur). */
  stack?: boolean;
  className?: string;
  icon?: LucideIcon;
}) {
  const Label = htmlFor ? 'label' : 'span';
  return (
    <div className={cx('eu-setting-row', className)} data-stack={stack || undefined}>
      {Icon && (
        <span className="eu-setting-row__icon" aria-hidden="true">
          <Icon size={18} strokeWidth={1.75} />
        </span>
      )}
      <div className="eu-setting-row__text">
        <Label className="eu-setting-row__label" htmlFor={htmlFor}>
          {label}
        </Label>
        {help && <span className="eu-setting-row__help">{help}</span>}
      </div>
      {children !== undefined && <div className="eu-setting-row__control">{children}</div>}
    </div>
  );
}

/** Avis en tête de section (`.eu-settings__notice[data-kind]`). */
export function Notice({
  kind = 'info',
  children,
  action,
  icon,
}: {
  kind?: 'info' | 'warning' | 'error';
  children: ReactNode;
  action?: ReactNode;
  icon?: LucideIcon;
}) {
  const Icon = icon ?? (kind === 'info' ? Info : TriangleAlert);
  return (
    <div className="eu-settings__notice" data-kind={kind} role={kind === 'error' ? 'alert' : 'status'}>
      <Icon size={16} strokeWidth={2} aria-hidden="true" />
      <div className="eu-settings__notice-text">{children}</div>
      {action && <div className="eu-settings__notice-action">{action}</div>}
    </div>
  );
}

/**
 * Bandeau des sections admin : profil admin non déverrouillé → « Déverrouiller » (pavé de code) ; profil non admin →
 * lecture seule. Sans code admin défini sur le serveur, un profil admin est déverrouillé d'office.
 */
export function AdminNotice({ what }: { what: string }) {
  const admin = useIsAdmin();
  const me = useCurrentProfile();
  const pinSet = useConnection((s) => s.info?.adminPinSet ?? true);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (admin || tried || !me?.isAdmin || pinSet) return;
    setTried(true);
    void useProfiles.getState().unlock(me.id).catch(() => undefined);
  }, [admin, tried, me, pinSet]);
  if (admin) return null;
  if (me?.isAdmin) {
    return (
      <Notice
        icon={Lock}
        action={
          <Button size="sm" variant="accent" icon={Lock} onClick={() => void unlockAdminInteractive(me)}>
            Déverrouiller
          </Button>
        }
      >
        Entre le code admin pour modifier {what}.
      </Notice>
    );
  }
  return <Notice icon={Lock}>Lecture seule{NNBSP}: seul un admin peut modifier {what}.</Notice>;
}

/** Champ texte + bouton d'enregistrement (validé à Entrée ou au clic). */
export function TextSetting({
  id,
  value,
  onSave,
  placeholder,
  disabled,
  disabledReason,
  mono,
  saveLabel = 'Enregistrer',
  inputMode,
  maxLength,
  type = 'text',
}: {
  id?: string;
  value: string;
  onSave: (value: string) => Promise<void> | void;
  placeholder?: string;
  disabled?: boolean;
  disabledReason?: string;
  mono?: boolean;
  saveLabel?: string;
  inputMode?: 'text' | 'url' | 'numeric';
  maxLength?: number;
  type?: 'text' | 'url' | 'number';
}) {
  const [draft, setDraft] = useState(value);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const dirty = draft !== value;
  const save = async () => {
    if (!dirty || disabled) return;
    setBusy(true);
    try {
      await onSave(draft);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="eu-settings__inline-field">
      <input
        id={id}
        className="eu-input"
        data-mono={mono || undefined}
        type={type}
        inputMode={inputMode}
        value={draft}
        maxLength={maxLength}
        placeholder={placeholder}
        disabled={disabled}
        title={disabled ? disabledReason : undefined}
        spellCheck={false}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void save();
          if (e.key === 'Escape' && dirty) {
            e.stopPropagation();
            setDraft(value);
          }
        }}
      />
      {dirty && (
        <Button size="sm" variant="accent" loading={busy} onClick={() => void save()}>
          {saveLabel}
        </Button>
      )}
    </div>
  );
}
