/**
 * Pochettes : stockage dédoublonné par hash du contenu dans `<dataDir>/covers/<id>.<ext>`, palette calculée une fois,
 * variantes redimensionnées à la demande (WebP ou JPEG) mises en cache dans `<dataDir>/covers/cache/`.
 */
import { mkdirSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import sharp, { type Metadata } from 'sharp';
import type { CoverColors, CoverSize } from '@eundem/shared';
import type { Logger } from '../context.js';
import { computeColors } from './colors.js';
import { errorMessage, writeFileAtomic } from './fsutil.js';
import { hashId, isSafeId } from './ids.js';

export const COVER_SIZES: readonly CoverSize[] = [96, 300, 600, 1200];
export const DEFAULT_COVER_SIZE: CoverSize = 600;
const MAX_COVER_BYTES = 25 * 1024 * 1024;
/** Une pochette orpheline n'est supprimée qu'après ce délai (un envoi/scan en cours peut encore la référencer). */
const ORPHAN_GRACE_MS = 10 * 60 * 1000;

export type CoverFormat = 'webp' | 'jpeg';

export interface CoverVariant {
  path: string;
  size: number;
  mime: string;
}

/** Taille autorisée la plus proche (par excès) de la taille demandée. */
export function snapCoverSize(requested: unknown): CoverSize {
  const n = typeof requested === 'string' ? Number(requested) : typeof requested === 'number' ? requested : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_COVER_SIZE;
  return COVER_SIZES.find((s) => s >= n) ?? 1200;
}

/** WebP seulement si le client l'annonce explicitement (l'enceinte Cast ne le fait pas → JPEG). */
export function preferredCoverFormat(accept: string | undefined): CoverFormat {
  return accept && /image\/webp/i.test(accept) ? 'webp' : 'jpeg';
}

export class CoverStore {
  readonly dir: string;
  readonly cacheDir: string;
  private readonly known = new Set<string>();
  private readonly inflight = new Map<string, Promise<string | null>>();
  private readonly variantInflight = new Map<string, Promise<CoverVariant | null>>();
  private readonly colorsCache = new Map<string, CoverColors | null>();

  constructor(
    private readonly db: DatabaseSync,
    dataDir: string,
    private readonly log: Logger,
  ) {
    this.dir = path.join(dataDir, 'covers');
    this.cacheDir = path.join(this.dir, 'cache');
    mkdirSync(this.cacheDir, { recursive: true });
    for (const row of db.prepare('SELECT id FROM covers').all() as Array<{ id: string }>) this.known.add(row.id);
  }

  /** Enregistre une image (octets) ; renvoie l'identifiant de pochette, ou null si l'image est illisible. */
  async save(data: Uint8Array): Promise<string | null> {
    if (data.byteLength < 64 || data.byteLength > MAX_COVER_BYTES) return null;
    const id = hashId(data);
    if (this.known.has(id)) return id;
    const pending = this.inflight.get(id);
    if (pending) return pending;
    const job = this.store(id, Buffer.from(data.buffer, data.byteOffset, data.byteLength)).finally(() => this.inflight.delete(id));
    this.inflight.set(id, job);
    return job;
  }

  /** Enregistre une image du disque (cover.jpg du dossier…). */
  async saveFile(absPath: string): Promise<string | null> {
    try {
      const st = await stat(absPath);
      if (!st.isFile() || st.size > MAX_COVER_BYTES) return null;
      return await this.save(await readFile(absPath));
    } catch (err) {
      this.log.debug({ err: errorMessage(err), file: absPath }, 'Pochette illisible');
      return null;
    }
  }

  private async store(id: string, buf: Buffer): Promise<string | null> {
    let meta: Metadata;
    try {
      meta = await sharp(buf, { failOn: 'error' }).metadata();
    } catch {
      return null;
    }
    let out: Buffer = buf;
    let ext: string;
    let mime: string;
    try {
      if (meta.format === 'jpeg') {
        ext = 'jpg';
        mime = 'image/jpeg';
      } else if (meta.format === 'png') {
        ext = 'png';
        mime = 'image/png';
      } else if (meta.format === 'webp') {
        ext = 'webp';
        mime = 'image/webp';
      } else {
        out = await sharp(buf, { failOn: 'none' }).autoOrient().jpeg({ quality: 92 }).toBuffer();
        ext = 'jpg';
        mime = 'image/jpeg';
      }
    } catch {
      return null;
    }
    let colors: CoverColors | null = null;
    try {
      colors = await computeColors(out);
    } catch (err) {
      this.log.debug({ err: errorMessage(err) }, 'Palette de pochette impossible à calculer');
    }
    const file = `${id}.${ext}`;
    try {
      await writeFileAtomic(path.join(this.dir, file), out);
    } catch (err) {
      this.log.warn({ err: errorMessage(err) }, "Impossible d'enregistrer une pochette");
      return null;
    }
    this.db
      .prepare('INSERT OR IGNORE INTO covers (id, path, mime, width, height, colors_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, file, mime, meta.width ?? null, meta.height ?? null, colors ? JSON.stringify(colors) : null, Date.now());
    this.known.add(id);
    this.colorsCache.set(id, colors);
    return id;
  }

  has(id: string): boolean {
    return this.known.has(id);
  }

  colors(id: string | null): CoverColors | null {
    if (!id) return null;
    if (this.colorsCache.has(id)) return this.colorsCache.get(id) ?? null;
    const row = this.db.prepare('SELECT colors_json FROM covers WHERE id = ?').get(id) as { colors_json: string | null } | undefined;
    const colors = parseColors(row?.colors_json ?? null);
    this.colorsCache.set(id, colors);
    return colors;
  }

  /** Variante redimensionnée (créée et mise en cache au besoin), ou null si la pochette n'existe pas. */
  async variant(id: string, size: CoverSize, format: CoverFormat): Promise<CoverVariant | null> {
    if (!isSafeId(id) || !COVER_SIZES.includes(size)) return null;
    const ext = format === 'webp' ? 'webp' : 'jpg';
    const mime = format === 'webp' ? 'image/webp' : 'image/jpeg';
    const key = `${id}-${size}.${ext}`;
    const target = path.join(this.cacheDir, key);
    try {
      const st = await stat(target);
      return { path: target, size: st.size, mime };
    } catch {
      /* à générer */
    }
    const pending = this.variantInflight.get(key);
    if (pending) return pending;
    const job = (async (): Promise<CoverVariant | null> => {
      const row = this.db.prepare('SELECT path FROM covers WHERE id = ?').get(id) as { path: string } | undefined;
      if (!row) return null;
      try {
        let pipeline = sharp(path.join(this.dir, row.path), { failOn: 'none' })
          .autoOrient()
          .resize(size, size, { fit: 'cover', withoutEnlargement: true });
        pipeline = format === 'webp' ? pipeline.webp({ quality: 82 }) : pipeline.jpeg({ quality: 85, mozjpeg: true });
        const buf = await pipeline.toBuffer();
        await writeFileAtomic(target, buf);
        return { path: target, size: buf.length, mime };
      } catch (err) {
        this.log.warn({ err: errorMessage(err), cover: id }, 'Redimensionnement de pochette impossible');
        return null;
      }
    })().finally(() => this.variantInflight.delete(key));
    this.variantInflight.set(key, job);
    return job;
  }

  /** Supprime les pochettes qui ne sont plus référencées (après un délai de grâce). Renvoie le nombre supprimé. */
  async cleanupOrphans(now = Date.now()): Promise<number> {
    const rows = this.db
      .prepare(
        `SELECT c.id, c.path FROM covers c
         WHERE c.created_at < ?
           AND NOT EXISTS (SELECT 1 FROM tracks t WHERE t.cover_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM albums a WHERE a.cover_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM artists ar WHERE ar.cover_id = c.id)
           AND NOT EXISTS (SELECT 1 FROM profiles p WHERE p.avatar_id = c.id)`,
      )
      .all(now - ORPHAN_GRACE_MS) as Array<{ id: string; path: string }>;
    if (rows.length === 0) return 0;
    const del = this.db.prepare('DELETE FROM covers WHERE id = ?');
    for (const r of rows) {
      del.run(r.id);
      this.known.delete(r.id);
      this.colorsCache.delete(r.id);
    }
    for (const r of rows) {
      await rm(path.join(this.dir, r.path), { force: true }).catch(() => {});
      for (const size of COVER_SIZES) {
        for (const ext of ['webp', 'jpg']) {
          await rm(path.join(this.cacheDir, `${r.id}-${size}.${ext}`), { force: true }).catch(() => {});
        }
      }
    }
    return rows.length;
  }
}

const colorsJsonCache = new Map<string, CoverColors | null>();

/** Décode colors_json (avec petit cache, les mêmes palettes reviennent sans cesse). */
export function parseColors(json: string | null): CoverColors | null {
  if (!json) return null;
  const hit = colorsJsonCache.get(json);
  if (hit !== undefined) return hit;
  let colors: CoverColors | null = null;
  try {
    const v = JSON.parse(json) as CoverColors;
    if (v && typeof v.dominant === 'string') colors = v;
  } catch {
    colors = null;
  }
  if (colorsJsonCache.size > 5000) colorsJsonCache.clear();
  colorsJsonCache.set(json, colors);
  return colors;
}
