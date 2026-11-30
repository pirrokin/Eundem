/**
 * Profils (sans mot de passe ; l'admin est protégé par PIN, voir auth.ts).
 */
import type { CreateProfileBody, Profile, ProfileRef, UpdateProfileBody } from '@eundem/shared';
import type { AppContext, ProfileService } from '../context.js';
import { badRequest, conflict, notFound } from '../errors.js';
import type { AuthServiceImpl } from './auth.js';
import { isSafeId, randomId } from './ids.js';
import { normalizeText } from './text.js';

/** Palette des avatars, attribuée automatiquement quand aucune couleur n'est fournie. */
export const PROFILE_PALETTE = [
  '#fa2d48',
  '#ff9f0a',
  '#ffd60a',
  '#30d158',
  '#64d2ff',
  '#0a84ff',
  '#5e5ce6',
  '#bf5af2',
  '#ff375f',
  '#ac8e68',
] as const;

interface ProfileRow {
  id: string;
  name: string;
  color: string;
  emoji: string | null;
  avatar_id: string | null;
  tagline: string | null;
  is_admin: number;
  created_at: number;
}

function toProfile(r: ProfileRow): Profile {
  return {
    id: r.id,
    name: r.name,
    color: r.color,
    emoji: r.emoji,
    avatarId: r.avatar_id ?? null,
    tagline: r.tagline ?? null,
    isAdmin: r.is_admin === 1,
    createdAt: r.created_at,
  };
}

/** Référence légère embarquée dans la file, les playlists et les événements. */
export function profileRef(p: Profile): ProfileRef {
  return { id: p.id, name: p.name, color: p.color, emoji: p.emoji, avatarId: p.avatarId };
}

function cleanTagline(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw badRequest('Le statut doit être une chaîne de caractères.');
  const s = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length > 60) throw badRequest('Le statut doit faire au plus 60 caractères.');
  return s;
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string') throw badRequest('Le prénom doit être une chaîne de caractères.');
  const s = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) throw badRequest('Le prénom ne peut pas être vide.');
  if (s.length > 40) throw badRequest('Le prénom doit faire au plus 40 caractères.');
  return s;
}

function cleanColor(value: unknown): string {
  if (typeof value !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(value.trim())) {
    throw badRequest('La couleur doit être au format #rrggbb.');
  }
  return value.trim().toLowerCase();
}

function cleanEmoji(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw badRequest("L'emoji doit être une chaîne de caractères.");
  const s = value.trim();
  if (!s) return null;
  if (s.length > 16 || /\s/.test(s)) throw badRequest("L'emoji est invalide (un seul emoji, sans espace).");
  return s;
}

export function createProfileService(ctx: AppContext): ProfileService {
  const { db, bus } = ctx;
  const stmt = {
    list: db.prepare('SELECT * FROM profiles ORDER BY created_at, rowid'),
    get: db.prepare('SELECT * FROM profiles WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM profiles'),
    countAdmins: db.prepare('SELECT COUNT(*) AS n FROM profiles WHERE is_admin = 1'),
    insert: db.prepare('INSERT INTO profiles (id, name, color, emoji, avatar_id, tagline, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'),
    update: db.prepare('UPDATE profiles SET name = ?, color = ?, emoji = ?, avatar_id = ?, tagline = ?, is_admin = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM profiles WHERE id = ?'),
  };

  const list = (): Profile[] => (stmt.list.all() as unknown as ProfileRow[]).map(toProfile);
  const get = (id: string | null | undefined): Profile | null => {
    if (!isSafeId(id)) return null;
    const row = stmt.get.get(id) as unknown as ProfileRow | undefined;
    return row ? toProfile(row) : null;
  };
  const adminCount = () => (stmt.countAdmins.get() as { n: number }).n;

  const assertUniqueName = (name: string, exceptId?: string) => {
    const key = normalizeText(name);
    if (list().some((p) => p.id !== exceptId && normalizeText(p.name) === key)) {
      throw conflict('Un profil porte déjà ce prénom.');
    }
  };

  const pickColor = (): string => {
    const used = new Set(list().map((p) => p.color.toLowerCase()));
    return PROFILE_PALETTE.find((c) => !used.has(c)) ?? PROFILE_PALETTE[used.size % PROFILE_PALETTE.length]!;
  };

  const changed = () => bus.emit('profiles.changed', {});
  /** Jetons admin d'un profil rétrogradé ou supprimé : révoqués (et non simplement suspendus). */
  const revokeTokens = (id: string) => (ctx.auth as Partial<AuthServiceImpl> | undefined)?.revokeProfileTokens?.(id);

  return {
    list,
    get,
    ref(id) {
      const p = get(id);
      return p ? profileRef(p) : null;
    },
    count: () => (stmt.count.get() as { n: number }).n,
    create(input: CreateProfileBody & { isAdmin?: boolean }) {
      if (!input || typeof input !== 'object') throw badRequest('Profil invalide.');
      const name = cleanName(input.name);
      assertUniqueName(name);
      const color = input.color === undefined || input.color === null ? pickColor() : cleanColor(input.color);
      const emoji = cleanEmoji(input.emoji);
      const tagline = cleanTagline(input.tagline);
      const profile: Profile = { id: randomId(9), name, color, emoji, avatarId: null, tagline, isAdmin: input.isAdmin === true, createdAt: Date.now() };
      stmt.insert.run(profile.id, profile.name, profile.color, profile.emoji, null, profile.tagline, profile.isAdmin ? 1 : 0, profile.createdAt);
      changed();
      return profile;
    },
    update(id: string, patch: UpdateProfileBody) {
      const current = get(id);
      if (!current) throw notFound('Profil introuvable.');
      if (!patch || typeof patch !== 'object') throw badRequest('Modification invalide.');
      const next: Profile = { ...current };
      if (patch.name !== undefined) {
        next.name = cleanName(patch.name);
        assertUniqueName(next.name, id);
      }
      if (patch.color !== undefined) next.color = cleanColor(patch.color);
      if (patch.emoji !== undefined) next.emoji = cleanEmoji(patch.emoji);
      if (patch.tagline !== undefined) next.tagline = cleanTagline(patch.tagline);
      if (patch.avatarId === null) next.avatarId = null;
      if (patch.isAdmin !== undefined) {
        if (typeof patch.isAdmin !== 'boolean') throw badRequest('« isAdmin » doit être un booléen.');
        if (current.isAdmin && !patch.isAdmin && adminCount() <= 1) {
          throw conflict('Il faut garder au moins un profil administrateur.');
        }
        next.isAdmin = patch.isAdmin;
      }
      stmt.update.run(next.name, next.color, next.emoji, next.avatarId, next.tagline, next.isAdmin ? 1 : 0, id);
      if (current.isAdmin && !next.isAdmin) revokeTokens(id);
      changed();
      return next;
    },
    setAvatar(id: string, avatarId: string | null) {
      const current = get(id);
      if (!current) throw notFound('Profil introuvable.');
      const next: Profile = { ...current, avatarId };
      stmt.update.run(next.name, next.color, next.emoji, next.avatarId, next.tagline, next.isAdmin ? 1 : 0, id);
      changed();
      return next;
    },
    remove(id: string) {
      const current = get(id);
      if (!current) throw notFound('Profil introuvable.');
      if (current.isAdmin && adminCount() <= 1) throw conflict('Impossible de supprimer le dernier profil administrateur.');
      const ownedPlaylists = (db.prepare('SELECT COUNT(*) AS n FROM playlists WHERE owner_id = ?').get(id) as { n: number }).n;
      stmt.remove.run(id); // favoris supprimés ; playlists, écoutes et ajouts gardés sans propriétaire
      revokeTokens(id);
      changed();
      if (ownedPlaylists > 0) bus.emit('playlists.changed', {});
    },
  };
}
