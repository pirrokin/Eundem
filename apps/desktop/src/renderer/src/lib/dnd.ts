/**
 * Glisser-déposer natif (HTML5) des morceaux vers les cibles transverses : playlists et item « Salon » de la barre
 * latérale, carte « En cours », file. (Le réordonnancement dans une liste utilise @dnd-kit, cf. UI-GUIDE.)
 * Fantôme : pilule de verre 36 px (pochette 24 + titre) ou pile de pochettes + « 3 morceaux » (DESIGN §8.2).
 */
import type { DragEvent as ReactDragEvent } from 'react';
import type { Track } from '@eundem/shared';
import { coverUrl } from './api';
import { tracksLabel } from './format';

export const TRACKS_MIME = 'application/x-eundem-tracks';

let dragged: Track[] | null = null;

type AnyDragEvent = DragEvent | ReactDragEvent;

function buildGhost(tracks: Track[]): HTMLElement {
  const ghost = document.createElement('div');
  ghost.className = 'eu-drag-ghost';
  ghost.dataset.count = String(tracks.length);
  const covers = document.createElement('div');
  covers.className = 'eu-drag-ghost__covers';
  for (const t of tracks.slice(0, tracks.length > 1 ? 3 : 1)) {
    const c = document.createElement('div');
    c.className = 'eu-drag-ghost__cover';
    if (t.colors) c.style.background = t.colors.dark;
    if (t.coverId) {
      const img = document.createElement('img');
      img.src = coverUrl(t.coverId, 96);
      img.alt = '';
      c.append(img);
    }
    covers.append(c);
  }
  const label = document.createElement('span');
  label.className = 'eu-drag-ghost__label';
  label.textContent = tracks.length === 1 ? tracks[0]!.title : tracksLabel(tracks.length);
  ghost.append(covers, label);
  return ghost;
}

/** À appeler dans `onDragStart` d'une ligne, d'une carte… */
export function startTrackDrag(e: AnyDragEvent, tracks: Track[]): void {
  if (tracks.length === 0 || !e.dataTransfer) return;
  dragged = tracks;
  e.dataTransfer.effectAllowed = 'copyMove';
  e.dataTransfer.setData(TRACKS_MIME, JSON.stringify(tracks.map((t) => t.id)));
  e.dataTransfer.setData('text/plain', tracks.map((t) => `${t.title} — ${t.artist}`).join('\n'));
  const ghost = buildGhost(tracks);
  document.body.append(ghost);
  e.dataTransfer.setDragImage(ghost, 18, 18);
  setTimeout(() => ghost.remove(), 0);
  document.documentElement.dataset.dragging = 'tracks';
}

/** À appeler dans `onDragEnd`. */
export function endTrackDrag(): void {
  dragged = null;
  delete document.documentElement.dataset.dragging;
}

export function isTrackDrag(e: AnyDragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes(TRACKS_MIME);
}

/** Morceaux en cours de glisser (même fenêtre), lisibles pendant dragover. */
export function draggedTracks(): Track[] | null {
  return dragged;
}

export function isFileDrag(e: AnyDragEvent): boolean {
  return !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files') && !isTrackDrag(e);
}

/** Nombre de fichiers annoncés pendant le survol (les noms ne sont connus qu'au dépôt). */
export function draggedFileCount(e: AnyDragEvent): number {
  const items = e.dataTransfer?.items;
  if (!items) return 0;
  let n = 0;
  for (const item of Array.from(items)) if (item.kind === 'file') n++;
  return n;
}
