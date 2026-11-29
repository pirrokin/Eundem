/**
 * Accueil et « Qui écoute ? » (DESIGN §6.16) : plein écran, carte centrale de 520 px, points d'étape de 6 px,
 * bande haute draggable de 48 px.
 *  1. Serveur (desktop, 1er lancement) — adresse + test GET /api/info ;
 *  2. Première configuration (needsSetup) — premier profil admin + code facultatif (POST /api/setup) ;
 *  3. Qui écoute ? — choix / création de profil, pavé de code pour l'admin ;
 *  4. Ce PC et l'enceinte (desktop, une fois).
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router';
import { Check, Delete, Laptop, Lock, Plus, Server, Speaker, WifiOff } from 'lucide-react';
import type { Profile } from '@eundem/shared';
import { continueAfterProfile, continueAfterServer, continueAfterSetup, useGate, type Gate } from '../../app/gate';
import { Avatar } from '../../components/Avatar';
import { Button } from '../../components/Button';
import { api } from '../../lib/api';
import { DEFAULT_SERVER_URL, isDesktop } from '../../lib/env';
import { ApiError, errorMessage } from '../../lib/errors';
import { PIN_PATTERN, PROFILE_COLORS, PROFILE_EMOJIS, suggestColor } from '../../lib/profile-options';
import { getSetting, setSetting } from '../../lib/storage';
import { useConnection } from '../../state/connection';
import { useProfiles } from '../../state/profiles';
import { useSpeaker } from '../../state/speaker';
import { toast } from '../../state/ui';
import { useIsMobile } from '../../state/viewport';
import { Backdrop } from '../../theme/Backdrop';
import { Logo } from '../../layout/Logo';
import './onboarding.css';

/* ------------------------------------------------------------------------- Cadre */

function stepsFor(gate: Gate, needsSetup: boolean): { steps: string[]; current: number } {
  const steps = [...(isDesktop ? ['server'] : []), ...(needsSetup ? ['setup'] : []), 'profiles', ...(isDesktop ? ['speaker'] : [])];
  const key = gate === 'unreachable' ? 'server' : gate;
  return { steps, current: Math.max(0, steps.indexOf(key)) };
}

function Frame({ gate, children, wide }: { gate: Gate; children: React.ReactNode; wide?: boolean }) {
  const needsSetup = useConnection((s) => !!s.info?.needsSetup);
  const { steps, current } = stepsFor(gate, needsSetup || gate === 'setup');
  return (
    <div className="eu-onboarding" data-step={gate}>
      <Backdrop />
      <div className="eu-onboarding__top">
        <Logo size={24} withName />
      </div>
      <main className="eu-onboarding__card" data-wide={wide || undefined}>
        {children}
        {steps.length > 1 && (
          <div className="eu-onboarding__dots" aria-label={`Étape ${current + 1} sur ${steps.length}`} role="img">
            {steps.map((s, i) => (
              <span key={s} className="eu-onboarding__dot" data-active={i === current || undefined} data-done={i < current || undefined} />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

/* ---------------------------------------------------------------------- 1. Serveur */

function ServerStep() {
  const connection = useConnection();
  const [url, setUrl] = useState(() => (connection.configured ? connection.serverUrl : getSetting('server.url') || DEFAULT_SERVER_URL));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(connection.status === 'unreachable' || connection.status === 'incompatible' ? connection.error : null);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await useConnection.getState().connectTo(url);
      await continueAfterServer();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="eu-onboarding__form" onSubmit={submit}>
      <span className="eu-onboarding__icon" aria-hidden="true">
        <Server size={28} strokeWidth={1.75} />
      </span>
      <h1 className="eu-onboarding__title">Bienvenue dans Eundem</h1>
      <p className="eu-onboarding__text">Indique l'adresse du serveur Eundem de la maison. Tu la trouveras sur l'écran du serveur ou auprès de l'admin.</p>
      <label className="eu-field">
        <span className="eu-field__label">Adresse du serveur</span>
        <input
          className="eu-input"
          type="url"
          inputMode="url"
          value={url}
          spellCheck={false}
          autoFocus
          aria-invalid={error ? true : undefined}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={DEFAULT_SERVER_URL}
        />
        {error && (
          <span className="eu-field__error" role="alert">
            {error}
          </span>
        )}
      </label>
      <div className="eu-onboarding__actions">
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!url.trim()}>
          {busy ? 'Connexion…' : 'Se connecter'}
        </Button>
      </div>
    </form>
  );
}

/** Web : serveur injoignable (même origine). */
function UnreachableStep() {
  const error = useConnection((s) => s.error);
  const [busy, setBusy] = useState(false);
  return (
    <div className="eu-onboarding__form">
      <span className="eu-onboarding__icon" data-tone="warning" aria-hidden="true">
        <WifiOff size={28} strokeWidth={1.75} />
      </span>
      <h1 className="eu-onboarding__title">Serveur injoignable</h1>
      <p className="eu-onboarding__text">{error ?? "Impossible de joindre le serveur. Vérifie qu'il est allumé et que tu es sur le même réseau."}</p>
      <div className="eu-onboarding__actions">
        <Button
          variant="primary"
          size="lg"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            const info = await useConnection.getState().refresh();
            setBusy(false);
            if (info) await continueAfterServer();
          }}
        >
          Réessayer
        </Button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------- Formulaire de profil */

interface ProfileDraft {
  name: string;
  color: string;
  emoji: string | null;
}

function ProfileFields({ draft, onChange, autoFocus }: { draft: ProfileDraft; onChange: (d: ProfileDraft) => void; autoFocus?: boolean }) {
  return (
    <div className="eu-profile-form">
      <div className="eu-profile-form__preview">
        <Avatar profile={{ name: draft.name || '?', color: draft.color, emoji: draft.emoji }} size={72} />
      </div>
      <label className="eu-field">
        <span className="eu-field__label">Prénom</span>
        <input
          className="eu-input"
          value={draft.name}
          maxLength={40}
          autoFocus={autoFocus}
          autoComplete="given-name"
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="Kinam"
        />
      </label>
      <fieldset className="eu-field">
        <legend className="eu-field__label">Couleur</legend>
        <div className="eu-swatches" role="radiogroup" aria-label="Couleur">
          {PROFILE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={draft.color === c}
              aria-label={c}
              className="eu-swatch"
              style={{ ['--eu-swatch' as string]: c }}
              onClick={() => onChange({ ...draft, color: c })}
            >
              {draft.color === c && <Check size={14} strokeWidth={3} aria-hidden="true" />}
            </button>
          ))}
        </div>
      </fieldset>
      <fieldset className="eu-field">
        <legend className="eu-field__label">Emoji</legend>
        <div className="eu-emoji-grid" role="radiogroup" aria-label="Emoji">
          <button type="button" role="radio" aria-checked={draft.emoji === null} className="eu-emoji-grid__item" data-kind="initial" onClick={() => onChange({ ...draft, emoji: null })}>
            Aa
          </button>
          {PROFILE_EMOJIS.slice(0, 23).map((e) => (
            <button key={e} type="button" role="radio" aria-checked={draft.emoji === e} className="eu-emoji-grid__item" onClick={() => onChange({ ...draft, emoji: e })}>
              {e}
            </button>
          ))}
        </div>
      </fieldset>
    </div>
  );
}

/* ----------------------------------------------------------- 2. Première configuration */

function SetupStep() {
  const [draft, setDraft] = useState<ProfileDraft>(() => ({ name: '', color: suggestColor([]), emoji: null }));
  const [usePin, setUsePin] = useState(true);
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pinError = usePin && pin && !PIN_PATTERN.test(pin) ? 'Le code doit comporter de 4 à 8 chiffres.' : usePin && pin2 && pin !== pin2 ? 'Les deux codes ne sont pas identiques.' : null;
  const valid = draft.name.trim().length > 0 && (!usePin || (PIN_PATTERN.test(pin) && pin === pin2));
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.setup({ profile: { name: draft.name.trim(), color: draft.color, emoji: draft.emoji }, pin: usePin ? pin : null });
      useProfiles.getState().adoptSetup(res.profile, res.admin);
      await useConnection.getState().refresh();
      continueAfterProfile();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'conflict') {
        // Quelqu'un d'autre a terminé la configuration entre-temps.
        await useProfiles.getState().load().catch(() => undefined);
        continueAfterSetup();
        return;
      }
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="eu-onboarding__form" onSubmit={submit}>
      <h1 className="eu-onboarding__title">Crée le premier profil</h1>
      <p className="eu-onboarding__text">Ce profil sera l'admin : il règle le Salon, les permissions et le stockage.</p>
      <ProfileFields draft={draft} onChange={setDraft} autoFocus />
      <fieldset className="eu-field">
        <legend className="eu-field__label">Code admin</legend>
        <div className="eu-onboarding__pin-choice">
          <label className="eu-radio">
            <input type="radio" name="pin" checked={usePin} onChange={() => setUsePin(true)} /> Code de 4 à 8 chiffres
          </label>
          <label className="eu-radio">
            <input type="radio" name="pin" checked={!usePin} onChange={() => setUsePin(false)} /> Pas de code
          </label>
        </div>
        {usePin && (
          <div className="eu-onboarding__pins">
            <input className="eu-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} placeholder="Code" aria-label="Code admin" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
            <input className="eu-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} placeholder="Confirme le code" aria-label="Confirme le code" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} />
          </div>
        )}
        {(pinError || error) && (
          <span className="eu-field__error" role="alert">
            {pinError ?? error}
          </span>
        )}
      </fieldset>
      <div className="eu-onboarding__actions">
        <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!valid}>
          Créer le profil
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------------- Pavé de code */

export interface PinPadProps {
  /** Profil affiché (avatar, libellé) ; par défaut, c'est lui qui est déverrouillé. */
  profile: Pick<Profile, 'id' | 'name' | 'color' | 'emoji'>;
  onCancel: () => void;
  onDone: () => void;
  /** Vérification du code (défaut : `useProfiles.unlock(profile.id, pin)`, qui garde le jeton admin). */
  verify?: (pin: string) => Promise<void>;
  /** Dans un dialogue (app/adminCode.tsx) : titre en h2. */
  inDialog?: boolean;
}

/** Pavé de code admin `.eu-pin-pad` (DESIGN §6.16) : points 12 px, touches de 64 px, saisie clavier, secousse si erreur. */
export function PinPad({ profile, onCancel, onDone, verify, inDialog }: PinPadProps) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const Title = inDialog ? 'h2' : 'h1';

  const submit = async (value = pin) => {
    if (value.length < 4 || busy) return;
    setBusy(true);
    try {
      await (verify ? verify(value) : useProfiles.getState().unlock(profile.id, value));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError && err.code === 'rate_limited' ? err.message : err instanceof ApiError && err.code !== 'network' ? 'Code incorrect.' : errorMessage(err));
      setPin('');
      setShake((n) => n + 1);
    } finally {
      setBusy(false);
    }
  };
  const press = (d: string) => {
    setError(null);
    setPin((p) => (p.length < 8 ? p + d : p));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (/^\d$/.test(e.key)) {
      e.preventDefault();
      press(e.key);
    } else if (e.key === 'Backspace') {
      e.preventDefault();
      setPin((p) => p.slice(0, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };
  const dots = Math.max(4, pin.length);
  return (
    <div ref={ref} className="eu-pin-pad" tabIndex={-1} data-autofocus onKeyDown={onKey} aria-label={`Code admin de ${profile.name}`} role="group">
      <Avatar profile={profile} size={64} admin decorative />
      <Title className="eu-onboarding__title">Code admin</Title>
      <div key={shake} className="eu-pin-pad__dots" data-shake={shake > 0 || undefined} aria-hidden="true">
        {Array.from({ length: dots }, (_, i) => (
          <span key={i} className="eu-pin-pad__dot" data-filled={i < pin.length || undefined} />
        ))}
      </div>
      {/* Annonce de la saisie (les points sont décoratifs) */}
      <p className="eu-pin-pad__status" aria-live="polite">
        {pin.length === 0 ? 'Aucun chiffre saisi' : pin.length === 1 ? '1 chiffre saisi' : `${pin.length} chiffres saisis`}
      </p>
      <p className="eu-pin-pad__error" role="alert">
        {error ?? ' '}
      </p>
      <div className="eu-pin-pad__keys">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
          <button key={d} type="button" className="eu-pin-pad__key" onClick={() => press(d)}>
            {d}
          </button>
        ))}
        <button type="button" className="eu-pin-pad__key" data-kind="text" onClick={onCancel}>
          Annuler
        </button>
        <button type="button" className="eu-pin-pad__key" onClick={() => press('0')}>
          0
        </button>
        <button type="button" className="eu-pin-pad__key" data-kind="icon" aria-label="Effacer" onClick={() => setPin((p) => p.slice(0, -1))}>
          <Delete size={22} strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      <Button variant="primary" size="lg" loading={busy} disabled={pin.length < 4} onClick={() => void submit()}>
        Valider
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------------ 3. Qui écoute ? */

function ProfilePicker() {
  const profiles = useProfiles((s) => s.profiles);
  const lastId = useMemo(() => getSetting('profile.lastId') ?? null, []);
  const adminPinSet = useConnection((s) => s.info?.adminPinSet ?? true);
  const mobile = useIsMobile();
  const [pinFor, setPinFor] = useState<Profile | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>({ name: '', color: PROFILE_COLORS[0], emoji: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const gridRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const target = gridRef.current?.querySelector<HTMLElement>(`[data-profile="${lastId ?? ''}"]`) ?? gridRef.current?.querySelector<HTMLElement>('.eu-profile-picker__item');
    target?.focus();
  }, [lastId, creating, pinFor]);

  const finish = (p: Profile) => {
    useProfiles.getState().select(p.id);
    if (mobile) toast({ message: 'Bienvenue ! Ajoute un morceau à la file.', kind: 'success' });
    continueAfterProfile();
  };

  const choose = async (p: Profile) => {
    setError(null);
    if (p.isAdmin) {
      const s = useProfiles.getState();
      const valid = s.admin && s.admin.profileId === p.id && s.admin.expiresAt > Date.now();
      if (!valid && adminPinSet) {
        setPinFor(p);
        return;
      }
      if (!valid) {
        try {
          await useProfiles.getState().unlock(p.id);
        } catch (err) {
          setError(errorMessage(err));
          return;
        }
      }
    }
    finish(p);
  };

  if (pinFor) {
    return <PinPad profile={pinFor} onCancel={() => setPinFor(null)} onDone={() => finish(pinFor)} />;
  }

  if (creating) {
    return (
      <form
        className="eu-onboarding__form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!draft.name.trim()) return;
          setBusy(true);
          setError(null);
          try {
            const p = await useProfiles.getState().create({ name: draft.name.trim(), color: draft.color, emoji: draft.emoji });
            finish(p);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1 className="eu-onboarding__title">Ajouter un profil</h1>
        <ProfileFields draft={draft} onChange={setDraft} autoFocus />
        {error && (
          <span className="eu-field__error" role="alert">
            {error}
          </span>
        )}
        <div className="eu-onboarding__actions">
          <Button variant="glass" size="lg" onClick={() => setCreating(false)}>
            Annuler
          </Button>
          <Button type="submit" variant="primary" size="lg" loading={busy} disabled={!draft.name.trim()}>
            Créer
          </Button>
        </div>
      </form>
    );
  }

  return (
    <div className="eu-profile-picker">
      <h1 className="eu-onboarding__title eu-profile-picker__title">Qui écoute ?</h1>
      {/* Liste de boutons : le rôle listitem est porté par les <li>, pas par les boutons (sinon plus aucun bouton annoncé). */}
      <ul ref={gridRef} className="eu-profile-picker__grid" role="list">
        {profiles.map((p) => (
          <li key={p.id} className="eu-profile-picker__cell">
            <button type="button" className="eu-profile-picker__item" data-profile={p.id} onClick={() => void choose(p)}>
              <Avatar profile={p} size={mobile ? 72 : 96} decorative />
              <span className="eu-profile-picker__name">
                {p.name}
                {p.isAdmin && <Lock size={16} strokeWidth={2} aria-label="Admin" className="eu-profile-picker__lock" />}
              </span>
            </button>
          </li>
        ))}
        <li className="eu-profile-picker__cell">
          <button
            type="button"
            className="eu-profile-picker__item"
            data-kind="add"
            onClick={() => {
              setDraft({ name: '', color: suggestColor(profiles.map((p) => p.color)), emoji: null });
              setCreating(true);
            }}
          >
            <span className="eu-profile-picker__add" aria-hidden="true">
              <Plus size={32} strokeWidth={1.75} />
            </span>
            <span className="eu-profile-picker__name">Ajouter un profil</span>
          </button>
        </li>
      </ul>
      {error && (
        <p className="eu-field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ 4. Ce PC et l'enceinte */

function SpeakerStep() {
  const navigate = useNavigate();
  const done = (speaker: boolean) => {
    setSetting('onboarding.speakerAsked', true);
    useGate.getState().set('ready');
    if (speaker) {
      useSpeaker.getState().setEnabled(true);
      navigate('/settings/enceintes');
    }
  };
  return (
    <div className="eu-onboarding__form">
      <h1 className="eu-onboarding__title">Ce PC est-il branché à l'enceinte du Salon ?</h1>
      <p className="eu-onboarding__text">
        Un seul appareil joue la musique du Salon (en Bluetooth ou par câble sur la Hisense) ; tous les autres la pilotent.
      </p>
      <div className="eu-onboarding__choices">
        <button type="button" className="eu-choice-card" autoFocus onClick={() => done(false)}>
          <Laptop size={28} strokeWidth={1.5} aria-hidden="true" />
          <span className="eu-choice-card__title">Non, c'est mon PC</span>
          <span className="eu-choice-card__text">J'écoute en perso et je pilote le Salon.</span>
        </button>
        <button type="button" className="eu-choice-card" data-tone="salon" onClick={() => done(true)}>
          <Speaker size={28} strokeWidth={1.5} aria-hidden="true" />
          <span className="eu-choice-card__title">Oui, c'est le PC du salon</span>
          <span className="eu-choice-card__text">Ce PC devient l'enceinte : il joue la file commune.</span>
        </button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------------------- Vue */

export function OnboardingView() {
  const gate = useGate((s) => s.gate);
  return (
    <Frame gate={gate} wide={gate === 'profiles'}>
      {gate === 'server' && <ServerStep />}
      {gate === 'unreachable' && <UnreachableStep />}
      {gate === 'setup' && <SetupStep />}
      {gate === 'profiles' && <ProfilePicker />}
      {gate === 'speaker' && <SpeakerStep />}
    </Frame>
  );
}
