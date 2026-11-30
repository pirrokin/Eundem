/**
 * Profils : liste, profil courant mémorisé, déverrouillage admin par PIN (jeton conservé localement, 30 jours).
 * Toute modification du profil courant ou du jeton est répercutée sur le client REST (en-têtes) et le WebSocket.
 */
import { create } from 'zustand';
import type { CreateProfileBody, Profile, ProfileRef, UpdateProfileBody } from '@eundem/shared';
import { api, configureApi, onAdminTokenRejected } from '../lib/api';
import { getSetting, getSettingOr, setSetting, type AdminTokenRecord } from '../lib/storage';
import { queryClient } from '../lib/queries';
import { ws } from '../lib/ws';

interface ProfilesState {
  profiles: Profile[];
  loaded: boolean;
  loading: boolean;
  error: string | null;
  currentId: string | null;
  /** Jeton admin en cours de validité (null sinon). */
  admin: AdminTokenRecord | null;

  load(): Promise<Profile[]>;
  /** Choisit le profil courant (le PIN éventuel doit avoir été validé avant via `unlock`). */
  select(profileId: string): void;
  /** Revient à « Qui écoute ? ». */
  signOut(): void;
  /** POST /api/admin/unlock → jeton gardé localement. */
  unlock(profileId: string, pin?: string): Promise<void>;
  /** Oublie le jeton admin (Verrouiller). */
  lock(): void;
  create(body: CreateProfileBody): Promise<Profile>;
  update(id: string, body: UpdateProfileBody): Promise<Profile>;
  /** Photo de profil envoyée au serveur. */
  uploadAvatar(id: string, file: File): Promise<Profile>;
  remove(id: string): Promise<void>;
  /** Après POST /api/setup : profil admin + jeton. */
  adoptSetup(profile: Profile, admin: { token: string; expiresAt: number }): void;
}

function validToken(rec: AdminTokenRecord | null | undefined): AdminTokenRecord | null {
  if (!rec || typeof rec !== 'object' || typeof rec.token !== 'string') return null;
  return rec.expiresAt > Date.now() ? rec : null;
}

function initialCurrentId(): string | null {
  const v = getSetting('profile.id');
  return v === null || v === undefined ? null : String(v);
}

function sync(currentId: string | null, admin: AdminTokenRecord | null): void {
  const token = admin && admin.profileId === currentId ? admin.token : null;
  configureApi({ profileId: currentId, adminToken: token });
  ws.send({ t: 'profile', profileId: currentId, adminToken: token });
}

const initialAdmin = validToken(getSetting('admin.token'));
const initialId = initialCurrentId();
configureApi({
  profileId: initialId,
  adminToken: initialAdmin && initialAdmin.profileId === initialId ? initialAdmin.token : null,
});

export const useProfiles = create<ProfilesState>()((set, get) => ({
  profiles: [],
  loaded: false,
  loading: false,
  error: null,
  currentId: initialId,
  admin: initialAdmin,

  async load() {
    set({ loading: true, error: null });
    try {
      const profiles = await api.profiles.list();
      const cur = get().currentId;
      const stillThere = cur ? profiles.some((p) => p.id === cur) : false;
      set({ profiles, loaded: true, loading: false });
      if (cur && !stillThere) get().signOut();
      const me = profiles.find((p) => p.id === get().currentId);
      if (me) setSetting('profile.cache', { id: me.id, name: me.name, color: me.color, emoji: null, avatarId: me.avatarId ?? null, isAdmin: me.isAdmin });
      return profiles;
    } catch (err) {
      set({ loading: false, error: err instanceof Error ? err.message : String(err) });
      throw err;
    }
  },

  select(profileId) {
    const prev = get().currentId;
    const me = get().profiles.find((p) => p.id === profileId) ?? null;
    let admin = get().admin;
    if (admin && admin.profileId !== profileId) admin = null;
    set({ currentId: profileId, admin });
    setSetting('profile.id', profileId);
    setSetting('profile.lastId', profileId);
    setSetting('admin.token', admin);
    if (me) setSetting('profile.cache', { id: me.id, name: me.name, color: me.color, emoji: null, avatarId: me.avatarId ?? null, isAdmin: me.isAdmin });
    sync(profileId, admin);
    if (prev !== profileId) queryClient.clear();
  },

  signOut() {
    set({ currentId: null, admin: null });
    setSetting('profile.id', null);
    setSetting('admin.token', null);
    sync(null, null);
    queryClient.clear();
  },

  async unlock(profileId, pin) {
    const res = await api.admin.unlock(pin ? { profileId, pin } : { profileId });
    const admin: AdminTokenRecord = { profileId, token: res.token, expiresAt: res.expiresAt };
    set({ admin });
    setSetting('admin.token', admin);
    if (get().currentId === profileId) sync(profileId, admin);
  },

  lock() {
    set({ admin: null });
    setSetting('admin.token', null);
    sync(get().currentId, null);
  },

  async create(body) {
    const profile = await api.profiles.create(body);
    set((s) => ({ profiles: [...s.profiles.filter((p) => p.id !== profile.id), profile] }));
    return profile;
  },

  async update(id, body) {
    const profile = await api.profiles.update(id, body);
    set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? profile : p)) }));
    return profile;
  },

  async uploadAvatar(id, file) {
    const profile = await api.profiles.uploadAvatar(id, file);
    set((s) => ({ profiles: s.profiles.map((p) => (p.id === id ? profile : p)) }));
    return profile;
  },

  async remove(id) {
    await api.profiles.remove(id);
    set((s) => ({ profiles: s.profiles.filter((p) => p.id !== id) }));
    if (get().currentId === id) get().signOut();
  },

  adoptSetup(profile, adminRes) {
    const admin: AdminTokenRecord = { profileId: profile.id, token: adminRes.token, expiresAt: adminRes.expiresAt };
    set((s) => ({ profiles: [...s.profiles.filter((p) => p.id !== profile.id), profile], loaded: true, admin }));
    setSetting('admin.token', admin);
    get().select(profile.id);
  },
}));

onAdminTokenRejected(() => {
  if (useProfiles.getState().admin) useProfiles.getState().lock();
});

/* ------------------------------------------------------------------- Sélecteurs */

let cachedMemo: { id: string | null; value: Profile | null } = { id: null, value: null };

/** Dernier profil connu (réglage « profile.cache »), mémoïsé pour les sélecteurs. */
function cachedAsProfile(id: string | null): Profile | null {
  if (!id) return null;
  if (cachedMemo.id === id) return cachedMemo.value;
  const c = getSetting('profile.cache');
  const value: Profile | null = c && c.id === id ? { ...c, avatarId: c.avatarId ?? null, tagline: null, createdAt: 0 } : null;
  cachedMemo = { id, value };
  return value;
}

/** Profil courant (repli sur le dernier profil connu tant que la liste n'est pas chargée, ex. serveur injoignable). */
export function useCurrentProfile(): Profile | null {
  return useProfiles((s) => s.profiles.find((p) => p.id === s.currentId) ?? cachedAsProfile(s.currentId));
}

export function currentProfile(): Profile | null {
  const s = useProfiles.getState();
  return s.profiles.find((p) => p.id === s.currentId) ?? null;
}

/** Profil courant pour l'affichage hors ligne (dernier connu). */
export function cachedProfile(): ProfileRef & { isAdmin: boolean } | null {
  const s = useProfiles.getState();
  const p = s.profiles.find((x) => x.id === s.currentId);
  if (p) return p;
  const c = getSetting('profile.cache');
  return c && c.id === s.currentId ? c : null;
}

/** Droits admin effectifs : jeton valide pour le profil courant. */
export function isAdminNow(): boolean {
  const s = useProfiles.getState();
  return !!s.admin && s.admin.profileId === s.currentId && s.admin.expiresAt > Date.now();
}

export function useIsAdmin(): boolean {
  return useProfiles((s) => !!s.admin && s.admin.profileId === s.currentId && s.admin.expiresAt > Date.now());
}

export function profileRef(p: Profile | null): ProfileRef | null {
  return p ? { id: p.id, name: p.name, color: p.color, emoji: p.emoji, avatarId: p.avatarId ?? null } : null;
}

/** Demander « Qui écoute ? » au démarrage. */
export function askProfileOnStartup(): boolean {
  return getSettingOr('profile.askOnStartup', false);
}
