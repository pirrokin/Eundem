/**
 * File des envois (DESIGN §8.2) : fichiers déposés → validation (format audio, taille max., droits) → envoi un par un
 * (XHR multipart vers POST /api/upload, progression par fichier) vers la zone choisie → résultat
 * added / duplicate / rejected / error, reprise des échecs. « Envoyer puis ajouter à la file du Salon » : les morceaux
 * ajoutés partent dans la file du Salon une fois le lot terminé.
 */
import { create } from 'zustand';
import type { Track, UploadResult } from '@eundem/shared';
import { api, uploadFiles } from '../../lib/api';
import { errorMessage, isAbortError } from '../../lib/errors';
import { count, NNBSP, quote } from '../../lib/format';
import { navigate } from '../../lib/navigation';
import { qk, queryClient } from '../../lib/queries';
import { usePlayer } from '../../state/player';
import { isAdminNow } from '../../state/profiles';
import { toast } from '../../state/ui';
import type { ServerSettings, Zone } from '@eundem/shared';

export type UploadStatus = 'waiting' | 'uploading' | 'analysing' | 'added' | 'duplicate' | 'rejected' | 'error' | 'cancelled';

export interface UploadItem {
  id: string;
  file: File;
  status: UploadStatus;
  loaded: number;
  /** Octets par seconde (moyenne glissante). */
  speed: number;
  message: string | null;
  trackId: string | null;
  toSalon: boolean;
  /** Déjà compté dans un toast « N morceaux ajoutés » (évite de le recompter après « Réessayer »). */
  announced?: boolean;
}

interface UploadState {
  items: UploadItem[];
  /** Zone de destination (null = zone d'envoi du serveur). */
  zoneId: string | null;
  collapsed: boolean;
  /** Le lot est terminé (rien en attente ni en cours). */
  done: boolean;
  add(files: File[], toSalon: boolean): void;
  setZone(id: string | null): void;
  retry(id: string): void;
  retryAll(): void;
  cancel(): void;
  clear(): void;
  setCollapsed(v: boolean): void;
}

export const AUDIO_EXTENSIONS = ['mp3', 'flac', 'm4a', 'mp4', 'aac', 'alac', 'ogg', 'oga', 'opus', 'wav', 'wave', 'aif', 'aiff', 'wma', 'wv', 'ape', 'webm'];

export function isAudioFile(f: File): boolean {
  const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
  return AUDIO_EXTENSIONS.includes(ext) || (f.type.startsWith('audio/') && ext !== 'm3u' && ext !== 'm3u8');
}

let seq = 0;
let current: { id: string; ctrl: AbortController } | null = null;
let collapseTimer: ReturnType<typeof setTimeout> | null = null;

function patchItem(id: string, patch: Partial<UploadItem>): void {
  useUploads.setState((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, ...patch } : i)) }));
}

function zonesCache(): Zone[] {
  return queryClient.getQueryData<Zone[]>(qk.zones()) ?? [];
}

function targetZone(): Zone | null {
  const { zoneId } = useUploads.getState();
  const zones = zonesCache().filter((z) => z.enabled); // comme le panneau (UploadPanel `usable`)
  return zones.find((z) => z.id === zoneId) ?? zones.find((z) => z.isUploadTarget) ?? zones[0] ?? null;
}

async function uploadOne(item: UploadItem): Promise<void> {
  const ctrl = new AbortController();
  current = { id: item.id, ctrl };
  patchItem(item.id, { status: 'uploading', loaded: 0, speed: 0, message: null });
  let lastAt = performance.now();
  let lastLoaded = 0;
  let speed = 0;
  try {
    const res = await uploadFiles([item.file], {
      zoneId: useUploads.getState().zoneId,
      signal: ctrl.signal,
      onProgress: (loaded, total) => {
        const now = performance.now();
        const dt = (now - lastAt) / 1000;
        if (dt >= 0.25) {
          const inst = (loaded - lastLoaded) / dt;
          speed = speed ? speed * 0.6 + inst * 0.4 : inst;
          lastAt = now;
          lastLoaded = loaded;
        }
        const ratio = total > 0 ? loaded / total : 0;
        patchItem(item.id, { loaded: Math.min(item.file.size, Math.round(ratio * item.file.size)), speed, status: ratio >= 0.999 ? 'analysing' : 'uploading' });
      },
    });
    const r: UploadResult | undefined = res.results[0];
    if (!r) throw new Error('Réponse vide du serveur.');
    patchItem(item.id, { status: r.status, trackId: r.trackId, message: r.message, loaded: item.file.size });
  } catch (err) {
    if (isAbortError(err)) patchItem(item.id, { status: 'cancelled', message: 'Annulé' });
    else patchItem(item.id, { status: 'error', message: errorMessage(err) });
  } finally {
    current = null;
  }
}

let running = false;

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  if (collapseTimer) clearTimeout(collapseTimer);
  useUploads.setState({ done: false });
  try {
    for (;;) {
      const next = useUploads.getState().items.find((i) => i.status === 'waiting');
      if (!next) break;
      await uploadOne(next);
    }
  } finally {
    running = false;
  }
  finish();
}

/** Lot terminé : toast de synthèse, ajout au Salon si demandé, repli automatique après 3 s. */
async function finish(): Promise<void> {
  const items = useUploads.getState().items;
  useUploads.setState({ done: true });
  const added = items.filter((i) => i.status === 'added' && !i.announced);
  const failed = items.filter((i) => i.status === 'error');
  const zone = targetZone();
  if (added.length) {
    const ids = new Set(added.map((i) => i.id));
    useUploads.setState((s) => ({ items: s.items.map((i) => (ids.has(i.id) ? { ...i, announced: true } : i)) }));
    void queryClient.invalidateQueries({ queryKey: qk.lib() });
    toast({
      message: `${count(added.length, 'morceau ajouté', 'morceaux ajoutés')}${zone ? ` à ${zone.name}` : ''}`,
      kind: 'success',
      action: { label: 'Voir', onClick: () => navigate('/library/recent') },
      mergeKey: 'upload-done',
    });
    const forSalon = added.filter((i) => i.toSalon && i.trackId);
    if (forSalon.length) {
      const tracks = (await Promise.all(forSalon.map((i) => api.tracks.get(i.trackId!).catch(() => null)))).filter((t): t is Track => t !== null);
      if (tracks.length) usePlayer.getState().addToSalon(tracks, { source: null });
      useUploads.setState((s) => ({ items: s.items.map((i) => (i.toSalon ? { ...i, toSalon: false } : i)) }));
    }
  }
  if (failed.length) {
    toast({
      message: failed.length === 1 ? `Échec de l'envoi de ${quote(failed[0]!.file.name)}` : `${count(failed.length, 'envoi a échoué', 'envois ont échoué')}`,
      description: failed.length === 1 ? (failed[0]!.message ?? undefined) : undefined,
      kind: 'error',
      action: { label: 'Réessayer', onClick: () => useUploads.getState().retryAll() },
    });
  } else if (items.length) {
    collapseTimer = setTimeout(() => useUploads.setState({ collapsed: true }), 3000);
  }
}

export const useUploads = create<UploadState>()((set, get) => ({
  items: [],
  zoneId: null,
  collapsed: false,
  done: true,

  add(files, toSalon) {
    const settings = queryClient.getQueryData<ServerSettings>(qk.serverSettings());
    if (settings?.uploadsRequireAdmin && !isAdminNow()) {
      toast({ message: 'Seul un admin peut ajouter de la musique.', kind: 'error' });
      return;
    }
    const maxBytes = (settings?.maxUploadMb ?? 1024) * 1024 * 1024;
    const notAudio: File[] = [];
    const fresh: UploadItem[] = [];
    for (const file of files) {
      const base = { id: `u${++seq}`, file, loaded: 0, speed: 0, trackId: null, toSalon };
      if (!isAudioFile(file)) {
        notAudio.push(file);
        fresh.push({ ...base, status: 'rejected', message: 'Refusé (format)' });
      } else if (file.size > maxBytes) {
        fresh.push({ ...base, status: 'rejected', message: `${quote(file.name)} dépasse ${settings?.maxUploadMb ?? 1024} Mo.` });
      } else {
        fresh.push({ ...base, status: 'waiting', message: null });
      }
    }
    if (notAudio.length === 1) toast({ message: `${quote(notAudio[0]!.name)} n'est pas un fichier audio.`, kind: 'error' });
    else if (notAudio.length > 1) toast({ message: `${count(notAudio.length, 'fichier ignoré', 'fichiers ignorés')}${NNBSP}: pas des fichiers audio.`, kind: 'error' });
    const keep = get().done ? [] : get().items;
    set({ items: [...keep, ...fresh], collapsed: false });
    if (fresh.some((i) => i.status === 'waiting')) void pump();
  },

  setZone(id) {
    set({ zoneId: id });
  },

  retry(id) {
    const item = get().items.find((i) => i.id === id);
    if (!item || (item.status !== 'error' && item.status !== 'cancelled')) return;
    patchItem(id, { status: 'waiting', message: null, loaded: 0 });
    set({ collapsed: false });
    void pump();
  },

  retryAll() {
    set((s) => ({ collapsed: false, items: s.items.map((i) => (i.status === 'error' || i.status === 'cancelled' ? { ...i, status: 'waiting', message: null, loaded: 0 } : i)) }));
    void pump();
  },

  cancel() {
    set((s) => ({ items: s.items.map((i) => (i.status === 'waiting' ? { ...i, status: 'cancelled', message: 'Annulé' } : i)) }));
    current?.ctrl.abort();
  },

  clear() {
    if (!get().done) return;
    if (collapseTimer) clearTimeout(collapseTimer);
    set({ items: [], collapsed: false });
  },

  setCollapsed(v) {
    if (collapseTimer) clearTimeout(collapseTimer);
    set({ collapsed: v });
  },
}));
