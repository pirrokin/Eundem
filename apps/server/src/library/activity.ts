/**
 * Favoris et écoutes (historique, compteurs).
 */
import type { DatabaseSync } from 'node:sqlite';
import type { QueueContext, Track } from '@eundem/shared';
import type { EventBus } from '../bus.js';
import type { ProfileService } from '../context.js';
import { transaction } from '../db/database.js';
import { badRequest, notFound } from '../errors.js';
import type { Catalog } from './catalog.js';

export class ActivityService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly bus: EventBus,
    private readonly catalog: Catalog,
    private readonly profiles: ProfileService,
  ) {}

  /** Favoris d'un profil, du plus récent au plus ancien. */
  favorites(profileId: string | null, limit = 10_000): Track[] {
    if (!profileId) return [];
    return this.catalog.tracksWhere(
      'JOIN favorites f ON f.track_id = t.id WHERE f.profile_id = ?',
      'ORDER BY f.created_at DESC LIMIT ?',
      profileId,
      profileId,
      limit,
    );
  }

  setFavorite(profileId: string | null, trackId: string, favorite: boolean): void {
    if (!profileId || !this.profiles.get(profileId)) throw badRequest('Choisis un profil pour gérer tes favoris.');
    if (!this.catalog.get<{ x: number }>('SELECT 1 AS x FROM tracks WHERE id = ?', trackId)) throw notFound('Morceau introuvable.');
    const changes = favorite
      ? this.db.prepare('INSERT OR IGNORE INTO favorites (profile_id, track_id, created_at) VALUES (?, ?, ?)').run(profileId, trackId, Date.now())
          .changes
      : this.db.prepare('DELETE FROM favorites WHERE profile_id = ? AND track_id = ?').run(profileId, trackId).changes;
    if (Number(changes) > 0) this.bus.emit('favorites.changed', { profileId, trackId, favorite });
  }

  /** Enregistre une écoute. Sans effet si la piste n'existe pas ; un profil inconnu est enregistré comme anonyme. */
  recordPlay(input: { trackId: string; profileId: string | null; source: 'local' | 'session'; context?: QueueContext | null }): boolean {
    if (typeof input.trackId !== 'string') return false;
    const exists = this.catalog.get<{ x: number }>('SELECT 1 AS x FROM tracks WHERE id = ?', input.trackId);
    if (!exists) return false;
    const profileId = input.profileId && this.profiles.get(input.profileId) ? input.profileId : null;
    const context = sanitizeContext(input.context);
    const now = Date.now();
    transaction(this.db, () => {
      this.db
        .prepare('INSERT INTO plays (profile_id, track_id, source, context_json, played_at) VALUES (?, ?, ?, ?, ?)')
        .run(profileId, input.trackId, input.source === 'session' ? 'session' : 'local', context ? JSON.stringify(context) : null, now);
      this.db.prepare('UPDATE tracks SET play_count = play_count + 1, last_played_at = ? WHERE id = ?').run(now, input.trackId);
    });
    return true;
  }
}

const CONTEXT_TYPES = new Set<QueueContext['type']>(['album', 'playlist', 'artist', 'search', 'library', 'favorites', 'genre', 'home']);

export function sanitizeContext(ctx: unknown): QueueContext | null {
  if (!ctx || typeof ctx !== 'object') return null;
  const c = ctx as Record<string, unknown>;
  if (typeof c.type !== 'string' || !CONTEXT_TYPES.has(c.type as QueueContext['type'])) return null;
  const out: QueueContext = { type: c.type as QueueContext['type'] };
  if (typeof c.id === 'string' && c.id.length <= 64) out.id = c.id;
  if (typeof c.name === 'string') out.name = c.name.slice(0, 200);
  return out;
}
