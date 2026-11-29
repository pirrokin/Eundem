/**
 * Lecture automatique du Salon : morceaux proches des graines (même artiste / genre / décennie), jamais exclus,
 * complétés au hasard. Un seul morceau par album quand c'est possible, pour varier.
 */
import type { Track } from '@eundem/shared';
import type { Catalog } from './catalog.js';
import { artistIdFor } from './indexer.js';
import { asciiLower, VARIOUS_ARTISTS } from './text.js';

/** « Artistes multiples » n'est pas un artiste : il ne rapproche pas deux morceaux. */
const VARIOUS_ID = artistIdFor(VARIOUS_ARTISTS);

interface SeedRow {
  artist_id: string;
  album_artist_id: string;
  genre: string | null;
  year: number | null;
}

interface CandidateRow {
  id: string;
  artist_id: string;
  album_artist_id: string;
  album_id: string;
  genre: string | null;
  year: number | null;
}

export function pickAutoplay(
  catalog: Catalog,
  opts: { seedTrackIds: string[]; excludeIds: string[]; count: number },
  random: () => number = Math.random,
): Track[] {
  const count = Math.max(0, Math.min(50, Math.trunc(opts.count || 0)));
  if (count === 0) return [];
  const seedIds = (opts.seedTrackIds ?? []).filter((id) => typeof id === 'string').slice(0, 50);
  const exclude = new Set([...(opts.excludeIds ?? []).filter((id) => typeof id === 'string'), ...seedIds]);
  const excludeJson = JSON.stringify([...exclude]);

  const seeds = seedIds.length
    ? catalog.all<SeedRow>(
        'SELECT artist_id, album_artist_id, genre, year FROM tracks WHERE id IN (SELECT value FROM json_each(?))',
        JSON.stringify(seedIds),
      )
    : [];
  const artists = new Set<string>();
  const genres = new Set<string>();
  const decades = new Set<number>();
  for (const s of seeds) {
    artists.add(s.artist_id);
    if (s.album_artist_id && s.album_artist_id !== VARIOUS_ID) artists.add(s.album_artist_id);
    if (s.genre) genres.add(asciiLower(s.genre));
    if (s.year) decades.add(Math.floor(s.year / 10));
  }

  const picked: CandidateRow[] = [];
  const pickedIds = new Set<string>();
  if (seeds.length > 0) {
    const candidates = catalog.all<CandidateRow>(
      `SELECT id, artist_id, album_artist_id, album_id, genre, year FROM tracks
       WHERE id NOT IN (SELECT value FROM json_each(?))
         AND (artist_id IN (SELECT value FROM json_each(?)) OR album_artist_id IN (SELECT value FROM json_each(?))
              OR lower(genre) IN (SELECT value FROM json_each(?))
              OR (year IS NOT NULL AND year / 10 IN (SELECT value FROM json_each(?))))
       ORDER BY random() LIMIT 400`,
      excludeJson,
      JSON.stringify([...artists]),
      JSON.stringify([...artists]),
      JSON.stringify([...genres]),
      JSON.stringify([...decades]),
    );
    const scored = candidates
      .map((c) => {
        let score = 0;
        if (artists.has(c.artist_id) || artists.has(c.album_artist_id)) score += 3;
        if (c.genre && genres.has(asciiLower(c.genre))) score += 2;
        if (c.year && decades.has(Math.floor(c.year / 10))) score += 1;
        return { c, score: score + random() * 1.5 };
      })
      .sort((a, b) => b.score - a.score);
    const albums = new Set<string>();
    for (const { c } of scored) {
      if (picked.length >= count) break;
      if (albums.has(c.album_id)) continue;
      albums.add(c.album_id);
      picked.push(c);
      pickedIds.add(c.id);
    }
    // Pas assez d'albums différents : on accepte plusieurs morceaux d'un même album.
    for (const { c } of scored) {
      if (picked.length >= count) break;
      if (!pickedIds.has(c.id)) {
        picked.push(c);
        pickedIds.add(c.id);
      }
    }
  }

  if (picked.length < count) {
    const fill = catalog.all<{ id: string }>(
      `SELECT id FROM tracks
       WHERE id NOT IN (SELECT value FROM json_each(?)) AND id NOT IN (SELECT value FROM json_each(?))
       ORDER BY random() LIMIT ?`,
      excludeJson,
      JSON.stringify([...pickedIds]),
      count - picked.length,
    );
    for (const f of fill) {
      pickedIds.add(f.id);
      picked.push({ id: f.id, artist_id: '', album_artist_id: '', album_id: '', genre: null, year: null });
    }
  }
  return catalog.getTracks(
    picked.map((p) => p.id),
    null,
  );
}
