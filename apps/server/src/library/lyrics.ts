/**
 * Paroles : fichier .lrc de même nom (synchronisées) ou tags embarqués (USLT / SYLT via common.lyrics).
 */
import { open } from 'node:fs/promises';
import { parseFile, TimestampFormat } from 'music-metadata';
import type { Lyrics, LyricsLine } from '@eundem/shared';

const TIME_TAG_RE = /^\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/;
const OFFSET_RE = /^\[offset:\s*([+-]?\d+)\s*\]$/i;
const META_RE = /^\[[a-z#][a-z0-9_ #-]*:[^\]]*\]$/i;
const WORD_TAG_RE = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;

function fractionToMs(frac: string | undefined): number {
  if (!frac) return 0;
  if (frac.length === 1) return Number(frac) * 100;
  if (frac.length === 2) return Number(frac) * 10;
  return Number(frac);
}

/**
 * Parseur LRC : plusieurs horodatages par ligne (« [00:12.00][01:15.30]Refrain »), `[offset:±ms]`
 * (positif = paroles plus tôt), balises de métadonnées ([ar:], [ti:], [by:]…) et horodatages de mots (<mm:ss.xx>) ignorés.
 * Renvoie les lignes triées par temps (vide si aucune ligne horodatée).
 */
export function parseLrc(input: string): LyricsLine[] {
  const raw: LyricsLine[] = [];
  let offset = 0;
  for (const line of input.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const off = OFFSET_RE.exec(trimmed);
    if (off) {
      offset = Number(off[1]) || 0;
      continue;
    }
    let rest = trimmed;
    const times: number[] = [];
    for (let m = TIME_TAG_RE.exec(rest); m; m = TIME_TAG_RE.exec(rest)) {
      times.push(Number(m[1]) * 60_000 + Number(m[2]) * 1000 + fractionToMs(m[3]));
      rest = rest.slice(m[0].length).trimStart();
    }
    if (times.length === 0) continue; // métadonnée ou texte libre
    const text = rest.replace(WORD_TAG_RE, '').replace(/\s+/g, ' ').trim();
    for (const t of times) raw.push({ timeMs: t, text });
  }
  return raw
    .map((l, i) => ({ l: { timeMs: Math.max(0, l.timeMs - offset), text: l.text }, i }))
    .sort((a, b) => a.l.timeMs - b.l.timeMs || a.i - b.i)
    .map((x) => x.l);
}

/** Le texte ressemble-t-il à du LRC (au moins deux lignes horodatées) ? */
export function looksLikeLrc(text: string): boolean {
  let count = 0;
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (TIME_TAG_RE.test(line.trim()) && ++count >= 2) return true;
  }
  return false;
}

/** Texte brut d'un .lrc sans horodatages (lignes de métadonnées retirées). */
export function lrcToPlain(input: string): string | null {
  const lines: string[] = [];
  for (const line of input.replace(/^﻿/, '').split(/\r\n|\r|\n/)) {
    const t = line.trim();
    if (!t || META_RE.test(t)) continue;
    lines.push(t.replace(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g, '').replace(WORD_TAG_RE, '').trim());
  }
  const out = lines.join('\n').trim();
  return out || null;
}

/** Lit un petit fichier texte : UTF-8 si valide, sinon Windows-1252 (vieux .lrc). */
export async function readTextFile(file: string, maxBytes = 1024 * 1024): Promise<string> {
  const fh = await open(file, 'r');
  try {
    const st = await fh.stat();
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, 0);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, '');
    } catch {
      return new TextDecoder('windows-1252').decode(buf);
    }
  } finally {
    await fh.close();
  }
}

function syncedToPlain(lines: LyricsLine[]): string | null {
  const s = lines
    .map((l) => l.text)
    .filter(Boolean)
    .join('\n')
    .trim();
  return s || null;
}

export interface LyricsSource {
  trackId: string;
  /** Chemin absolu du .lrc (déjà vérifié dans la zone), ou null. */
  lrcPath: string | null;
  /** Chemin absolu du fichier audio, pour les paroles embarquées. */
  audioPath: string | null;
  embedded: boolean;
}

export async function loadLyrics(src: LyricsSource): Promise<Lyrics> {
  const none: Lyrics = { trackId: src.trackId, synced: null, plain: null, source: null };
  if (src.lrcPath) {
    try {
      const text = await readTextFile(src.lrcPath);
      const synced = parseLrc(text);
      if (synced.length) return { trackId: src.trackId, synced, plain: syncedToPlain(synced), source: 'lrc' };
      const plain = lrcToPlain(text);
      if (plain) return { trackId: src.trackId, synced: null, plain, source: 'lrc' };
    } catch {
      /* repli sur les paroles embarquées */
    }
  }
  if (src.embedded && src.audioPath) {
    try {
      const md = await parseFile(src.audioPath, { skipCovers: true, duration: false });
      const tags = md.common.lyrics ?? [];
      for (const tag of tags) {
        if (tag.syncText?.length && tag.timeStampFormat === TimestampFormat.milliseconds) {
          const synced = tag.syncText
            .filter((s) => typeof s.timestamp === 'number')
            .map((s) => ({ timeMs: Math.max(0, Math.round(s.timestamp ?? 0)), text: (s.text ?? '').trim() }))
            .sort((a, b) => a.timeMs - b.timeMs);
          if (synced.length) return { trackId: src.trackId, synced, plain: syncedToPlain(synced), source: 'embedded' };
        }
      }
      for (const tag of tags) {
        const text = tag.text?.trim();
        if (!text) continue;
        if (looksLikeLrc(text)) {
          const synced = parseLrc(text);
          if (synced.length) return { trackId: src.trackId, synced, plain: syncedToPlain(synced), source: 'embedded' };
        }
        return { trackId: src.trackId, synced: null, plain: text, source: 'embedded' };
      }
    } catch {
      /* fichier illisible : pas de paroles */
    }
  }
  return none;
}
