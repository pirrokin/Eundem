/**
 * Authentification légère : profils sans mot de passe (en-tête X-Eundem-Profile), admin protégé par PIN.
 *  - Jetons admin : 32 octets aléatoires (base64url), stockés HACHÉS (sha256) dans kv['admin.tokens'], valables 30 jours,
 *    et seulement tant que le profil qui les a obtenus existe et reste admin (rétrogradation ou suppression du profil :
 *    jetons révoqués, une nouvelle promotion ne les fait pas revivre).
 *  - PIN : 4 à 8 chiffres, haché scrypt + sel dans kv['admin.pin'].
 */
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { HEADER_ADMIN, HEADER_PROFILE, type AdminUnlockResult, type Profile } from '@eundem/shared';
import type { Actor, AppContext, AuthService } from '../context.js';
import { kvDelete, kvGet, kvSet } from '../db/kv.js';
import { adminRequired, badRequest, forbidden, notFound } from '../errors.js';

export const ADMIN_TOKENS_KEY = 'admin.tokens';
export const ADMIN_PIN_KEY = 'admin.pin';
export const ADMIN_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_TOKENS = 100;
const PIN_RE = /^\d{4,8}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 } as const;

interface StoredToken {
  hash: string;
  profileId: string;
  createdAt: number;
  expiresAt: number;
}

interface StoredPin {
  algo: 'scrypt';
  salt: string;
  hash: string;
  N: number;
  r: number;
  p: number;
  keylen: number;
}

export interface AuthServiceImpl extends AuthService {
  /** Change le PIN ; révoque les jetons existants sauf `keepToken` (celui de l'admin qui fait la modification). */
  setPin(pin: string | null, keepToken?: string | null): void;
  /** Valeur brute de l'en-tête X-Eundem-Admin. */
  adminTokenFrom(req: FastifyRequest): string | null;
  /**
   * Révoque définitivement les jetons d'un profil (rétrogradé ou supprimé) : une nouvelle promotion ne les fait pas
   * revivre. Renvoie le nombre de jetons révoqués.
   */
  revokeProfileTokens(profileId: string): number;
}

export function headerValue(req: FastifyRequest, name: string): string | null {
  const v = req.headers[name];
  const s = Array.isArray(v) ? v[0] : v;
  return typeof s === 'string' && s.trim() ? s.trim() : null;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === 'string' && PIN_RE.test(pin);
}

function hashPin(pin: string): StoredPin {
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return { algo: 'scrypt', salt: salt.toString('base64'), hash: hash.toString('base64'), ...SCRYPT };
}

function verifyPin(pin: string, stored: StoredPin): boolean {
  if (pin.length > 32) return false;
  try {
    const expected = Buffer.from(stored.hash, 'base64');
    const actual = scryptSync(pin, Buffer.from(stored.salt, 'base64'), expected.length, {
      N: stored.N,
      r: stored.r,
      p: stored.p,
      maxmem: 256 * stored.N * stored.r + 1024 * 1024,
    });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function createAuthService(ctx: AppContext): AuthServiceImpl {
  const { db } = ctx;
  let tokens: StoredToken[] = (kvGet<StoredToken[]>(db, ADMIN_TOKENS_KEY) ?? []).filter(
    (t) => t && typeof t.hash === 'string' && typeof t.expiresAt === 'number',
  );

  const saveTokens = () => {
    const now = Date.now();
    tokens = tokens.filter((t) => t.expiresAt > now).slice(-MAX_TOKENS);
    kvSet(db, ADMIN_TOKENS_KEY, tokens);
  };

  const loadPin = (): StoredPin | null => {
    const p = kvGet<StoredPin>(db, ADMIN_PIN_KEY);
    return p && p.algo === 'scrypt' && typeof p.hash === 'string' ? p : null;
  };

  const isAdminToken = (token: string | null | undefined): boolean => {
    if (typeof token !== 'string' || token.length < 16 || token.length > 256) return false;
    const hash = sha256(token);
    const now = Date.now();
    const entry = tokens.find((t) => t.hash === hash && t.expiresAt > now);
    if (!entry) return false;
    return ctx.profiles.get(entry.profileId)?.isAdmin === true;
  };

  const adminTokenFrom = (req: FastifyRequest) => headerValue(req, HEADER_ADMIN);

  const profileFrom = (req: FastifyRequest): Profile | null => ctx.profiles.get(headerValue(req, HEADER_PROFILE));

  return {
    profileFrom,
    isAdminToken,
    adminTokenFrom,
    actorFrom(req): Actor {
      const profile = profileFrom(req);
      return {
        profile: profile ? { id: profile.id, name: profile.name, color: profile.color, emoji: profile.emoji } : null,
        isAdmin: isAdminToken(adminTokenFrom(req)),
        clientId: null,
      };
    },
    requireAdmin(req) {
      if (!isAdminToken(adminTokenFrom(req))) throw adminRequired();
    },
    unlock(profileId: string, pin?: string): AdminUnlockResult {
      if (typeof profileId !== 'string' || !profileId) throw badRequest('Choisis un profil.');
      const profile = ctx.profiles.get(profileId);
      if (!profile) throw notFound('Profil introuvable.');
      if (!profile.isAdmin) throw forbidden("Ce profil n'est pas administrateur.");
      const stored = loadPin();
      if (stored) {
        if (typeof pin !== 'string' || pin === '') throw badRequest('PIN requis.');
        if (!verifyPin(pin, stored)) throw forbidden('PIN incorrect.');
      }
      const token = randomBytes(32).toString('base64url');
      const now = Date.now();
      const expiresAt = now + ADMIN_TOKEN_TTL_MS;
      tokens.push({ hash: sha256(token), profileId: profile.id, createdAt: now, expiresAt });
      saveTokens();
      return { token, expiresAt };
    },
    setPin(pin: string | null, keepToken?: string | null) {
      if (pin === null) {
        kvDelete(db, ADMIN_PIN_KEY);
      } else {
        if (!isValidPin(pin)) throw badRequest('Le PIN doit comporter de 4 à 8 chiffres.');
        kvSet(db, ADMIN_PIN_KEY, hashPin(pin));
      }
      const keep = keepToken ? sha256(keepToken) : null;
      tokens = tokens.filter((t) => t.hash === keep);
      saveTokens();
    },
    revokeProfileTokens(profileId: string): number {
      const before = tokens.length;
      tokens = tokens.filter((t) => t.profileId !== profileId);
      const revoked = before - tokens.length;
      if (revoked > 0) saveTokens();
      return revoked;
    },
    hasPin: () => loadPin() !== null,
  };
}
