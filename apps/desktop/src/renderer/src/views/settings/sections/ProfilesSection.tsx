/**
 * Réglages › Profils (DESIGN §6.15) : grille d'avatars 64 + « Ajouter un profil » ; édition (prénom, 12 couleurs, emoji
 * en grille 8×6, aperçu 96). Chacun modifie son propre profil ; l'admin modifie tous les profils, donne ou retire le
 * rôle admin, supprime un profil et change le code admin (PUT /api/admin/pin, 4 à 8 chiffres).
 */
import { useEffect, useState, type FormEvent } from 'react';
import { Check, KeyRound, Lock, LogOut, Plus, Trash2 } from 'lucide-react';
import type { Profile } from '@eundem/shared';
import { Avatar } from '../../../components/Avatar';
import { Button } from '../../../components/Button';
import { Switch } from '../../../components/Field';
import { api } from '../../../lib/api';
import { errorMessage } from '../../../lib/errors';
import { NNBSP, quote } from '../../../lib/format';
import { PIN_PATTERN, PROFILE_COLORS, PROFILE_EMOJIS, suggestColor } from '../../../lib/profile-options';
import { useConnection } from '../../../state/connection';
import { useCurrentProfile, useIsAdmin, useProfiles } from '../../../state/profiles';
import { confirmDialog, customDialog, toast } from '../../../state/ui';
import { ADMIN_REASON, AdminNotice, SettingGroup, SettingRow } from '../parts';

interface Draft {
  name: string;
  color: string;
  emoji: string | null;
}

function ProfileEditor({ profile, onCreated }: { profile: Profile | null; onCreated: (p: Profile) => void }) {
  const me = useCurrentProfile();
  const admin = useIsAdmin();
  const profiles = useProfiles((s) => s.profiles);
  const creating = profile === null;
  const canEdit = creating || admin || profile.id === me?.id;
  const initial = (): Draft =>
    profile ? { name: profile.name, color: profile.color, emoji: profile.emoji } : { name: '', color: suggestColor(profiles.map((p) => p.color)), emoji: null };
  const [draft, setDraft] = useState<Draft>(initial);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(initial()), [profile?.id, profile?.name, profile?.color, profile?.emoji]);
  const dirty = creating ? draft.name.trim().length > 0 : draft.name !== profile.name || draft.color !== profile.color || draft.emoji !== profile.emoji;
  const reason = canEdit ? undefined : "Seul un admin peut modifier le profil de quelqu'un d'autre";

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!dirty || !canEdit || !draft.name.trim()) return;
    setBusy(true);
    try {
      const body = { name: draft.name.trim(), color: draft.color, emoji: draft.emoji };
      if (creating) {
        const p = await useProfiles.getState().create(body);
        toast({ message: `Profil ${quote(p.name)} créé`, kind: 'success' });
        onCreated(p);
      } else {
        await useProfiles.getState().update(profile.id, body);
        toast({ message: 'Profil enregistré', kind: 'success' });
      }
    } catch (err) {
      toast({ message: errorMessage(err), kind: 'error' });
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="eu-settings__profile-editor" onSubmit={submit} aria-label={creating ? 'Nouveau profil' : `Profil de ${profile.name}`}>
      <div className="eu-settings__profile-preview">
        <Avatar profile={{ name: draft.name || '?', color: draft.color, emoji: draft.emoji }} size={96} />
      </div>
      <div className="eu-settings__profile-fields">
        <label className="eu-field">
          <span className="eu-field__label">Prénom</span>
          <input
            className="eu-input"
            value={draft.name}
            maxLength={40}
            disabled={!canEdit}
            title={reason}
            placeholder="Prénom"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <fieldset className="eu-field" disabled={!canEdit}>
          <legend className="eu-field__label">Couleur</legend>
          <div className="eu-swatches" role="radiogroup" aria-label="Couleur">
            {(PROFILE_COLORS.includes(draft.color as (typeof PROFILE_COLORS)[number]) ? [...PROFILE_COLORS] : [draft.color, ...PROFILE_COLORS]).map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={draft.color === c}
                aria-label={c}
                className="eu-swatch"
                style={{ ['--eu-swatch' as string]: c }}
                onClick={() => setDraft({ ...draft, color: c })}
              >
                {draft.color === c && <Check size={14} strokeWidth={3} aria-hidden="true" />}
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="eu-field" disabled={!canEdit}>
          <legend className="eu-field__label">Emoji</legend>
          <div className="eu-emoji-grid" role="radiogroup" aria-label="Emoji">
            <button type="button" role="radio" aria-checked={draft.emoji === null} className="eu-emoji-grid__item" data-kind="initial" onClick={() => setDraft({ ...draft, emoji: null })}>
              Aa
            </button>
            {PROFILE_EMOJIS.slice(0, 47).map((em) => (
              <button key={em} type="button" role="radio" aria-checked={draft.emoji === em} className="eu-emoji-grid__item" onClick={() => setDraft({ ...draft, emoji: em })}>
                {em}
              </button>
            ))}
          </div>
        </fieldset>
        <div className="eu-settings__actions">
          {!creating && dirty && (
            <Button type="button" variant="ghost" onClick={() => setDraft(initial())}>
              Annuler
            </Button>
          )}
          <Button type="submit" variant="accent" loading={busy} disabled={!dirty || !canEdit} disabledReason={reason}>
            {creating ? 'Créer le profil' : 'Enregistrer'}
          </Button>
        </div>
      </div>
    </form>
  );
}

function PinDialog({ close }: { close: (v?: boolean) => void }) {
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pinSet = useConnection((s) => s.info?.adminPinSet ?? false);
  const invalid = pin && !PIN_PATTERN.test(pin) ? 'Le code doit comporter de 4 à 8 chiffres.' : pin2 && pin !== pin2 ? 'Les deux codes ne sont pas identiques.' : null;
  const save = async (value: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await api.admin.setPin(value);
      await useConnection.getState().refresh();
      toast({ message: value ? 'Code admin changé' : 'Code admin retiré', kind: 'success' });
      close(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="eu-settings__dialog-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!invalid && PIN_PATTERN.test(pin) && pin === pin2) void save(pin);
      }}
    >
      <p className="eu-settings__dialog-text">Le code protège les réglages du Salon, du stockage et du serveur. Il s'applique à tous les profils admin.</p>
      <input data-autofocus className="eu-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} placeholder="Nouveau code" aria-label="Nouveau code" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
      <input className="eu-input" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} placeholder="Confirme le code" aria-label="Confirme le code" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, ''))} />
      {(invalid || error) && (
        <span className="eu-field__error" role="alert">
          {invalid ?? error}
        </span>
      )}
      <div className="eu-settings__dialog-actions">
        {pinSet && (
          <Button type="button" variant="danger" disabled={busy} onClick={() => void save(null)}>
            Retirer le code
          </Button>
        )}
        <span className="eu-settings__spacer" />
        <Button type="button" variant="glass" onClick={() => close(false)}>
          Annuler
        </Button>
        <Button type="submit" variant="accent" loading={busy} disabled={!PIN_PATTERN.test(pin) || pin !== pin2}>
          Enregistrer
        </Button>
      </div>
    </form>
  );
}

function AdminTools({ profile }: { profile: Profile }) {
  const admin = useIsAdmin();
  const me = useCurrentProfile();
  const adminCount = useProfiles((s) => s.profiles.filter((p) => p.isAdmin).length);
  const self = profile.id === me?.id;
  const lastAdmin = profile.isAdmin && adminCount <= 1;
  return (
    <SettingGroup title="Administration">
      <SettingRow label="Admin" help={lastAdmin ? 'Il faut au moins un profil admin.' : 'Règle le Salon, les permissions, le stockage et le serveur.'}>
        <Switch
          label={`${profile.name} est admin`}
          checked={profile.isAdmin}
          disabled={!admin || lastAdmin}
          disabledReason={!admin ? ADMIN_REASON : 'Il faut au moins un profil admin'}
          onChange={async (on) => {
            try {
              await useProfiles.getState().update(profile.id, { isAdmin: on });
            } catch (err) {
              toast({ message: errorMessage(err), kind: 'error' });
            }
          }}
        />
      </SettingRow>
      <SettingRow label="Code admin" help="4 à 8 chiffres, demandés pour les réglages réservés aux admins.">
        <Button size="sm" icon={KeyRound} disabled={!admin} disabledReason={ADMIN_REASON} onClick={() => void customDialog<boolean>({ title: 'Changer le code admin', render: (close) => <PinDialog close={close} /> })}>
          Changer le code admin
        </Button>
      </SettingRow>
      <SettingRow label="Supprimer le profil" help="Ses favoris, playlists et son historique seront perdus.">
        <Button
          size="sm"
          variant="danger"
          icon={Trash2}
          disabled={!admin || lastAdmin}
          disabledReason={!admin ? ADMIN_REASON : 'Il faut au moins un profil admin'}
          onClick={async () => {
            const r = await confirmDialog({
              title: `Supprimer le profil ${quote(profile.name)}${NNBSP}?`,
              body: 'Ses favoris, playlists et son historique seront perdus.',
              actions: [{ id: 'ok', label: 'Supprimer le profil', variant: 'danger' }],
            });
            if (r !== 'ok') return;
            try {
              await useProfiles.getState().remove(profile.id);
              toast({ message: `Profil ${quote(profile.name)} supprimé`, kind: 'success' });
            } catch (err) {
              toast({ message: errorMessage(err), kind: 'error' });
            }
          }}
        >
          {self ? 'Supprimer mon profil…' : 'Supprimer le profil…'}
        </Button>
      </SettingRow>
    </SettingGroup>
  );
}

export function ProfilesSection() {
  const profiles = useProfiles((s) => s.profiles);
  const me = useCurrentProfile();
  const admin = useIsAdmin();
  const [selected, setSelected] = useState<string | 'new'>(() => me?.id ?? 'new');
  const profile = selected === 'new' ? null : (profiles.find((p) => p.id === selected) ?? me ?? null);
  useEffect(() => {
    if (selected !== 'new' && !profiles.some((p) => p.id === selected) && me) setSelected(me.id);
  }, [profiles, selected, me]);

  return (
    <>
      {me?.isAdmin && <AdminNotice what="les autres profils et le code admin" />}
      <SettingGroup title="Qui écoute" kind="bare">
        <div className="eu-settings__profiles" role="radiogroup" aria-label="Profil à modifier">
          {profiles.map((p) => (
            <button key={p.id} type="button" role="radio" aria-checked={selected === p.id} className="eu-settings__profile" onClick={() => setSelected(p.id)}>
              <Avatar profile={p} size={64} admin={p.isAdmin} decorative />
              <span className="eu-settings__profile-name">
                {p.name}
                {p.id === me?.id && <span className="eu-settings__profile-me"> (toi)</span>}
              </span>
            </button>
          ))}
          <button type="button" role="radio" aria-checked={selected === 'new'} className="eu-settings__profile" data-kind="add" onClick={() => setSelected('new')}>
            <span className="eu-settings__profile-add" aria-hidden="true">
              <Plus size={24} strokeWidth={1.75} />
            </span>
            <span className="eu-settings__profile-name">Ajouter un profil</span>
          </button>
        </div>
      </SettingGroup>
      <SettingGroup title={profile ? (profile.id === me?.id ? 'Ton profil' : `Profil de ${profile.name}`) : 'Nouveau profil'}>
        <ProfileEditor profile={profile} onCreated={(p) => setSelected(p.id)} />
      </SettingGroup>
      {profile && (admin || profile.isAdmin || me?.isAdmin) && <AdminTools profile={profile} />}
      {profile && profile.id === me?.id && (
        <SettingGroup title="Session">
          <SettingRow label="Changer de profil" help={`Revenir à l'écran ${quote(`Qui écoute${NNBSP}?`)}.`}>
            <Button size="sm" icon={LogOut} onClick={() => useProfiles.getState().signOut()}>
              Changer de profil
            </Button>
          </SettingRow>
          {admin && me?.isAdmin && (
            <SettingRow label="Verrouiller" help="Oublie le code admin sur cet appareil.">
              <Button size="sm" icon={Lock} onClick={() => useProfiles.getState().lock()}>
                Verrouiller
              </Button>
            </SettingRow>
          )}
        </SettingGroup>
      )}
    </>
  );
}
