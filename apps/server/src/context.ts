/**
 * Contexte applicatif et frontières entre modules.
 *  - Module « library » (src/library, src/routes hors session) : profils, auth, bibliothèque, playlists, zones, envois, web.
 *  - Module « session » (src/session, src/outputs, src/ws) : Salon, sorties (clients / agent / Cast), passerelle WebSocket.
 * Le module session ne dépend du module library QUE via les interfaces ci-dessous.
 */
import type { DatabaseSync } from 'node:sqlite';
import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import type {
  AdminUnlockResult,
  CreateProfileBody,
  LibraryStats,
  OutputDevice,
  Profile,
  ProfileRef,
  QueueContext,
  SessionCommand,
  SessionEvent,
  SessionState,
  Track,
  UpdateProfileBody,
} from '@eundem/shared';
import type { AppConfig } from './config.js';
import type { EventBus } from './bus.js';

export type Logger = FastifyBaseLogger;

/** Qui exécute une action (requête REST ou connexion WebSocket). */
export interface Actor {
  profile: ProfileRef | null;
  /** Jeton admin valide présenté. */
  isAdmin: boolean;
  /** Connexion WebSocket d'origine (null pour REST). */
  clientId: string | null;
}

export interface ProfileService {
  list(): Profile[];
  get(id: string | null | undefined): Profile | null;
  ref(id: string | null | undefined): ProfileRef | null;
  count(): number;
  create(input: CreateProfileBody & { isAdmin?: boolean }): Profile;
  update(id: string, patch: UpdateProfileBody): Profile;
  /** Photo de profil (identifiant d'image du magasin de pochettes) ou null. */
  setAvatar(id: string, avatarId: string | null): Profile;
  remove(id: string): void;
}

export interface AuthService {
  /** Profil désigné par l'en-tête X-Eundem-Profile (null si absent ou inconnu). */
  profileFrom(req: FastifyRequest): Profile | null;
  /** Vérifie un jeton admin (en-tête X-Eundem-Admin, ou jeton passé dans le hello WebSocket). */
  isAdminToken(token: string | null | undefined): boolean;
  /** Construit l'acteur d'une requête REST. */
  actorFrom(req: FastifyRequest): Actor;
  /** Lève EundemError('admin_required') si la requête n'a pas de jeton admin valide. */
  requireAdmin(req: FastifyRequest): void;
  /** Délivre un jeton admin (30 jours) si le profil est admin et que le PIN est bon (ou qu'aucun PIN n'est défini). */
  unlock(profileId: string, pin?: string): AdminUnlockResult;
  setPin(pin: string | null): void;
  hasPin(): boolean;
}

export interface LibraryService {
  stats(): LibraryStats;
  getTrack(id: string, profileId?: string | null): Track | null;
  /** Conserve l'ordre demandé, ignore les identifiants inconnus. */
  getTracks(ids: string[], profileId?: string | null): Track[];
  /**
   * Lecture automatique : `count` morceaux proches des graines (même artiste/genre/époque), jamais dans `excludeIds`,
   * complétés au hasard si besoin. Retourne [] si la bibliothèque est vide.
   */
  pickAutoplay(opts: { seedTrackIds: string[]; excludeIds: string[]; count: number }): Track[];
  /** Enregistre une écoute (historique, compteurs). */
  recordPlay(input: { trackId: string; profileId: string | null; source: 'local' | 'session'; context?: QueueContext | null }): void;
  /** Lance les scans initiaux/périodiques. */
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Ce que le reste du serveur peut demander au module session (utile aux routes /api/info, tests…). */
export interface SessionService {
  getState(): SessionState;
  events(): SessionEvent[];
  /** Exécute une commande ; lève EundemError (forbidden, bad_request, not_found…) en cas de refus. */
  command(actor: Actor, cmd: SessionCommand): Promise<void>;
  start(): Promise<void>;
  /** Persiste l'état et libère les sorties. */
  stop(): Promise<void>;
}

export interface OutputService {
  list(): OutputDevice[];
  start(): Promise<void>;
  stop(): Promise<void>;
}

export interface AppContext {
  config: AppConfig;
  db: DatabaseSync;
  bus: EventBus;
  log: Logger;
  profiles: ProfileService;
  auth: AuthService;
  library: LibraryService;
  outputs: OutputService;
  session: SessionService;
}
