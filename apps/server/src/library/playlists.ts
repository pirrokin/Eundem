/**
 * Playlists : CRUD, entrées (ajout / retrait / déplacement), permissions (propriétaire, collaborative, admin).
 */
import type { DatabaseSync } from 'node:sqlite';
import type { CoverColors, Playlist, PlaylistDetail, PlaylistEntry, ProfileRef } from '@eundem/shared';
import type { EventBus } from '../bus.js';
import type { Actor, ProfileService } from '../context.js';
import { transaction } from '../db/database.js';
import { forbidden, notFound } from '../errors.js';
import { TRACK_COLUMNS, toTrack, type TrackRow } from './catalog.js';
import { parseColors } from './covers.js';
import { randomId } from './ids.js';
import { normalizeText } from './text.js';
import {
  bodyObject,
  idArray,
  optionalBoolean,
  optionalInteger,
  optionalString,
  requiredId,
  requiredInteger,
  requiredString,
} from './validate.js';

export const MAX_PLAYLIST_ENTRIES = 10_000;

interface PlaylistRow {
  id: string;
  name: string;
  description: string;
  owner_id: string | null;
  is_collaborative: number;
  created_at: number;
  updated_at: number;
}

interface PlaylistAggRow extends PlaylistRow {
  track_count: number;
  duration_ms: number;
}

export class PlaylistService {
  constructor(
    private readonly db: DatabaseSync,
    private readonly bus: EventBus,
    private readonly profiles: ProfileService,
  ) {}

  private row(id: string): PlaylistRow | null {
    return (this.db.prepare('SELECT * FROM playlists WHERE id = ?').get(id) as unknown as PlaylistRow | undefined) ?? null;
  }

  private require(id: string): PlaylistRow {
    const r = this.row(id);
    if (!r) throw notFound('Playlist introuvable.');
    return r;
  }

  /** Renommer / supprimer : propriétaire ou admin (ou tout le monde si la playlist n'a pas de propriétaire). */
  private assertOwner(p: PlaylistRow, actor: Actor): void {
    if (actor.isAdmin || p.owner_id === null || p.owner_id === actor.profile?.id) return;
    throw forbidden("Seule la personne qui a créé cette playlist peut la modifier.");
  }

  /** Modifier le contenu : en plus, tout le monde si la playlist est collaborative. */
  private assertEditor(p: PlaylistRow, actor: Actor): void {
    if (p.is_collaborative === 1) return;
    if (actor.isAdmin || p.owner_id === null || p.owner_id === actor.profile?.id) return;
    throw forbidden("Cette playlist n'est pas collaborative : seule la personne qui l'a créée peut la modifier.");
  }

  private coverInfo(ids: readonly string[]): Map<string, { coverIds: string[]; colors: CoverColors | null }> {
    const out = new Map<string, { coverIds: string[]; colors: CoverColors | null }>();
    if (ids.length === 0) return out;
    const rows = this.db
      .prepare(
        `SELECT pe.playlist_id AS pid, t.cover_id AS cover_id, c.colors_json AS colors_json, MIN(pe.position) AS pos
         FROM playlist_entries pe JOIN tracks t ON t.id = pe.track_id LEFT JOIN covers c ON c.id = t.cover_id
         WHERE pe.playlist_id IN (SELECT value FROM json_each(?)) AND t.cover_id IS NOT NULL
         GROUP BY pe.playlist_id, t.cover_id ORDER BY pe.playlist_id, pos`,
      )
      .all(JSON.stringify(ids)) as Array<{ pid: string; cover_id: string; colors_json: string | null }>;
    for (const r of rows) {
      let info = out.get(r.pid);
      if (!info) out.set(r.pid, (info = { coverIds: [], colors: parseColors(r.colors_json) }));
      if (info.coverIds.length < 4) info.coverIds.push(r.cover_id);
    }
    return out;
  }

  private toPlaylist(r: PlaylistAggRow, covers: { coverIds: string[]; colors: CoverColors | null } | undefined): Playlist {
    return {
      id: r.id,
      name: r.name,
      description: r.description,
      owner: this.profiles.ref(r.owner_id),
      isCollaborative: r.is_collaborative === 1,
      trackCount: r.track_count,
      durationMs: r.duration_ms,
      coverIds: covers?.coverIds ?? [],
      colors: covers?.colors ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private aggRows(where: string, ...params: string[]): PlaylistAggRow[] {
    return this.db
      .prepare(
        `SELECT p.*, COUNT(pe.id) AS track_count, COALESCE(SUM(t.duration_ms), 0) AS duration_ms
         FROM playlists p
         LEFT JOIN playlist_entries pe ON pe.playlist_id = p.id
         LEFT JOIN tracks t ON t.id = pe.track_id
         ${where}
         GROUP BY p.id
         ORDER BY p.updated_at DESC, p.name`,
      )
      .all(...params) as unknown as PlaylistAggRow[];
  }

  list(): Playlist[] {
    const rows = this.aggRows('');
    const covers = this.coverInfo(rows.map((r) => r.id));
    return rows.map((r) => this.toPlaylist(r, covers.get(r.id)));
  }

  /** Résumés dans l'ordre demandé (inconnus ignorés). */
  summaries(ids: readonly string[]): Playlist[] {
    if (ids.length === 0) return [];
    const rows = this.aggRows('WHERE p.id IN (SELECT value FROM json_each(?))', JSON.stringify(ids));
    const covers = this.coverInfo(rows.map((r) => r.id));
    const byId = new Map(rows.map((r) => [r.id, this.toPlaylist(r, covers.get(r.id))]));
    return ids.map((id) => byId.get(id)).filter((p): p is Playlist => p !== undefined);
  }

  summary(id: string): Playlist | null {
    return this.summaries([id])[0] ?? null;
  }

  detail(id: string, profileId: string | null): PlaylistDetail {
    const summary = this.summary(id);
    if (!summary) throw notFound('Playlist introuvable.');
    const rows = this.db
      .prepare(
        `SELECT ${TRACK_COLUMNS}, pe.id AS entry_id, pe.added_by AS added_by, pe.added_at AS entry_added_at
         FROM playlist_entries pe JOIN tracks t ON t.id = pe.track_id LEFT JOIN covers c ON c.id = t.cover_id
         WHERE pe.playlist_id = ? ORDER BY pe.position, pe.added_at, pe.id`,
      )
      .all(profileId ?? '', id) as unknown as Array<TrackRow & { entry_id: string; added_by: string | null; entry_added_at: number }>;
    const refs = new Map<string, ProfileRef | null>();
    const refOf = (pid: string | null) => {
      if (!pid) return null;
      if (!refs.has(pid)) refs.set(pid, this.profiles.ref(pid));
      return refs.get(pid) ?? null;
    };
    const entries: PlaylistEntry[] = rows.map((r, i) => ({
      entryId: r.entry_id,
      position: i,
      track: toTrack(r),
      addedBy: refOf(r.added_by),
      addedAt: r.entry_added_at,
    }));
    return { ...summary, entries };
  }

  /** Identifiants d'entrées dans l'ordre. */
  private entryIds(playlistId: string): string[] {
    return (
      this.db.prepare('SELECT id FROM playlist_entries WHERE playlist_id = ? ORDER BY position, added_at, id').all(playlistId) as Array<{
        id: string;
      }>
    ).map((r) => r.id);
  }

  private renumber(playlistId: string, orderedIds: readonly string[]): void {
    const upd = this.db.prepare('UPDATE playlist_entries SET position = ? WHERE id = ? AND playlist_id = ?');
    orderedIds.forEach((id, i) => upd.run(i, id, playlistId));
  }

  private existingTrackIds(ids: readonly string[]): string[] {
    if (ids.length === 0) return [];
    const known = new Set(
      (
        this.db.prepare('SELECT id FROM tracks WHERE id IN (SELECT value FROM json_each(?))').all(JSON.stringify([...new Set(ids)])) as Array<{
          id: string;
        }>
      ).map((r) => r.id),
    );
    return ids.filter((id) => known.has(id));
  }

  private insertEntries(playlistId: string, trackIds: readonly string[], position: number | undefined, actor: Actor, now: number): void {
    const current = this.entryIds(playlistId);
    if (current.length + trackIds.length > MAX_PLAYLIST_ENTRIES) {
      throw forbidden(`Une playlist est limitée à ${MAX_PLAYLIST_ENTRIES} morceaux.`);
    }
    const at = position === undefined ? current.length : Math.min(Math.max(0, position), current.length);
    const ins = this.db.prepare(
      'INSERT INTO playlist_entries (id, playlist_id, position, track_id, added_by, added_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const newIds = trackIds.map((trackId) => {
      const id = randomId(9);
      ins.run(id, playlistId, 0, trackId, actor.profile?.id ?? null, now);
      return id;
    });
    this.renumber(playlistId, [...current.slice(0, at), ...newIds, ...current.slice(at)]);
  }

  private touch(id: string, now: number): void {
    this.db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?').run(now, id);
  }

  create(body: unknown, actor: Actor): PlaylistDetail {
    const o = bodyObject(body);
    const name = requiredString(o, 'name', { max: 100 });
    const description = optionalString(o, 'description', { max: 1000, min: 0, multiline: true }) ?? '';
    const collaborative = optionalBoolean(o, 'isCollaborative') ?? false;
    const trackIds = this.existingTrackIds(idArray(o, 'trackIds', { max: MAX_PLAYLIST_ENTRIES }));
    const id = randomId(9);
    const now = Date.now();
    transaction(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO playlists (id, name, description, owner_id, is_collaborative, search_norm, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(id, name, description, actor.profile?.id ?? null, collaborative ? 1 : 0, normalizeText(name), now, now);
      if (trackIds.length) this.insertEntries(id, trackIds, undefined, actor, now);
    });
    this.bus.emit('playlists.changed', { playlistId: id });
    return this.detail(id, actor.profile?.id ?? null);
  }

  update(id: string, body: unknown, actor: Actor): Playlist {
    const p = this.require(id);
    this.assertOwner(p, actor);
    const o = bodyObject(body);
    const name = optionalString(o, 'name', { max: 100 });
    const description = optionalString(o, 'description', { max: 1000, min: 0, multiline: true });
    const collaborative = optionalBoolean(o, 'isCollaborative');
    const nextName = name ?? p.name;
    this.db
      .prepare('UPDATE playlists SET name = ?, description = ?, is_collaborative = ?, search_norm = ?, updated_at = ? WHERE id = ?')
      .run(
        nextName,
        description ?? p.description,
        collaborative === undefined ? p.is_collaborative : collaborative ? 1 : 0,
        normalizeText(nextName),
        Date.now(),
        id,
      );
    this.bus.emit('playlists.changed', { playlistId: id });
    return this.summary(id)!;
  }

  remove(id: string, actor: Actor): void {
    const p = this.require(id);
    this.assertOwner(p, actor);
    this.db.prepare('DELETE FROM playlists WHERE id = ?').run(id);
    this.bus.emit('playlists.changed', { playlistId: id, deleted: true });
  }

  addEntries(id: string, body: unknown, actor: Actor): PlaylistDetail {
    const p = this.require(id);
    this.assertEditor(p, actor);
    const o = bodyObject(body);
    const trackIds = this.existingTrackIds(idArray(o, 'trackIds', { max: MAX_PLAYLIST_ENTRIES, required: true, min: 1 }));
    const position = optionalInteger(o, 'position', 0, MAX_PLAYLIST_ENTRIES);
    if (trackIds.length > 0) {
      const now = Date.now();
      transaction(this.db, () => {
        this.insertEntries(id, trackIds, position, actor, now);
        this.touch(id, now);
      });
      this.bus.emit('playlists.changed', { playlistId: id });
    }
    return this.detail(id, actor.profile?.id ?? null);
  }

  removeEntries(id: string, body: unknown, actor: Actor): PlaylistDetail {
    const p = this.require(id);
    this.assertEditor(p, actor);
    const o = bodyObject(body);
    const entryIds = new Set(idArray(o, 'entryIds', { max: MAX_PLAYLIST_ENTRIES, required: true, min: 1 }));
    const current = this.entryIds(id);
    const remaining = current.filter((e) => !entryIds.has(e));
    if (remaining.length !== current.length) {
      const now = Date.now();
      transaction(this.db, () => {
        const del = this.db.prepare('DELETE FROM playlist_entries WHERE id = ? AND playlist_id = ?');
        for (const e of current) if (entryIds.has(e)) del.run(e, id);
        this.renumber(id, remaining);
        this.touch(id, now);
      });
      this.bus.emit('playlists.changed', { playlistId: id });
    }
    return this.detail(id, actor.profile?.id ?? null);
  }

  moveEntry(id: string, body: unknown, actor: Actor): PlaylistDetail {
    const p = this.require(id);
    this.assertEditor(p, actor);
    const o = bodyObject(body);
    const entryId = requiredId(o, 'entryId');
    const toIndex = requiredInteger(o, 'toIndex', 0, MAX_PLAYLIST_ENTRIES);
    const current = this.entryIds(id);
    const from = current.indexOf(entryId);
    if (from < 0) throw notFound('Entrée introuvable dans cette playlist.');
    const to = Math.min(toIndex, current.length - 1);
    if (to !== from) {
      const next = [...current];
      next.splice(from, 1);
      next.splice(to, 0, entryId);
      const now = Date.now();
      transaction(this.db, () => {
        this.renumber(id, next);
        this.touch(id, now);
      });
      this.bus.emit('playlists.changed', { playlistId: id });
    }
    return this.detail(id, actor.profile?.id ?? null);
  }
}
