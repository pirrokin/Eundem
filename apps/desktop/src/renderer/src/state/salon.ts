/**
 * Miroir du Salon (état détenu par le serveur) : SessionState, sorties (OutputDevice[]), fil d'événements (100 derniers),
 * réactions éphémères, statistiques de la bibliothèque et analyse en cours. Alimenté par le WebSocket uniquement.
 */
import { create } from 'zustand';
import type {
  LibraryStats,
  OutputDevice,
  ProfileRef,
  QueueEntry,
  ScanStatus,
  SessionEvent,
  SessionPermissions,
  SessionState,
} from '@eundem/shared';
import { estimatePositionMs } from '@eundem/shared';
import { serverNow } from '../lib/clock';
import { ws } from '../lib/ws';
import { useConnection } from './connection';
import { isAdminNow, useProfiles } from './profiles';

export interface LiveReaction {
  id: string;
  emoji: string;
  profile: ProfileRef | null;
  at: number;
}

interface SalonState {
  session: SessionState | null;
  devices: OutputDevice[];
  events: SessionEvent[];
  reactions: LiveReaction[];
  clientId: string | null;
  libraryStats: LibraryStats | null;
  scan: ScanStatus | null;
}

export const useSalon = create<SalonState>()(() => ({
  session: null,
  devices: [],
  events: [],
  reactions: [],
  clientId: null,
  libraryStats: null,
  scan: null,
}));

const MAX_EVENTS = 100;
const REACTION_TTL_MS = 2200;
let reactionSeq = 0;
const eventListeners = new Set<(e: SessionEvent) => void>();
const reactionListeners = new Set<(r: LiveReaction) => void>();

/** Abonnement au fil d'événements en direct (toasts d'activité, annonces aria-live). */
export function onSalonEvent(cb: (e: SessionEvent) => void): () => void {
  eventListeners.add(cb);
  return () => eventListeners.delete(cb);
}

/** Abonnement aux réactions (envol sur la pochette). */
export function onReaction(cb: (r: LiveReaction) => void): () => void {
  reactionListeners.add(cb);
  return () => reactionListeners.delete(cb);
}

/** Branche le store sur le WebSocket (appelé une fois au démarrage). */
export function initSalonSync(): () => void {
  const offs = [
    ws.on('welcome', (m) => {
      useSalon.setState({
        session: m.session,
        devices: m.devices,
        events: m.events.slice(-MAX_EVENTS),
        clientId: m.clientId,
        libraryStats: m.libraryStats,
      });
    }),
    ws.on('session', (m) => {
      const cur = useSalon.getState().session;
      if (cur && m.state.version < cur.version) return;
      useSalon.setState({ session: m.state });
    }),
    ws.on('devices', (m) => useSalon.setState({ devices: m.devices })),
    ws.on('event', (m) => {
      useSalon.setState((s) => ({ events: [...s.events, m.event].slice(-MAX_EVENTS) }));
      for (const cb of [...eventListeners]) cb(m.event);
    }),
    ws.on('reaction', (m) => {
      const r: LiveReaction = { id: `r${++reactionSeq}`, emoji: m.emoji, profile: m.profile, at: m.at };
      useSalon.setState((s) => ({ reactions: [...s.reactions, r].slice(-24) }));
      setTimeout(() => useSalon.setState((s) => ({ reactions: s.reactions.filter((x) => x.id !== r.id) })), REACTION_TTL_MS);
      for (const cb of [...reactionListeners]) cb(r);
    }),
    ws.on('library.changed', (m) => useSalon.setState({ libraryStats: m.stats })),
    ws.on('scan', (m) => useSalon.setState({ scan: m.status })),
  ];
  return () => offs.forEach((off) => off());
}

/* ------------------------------------------------------------------ Sélecteurs */

export function activeOutput(s: Pick<SalonState, 'session' | 'devices'> = useSalon.getState()): OutputDevice | null {
  const id = s.session?.outputId;
  return id ? (s.devices.find((d) => d.id === id) ?? null) : null;
}

export function useActiveOutput(): OutputDevice | null {
  return useSalon((s) => (s.session?.outputId ? (s.devices.find((d) => d.id === s.session!.outputId) ?? null) : null));
}

/** Nom court d'une sortie : « PC du salon · Hisense » → « Hisense ». */
export function shortOutputName(name: string | null | undefined): string {
  if (!name) return 'Aucune enceinte';
  const parts = name.split('·').map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : name.trim();
}

/** Hôte d'une sortie : « PC du salon · Hisense » → « PC du salon ». */
export function outputHostName(name: string | null | undefined): string | null {
  if (!name) return null;
  const parts = name.split('·').map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts.slice(0, -1).join(' · ') : null;
}

export type SalonAlert = 'host-offline' | 'sink-lost' | 'busy' | 'server-lost';

/** Alerte de la pastille de contexte / barre de lecture (DESIGN §5.5). */
export function salonAlert(session: SessionState | null, wsOpen: boolean): SalonAlert | null {
  if (!wsOpen) return 'server-lost';
  if (!session) return null;
  if (session.outputState === 'offline') return 'host-offline';
  if (session.outputState === 'busy') return 'busy';
  if (session.playback.status === 'error' && session.playback.error === 'sink-lost') return 'sink-lost';
  return null;
}

export const SALON_ALERT_LABELS: Record<SalonAlert, string> = {
  'host-offline': 'Hôte hors ligne',
  'sink-lost': 'Enceinte déconnectée',
  busy: 'Enceinte occupée',
  'server-lost': 'Serveur injoignable',
};

/** Position estimée du morceau en cours du Salon (horloge synchronisée). */
export function salonPositionMs(session: SessionState | null): number {
  if (!session) return 0;
  return estimatePositionMs(session.playback, serverNow());
}

export interface Presence {
  /** « À l'écoute dans le Salon » : personnes en contexte Salon (une fois chacune), la sortie exclue. */
  people: ProfileRef[];
  /** Nombre d'appareils en contexte Salon par personne. */
  devicesByProfile: Map<string, number>;
  /** Connexions sans profil en contexte Salon. */
  anonymous: number;
  /** « En ligne ailleurs » : personnes connectées seulement en écoute perso (absentes de `people`). */
  elsewhere: ProfileRef[];
}

/**
 * Présence calculée depuis `listeners` (DESIGN §5.11, §7.6) : seules les connexions en contexte Salon comptent parmi les
 * présents (une personne sur 2 appareils compte une fois ; la sortie n'est pas comptée) ; les autres sont « en ligne
 * ailleurs », sans détail de ce qu'elles écoutent.
 */
export function presenceOf(session: SessionState | null): Presence {
  const people: ProfileRef[] = [];
  const devicesByProfile = new Map<string, number>();
  const local = new Map<string, ProfileRef>();
  let anonymous = 0;
  for (const l of session?.listeners ?? []) {
    if (l.isOutput) continue;
    if (l.context !== 'salon') {
      if (l.profile && !local.has(l.profile.id)) local.set(l.profile.id, l.profile);
      continue;
    }
    if (!l.profile) {
      anonymous++;
      continue;
    }
    const n = devicesByProfile.get(l.profile.id) ?? 0;
    devicesByProfile.set(l.profile.id, n + 1);
    if (n === 0) people.push(l.profile);
  }
  const elsewhere = [...local.values()].filter((p) => !devicesByProfile.has(p.id));
  return { people, devicesByProfile, anonymous, elsewhere };
}

let presenceCache: { session: SessionState | null; value: Presence } = { session: null, value: presenceOf(null) };

/** Hook mémoïsé de la présence. */
export function usePresence(): Presence {
  return useSalon((s) => {
    if (presenceCache.session !== s.session) presenceCache = { session: s.session, value: presenceOf(s.session) };
    return presenceCache.value;
  });
}

/** Autres auditeurs du Salon que moi (pour décider d'une confirmation « Lire maintenant »). */
export function otherListenersCount(session: SessionState | null = useSalon.getState().session): number {
  const me = useProfiles.getState().currentId;
  return presenceOf(session).people.filter((p) => p.id !== me).length;
}

/* ------------------------------------------------------------------ Permissions */

export interface Permission {
  ok: boolean;
  /** Raison affichée en info-bulle si refusé. */
  reason?: string;
}

export const ADMIN_ONLY_REASON = 'Réservé aux admins (Réglages › Salon et permissions)';

/**
 * Droit d'une action dans le Salon (DESIGN §7.5) : un admin (jeton valide) peut toujours tout ;
 * 'own' = seulement ses propres ajouts (la lecture automatique est à tout le monde).
 */
export function salonCan(perm: keyof SessionPermissions, entry?: QueueEntry | null): Permission {
  const session = useSalon.getState().session;
  if (!ws.isOpen || !session) return { ok: false, reason: 'Serveur injoignable' };
  if (isAdminNow()) return { ok: true };
  const rule = session.settings.permissions[perm];
  if (rule === 'everyone') return { ok: true };
  if (rule === 'own') {
    if (!entry) return { ok: true };
    if (entry.origin === 'autoplay') return { ok: true };
    const me = useProfiles.getState().currentId;
    if (entry.addedBy?.id === me) return { ok: true };
    return { ok: false, reason: 'Seulement tes propres ajouts (Réglages › Salon et permissions)' };
  }
  return { ok: false, reason: ADMIN_ONLY_REASON };
}

/** Version hook : se recalcule quand l'état du Salon, le profil ou le jeton changent. */
export function useSalonCan(perm: keyof SessionPermissions, entry?: QueueEntry | null): Permission {
  useSalon((s) => `${s.session ? 1 : 0}|${s.session?.settings.permissions[perm] ?? ''}`);
  useProfiles((s) => `${s.currentId}|${s.admin?.token ?? ''}`);
  useConnection((s) => s.ws.status);
  return salonCan(perm, entry);
}

/** Le morceau est-il déjà dans la file du Salon (ou en cours) ? Retourne l'entrée trouvée. */
export function findInSalon(trackId: string, session: SessionState | null = useSalon.getState().session): QueueEntry | null {
  if (!session) return null;
  if (session.current?.track.id === trackId) return session.current;
  return session.queue.find((e) => e.track.id === trackId) ?? null;
}

let inSalonCache: { session: SessionState | null; map: Map<string, QueueEntry> } = { session: null, map: new Map() };

/** Index trackId → entrée de la file du Salon (mémoïsé par version d'état). */
export function useSalonTrackIndex(): Map<string, QueueEntry> {
  return useSalon((s) => {
    if (inSalonCache.session !== s.session) {
      const map = new Map<string, QueueEntry>();
      for (const e of s.session?.queue ?? []) if (!map.has(e.track.id)) map.set(e.track.id, e);
      inSalonCache = { session: s.session, map };
    }
    return inSalonCache.map;
  });
}
