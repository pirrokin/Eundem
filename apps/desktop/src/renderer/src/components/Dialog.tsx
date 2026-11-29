/**
 * Dialogues `.eu-dialog` (<dialog> modal natif : piège de focus, Échap = Annuler) — DESIGN §5.12, §10.5.
 * Rendu par <DialogHost/> depuis le store ui (confirmDialog / promptDialog / customDialog).
 * Focus initial sur l'action par défaut, toujours non destructive (sinon sur « Annuler »). React n'écrit pas l'attribut
 * `autofocus` (il appelle focus() au montage, quand le <dialog> est encore fermé) : l'élément à focaliser porte
 * `data-autofocus`, focalisé juste après showModal().
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '../lib/dom';
import { useUi, type DialogRequest } from '../state/ui';
import { Button } from './Button';

export interface DialogProps {
  title?: string;
  /** Nom accessible quand il n'y a pas de titre visible. */
  label?: string;
  size?: 'sm' | 'md' | 'lg';
  /** Échap, clic sur le voile. */
  onCancel: () => void;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
  labelledBy?: string;
}

let dialogSeq = 0;

/**
 * Dialogue modal générique (utilisable directement dans une vue). Focus initial : premier élément `[data-autofocus]`,
 * sinon l'action par défaut (`[data-default="true"]`), sinon le premier élément focalisable (comportement natif).
 */
export function Dialog({ title, label, size = 'sm', onCancel, children, actions, className }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const [titleId] = useState(() => `eu-dialog-title-${++dialogSeq}`);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const previous = document.activeElement as HTMLElement | null;
    if (!el.open) el.showModal();
    el.querySelector<HTMLElement>('[data-autofocus], [data-default="true"]')?.focus();
    return () => {
      if (el.open) el.close();
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className={cx('eu-dialog', className)}
      data-size={size}
      aria-labelledby={title ? titleId : undefined}
      aria-label={title ? undefined : label}
      onCancel={(e) => {
        e.preventDefault();
        onCancel();
      }}
      onPointerDown={(e) => {
        // Clic sur le voile (::backdrop) : la cible est le <dialog> lui-même, hors de sa boîte.
        if (e.target !== e.currentTarget) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) onCancel();
      }}
    >
      {title && (
        <h2 id={titleId} className="eu-dialog__title">
          {title}
        </h2>
      )}
      <div className="eu-dialog__body">{children}</div>
      {actions && <div className="eu-dialog__actions">{actions}</div>}
    </dialog>
  );
}

function ConfirmView({ d }: { d: Extract<DialogRequest, { kind: 'confirm' }> }) {
  const hasDefault = d.actions.some((a) => a.default);
  const cancelLabel = d.cancelLabel === undefined ? 'Annuler' : d.cancelLabel;
  const cancel =
    cancelLabel !== null ? (
      <Button variant="glass" data-autofocus={!hasDefault || undefined} onClick={() => d.resolve(null)}>
        {cancelLabel}
      </Button>
    ) : null;
  return (
    <Dialog
      title={d.title}
      size={d.size ?? 'sm'}
      onCancel={() => d.resolve(null)}
      actions={
        <>
          {d.cancelPosition !== 'end' && cancel}
          {d.actions.map((a) => (
            <Button
              key={a.id}
              variant={a.variant ?? (a.default ? 'accent' : 'glass')}
              icon={a.icon}
              data-default={a.default || undefined}
              onClick={() => d.resolve(a.id)}
            >
              {a.label}
            </Button>
          ))}
          {d.cancelPosition === 'end' && cancel}
        </>
      }
    >
      {typeof d.body === 'string' ? <p>{d.body}</p> : d.body}
    </Dialog>
  );
}

function PromptView({ d }: { d: Extract<DialogRequest, { kind: 'prompt' }> }) {
  const [value, setValue] = useState(d.initialValue ?? '');
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const v = value.trim();
    const err = d.validate ? d.validate(v) : v ? null : 'Ce champ est requis.';
    if (err) {
      setError(err);
      return;
    }
    d.resolve(v);
  };
  const Field = d.multiline ? 'textarea' : 'input';
  return (
    <Dialog
      title={d.title}
      onCancel={() => d.resolve(null)}
      actions={
        <>
          <Button variant="glass" onClick={() => d.resolve(null)}>
            Annuler
          </Button>
          <Button variant="accent" onClick={submit}>
            {d.confirmLabel}
          </Button>
        </>
      }
    >
      {d.body && (typeof d.body === 'string' ? <p>{d.body}</p> : d.body)}
      <label className="eu-field">
        <span className="eu-field__label">{d.label}</span>
        <Field
          className="eu-input"
          value={value}
          placeholder={d.placeholder}
          maxLength={d.maxLength ?? 200}
          data-autofocus
          aria-invalid={error ? true : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !(d.multiline && e.shiftKey)) {
              e.preventDefault();
              submit();
            }
          }}
          onFocus={(e) => e.currentTarget.select()}
        />
        {error && (
          <span className="eu-field__error" role="alert">
            {error}
          </span>
        )}
      </label>
    </Dialog>
  );
}

function CustomView({ d }: { d: Extract<DialogRequest, { kind: 'custom' }> }) {
  return (
    <Dialog title={d.title} label={d.label} size={d.size ?? 'md'} onCancel={() => d.resolve(undefined)}>
      {d.render((v) => d.resolve(v))}
    </Dialog>
  );
}

export function DialogHost() {
  const dialogs = useUi((s) => s.dialogs);
  return (
    <>
      {dialogs.map((d) =>
        d.kind === 'confirm' ? <ConfirmView key={d.id} d={d} /> : d.kind === 'prompt' ? <PromptView key={d.id} d={d} /> : <CustomView key={d.id} d={d} />,
      )}
    </>
  );
}
