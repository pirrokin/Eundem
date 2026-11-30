/**
 * API REST d'Eundem. JSON partout (sauf flux audio, pochettes, envoi multipart).
 *
 * En-têtes :
 *  - X-Eundem-Profile: <profileId>  → identifie qui agit (favoris, historique, « ajouté par »…). Facultatif.
 *  - X-Eundem-Admin: <token>        → jeton obtenu via POST /api/admin/unlock, requis pour les routes « admin ».
 * Les flux audio et pochettes sont accessibles sans en-tête (l'enceinte Chromecast ne peut pas en envoyer).
 * Erreurs : statut HTTP 4xx/5xx + corps ApiError.
 * Modèle de confiance : réseau local / Tailscale uniquement ; profils sans mot de passe, admin protégé par PIN.
 */
import type {
  Album,
  AlbumDetail,
  Artist,
  ArtistDetail,
  Genre,
  HomeFeed,
  ID,
  LibraryStats,
  Lyrics,
  Paginated,
  Playlist,
  PlaylistDetail,
  Profile,
  ScanStatus,
  SearchResults,
  Track,
  UploadResult,
  Zone,
} from './domain.js';
import type { OutputDevice, QueueContext, SessionCommand, SessionEvent, SessionState } from './session.js';

export const DEFAULT_PORT = 4747;
export const HEADER_PROFILE = 'x-eundem-profile';
export const HEADER_ADMIN = 'x-eundem-admin';

export type ErrorCode =
  | 'bad_request'
  | 'not_found'
  | 'forbidden'
  | 'admin_required'
  | 'conflict'
  | 'unsupported_media'
  | 'too_large'
  | 'unavailable'
  | 'internal';

export interface ApiError {
  error: { code: ErrorCode; message: string };
}

/* ------------------------------------------------------------------ Divers */

export interface ServerInfo {
  name: string;
  version: string;
  protocol: number;
  serverTime: number;
  /** URL publique du serveur (sert aux enceintes Cast et au QR code « Rejoindre »). */
  publicUrl: string;
  /** Aucun profil n'existe encore : afficher l'assistant de première configuration. */
  needsSetup: boolean;
  /** Un PIN admin est défini. */
  adminPinSet: boolean;
  features: { cast: boolean; upload: boolean; lyrics: boolean };
  /** Dernière version de l'appli Windows disponible sur ce serveur (pour la mise à jour et le lien de téléchargement). */
  desktop: { latestVersion: string | null; downloadUrl: string | null };
  /** Indications d'accès aux zones (ex. chemin SMB). */
  accessHints: string[];
}

export interface ServerSettings {
  serverName: string;
  publicUrl: string;
  /** Intervalle du scan automatique des zones (minutes, 0 = désactivé). */
  scanIntervalMinutes: number;
  /** Seuls les admins peuvent envoyer des fichiers. */
  uploadsRequireAdmin: boolean;
  /** Taille max d'un fichier envoyé (Mo). */
  maxUploadMb: number;
}

export interface AdminUnlockBody {
  profileId: ID;
  /** Requis si un PIN est défini. */
  pin?: string;
}

export interface AdminUnlockResult {
  token: string;
  expiresAt: number;
}

/* ----------------------------------------------------------- Requêtes */

export interface CreateProfileBody {
  name: string;
  color?: string;
  emoji?: string | null;
  tagline?: string | null;
}

/** `avatarId: null` retire la photo (elle s'envoie par POST /api/profiles/:id/avatar). */
export type UpdateProfileBody = Partial<CreateProfileBody> & { isAdmin?: boolean; avatarId?: null };

export interface FirstSetupBody {
  /** Premier profil, créé admin. */
  profile: CreateProfileBody;
  /** PIN admin (4 à 8 chiffres) ou null pour ne pas en mettre. */
  pin: string | null;
}

export type TrackSort = 'title' | 'artist' | 'album' | 'added' | 'duration' | 'plays' | 'year';

export interface TrackQuery {
  sort?: TrackSort;
  order?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
  artistId?: ID;
  albumId?: ID;
  genre?: string;
  /** Seulement les favoris du profil de la requête. */
  favorites?: boolean;
  /** Filtre texte rapide (titre/artiste/album). */
  q?: string;
}

export interface AlbumQuery {
  sort?: 'added' | 'title' | 'artist' | 'year';
  order?: 'asc' | 'desc';
  offset?: number;
  limit?: number;
  genre?: string;
  artistId?: ID;
}

export interface ArtistQuery {
  sort?: 'name' | 'tracks' | 'added';
  offset?: number;
  limit?: number;
}

export interface CreatePlaylistBody {
  name: string;
  description?: string;
  isCollaborative?: boolean;
  trackIds?: ID[];
}

export interface UpdatePlaylistBody {
  name?: string;
  description?: string;
  isCollaborative?: boolean;
}

export interface AddPlaylistEntriesBody {
  trackIds: ID[];
  /** Index d'insertion ; absent = à la fin. */
  position?: number;
}

export interface RemovePlaylistEntriesBody {
  entryIds: ID[];
}

export interface MovePlaylistEntryBody {
  entryId: ID;
  toIndex: number;
}

export interface RecordPlayBody {
  trackId: ID;
  context?: QueueContext | null;
}

export interface CreateZoneBody {
  name: string;
  path: string;
  isUploadTarget?: boolean;
  organizeUploads?: boolean;
  accessHint?: string | null;
}

export type UpdateZoneBody = Partial<CreateZoneBody> & { enabled?: boolean };

export interface BrowseResult {
  path: string;
  parent: string | null;
  entries: Array<{ name: string; path: string; isDir: boolean }>;
}

export interface AddCastDeviceBody {
  host: string;
  name?: string;
}

/* -------------------------------------------------------------- Routes */

/**
 * Carte des routes (documentation typée). Clé = « MÉTHODE /chemin ».
 * `admin: true` = jeton admin requis.
 */
export interface ApiRoutes {
  'GET /api/info': { res: ServerInfo };
  'POST /api/setup': { body: FirstSetupBody; res: { profile: Profile; admin: AdminUnlockResult } };

  'GET /api/profiles': { res: Profile[] };
  'POST /api/profiles': { body: CreateProfileBody; res: Profile };
  'PATCH /api/profiles/:id': { body: UpdateProfileBody; res: Profile; note: 'isAdmin ou profil d’autrui → admin' };
  'DELETE /api/profiles/:id': { res: { ok: true }; admin: true };
  /** Photo de profil (multipart, champ « file », image ≤ 8 Mo, recadrée en carré à l'affichage). */
  'POST /api/profiles/:id/avatar': { res: Profile; note: 'profil d’autrui → admin' };

  'POST /api/admin/unlock': { body: AdminUnlockBody; res: AdminUnlockResult };
  'PUT /api/admin/pin': { body: { pin: string | null }; res: { ok: true }; admin: true };
  'GET /api/settings': { res: ServerSettings };
  'PATCH /api/settings': { body: Partial<ServerSettings>; res: ServerSettings; admin: true };

  'GET /api/library/stats': { res: LibraryStats };
  'GET /api/home': { res: HomeFeed };
  'GET /api/search': { query: { q: string; limit?: number }; res: SearchResults };
  'GET /api/tracks': { query: TrackQuery; res: Paginated<Track> };
  'GET /api/tracks/:id': { res: Track };
  'GET /api/tracks/:id/lyrics': { res: Lyrics };
  /** Flux audio avec support Range (206), Content-Type correct, Accept-Ranges: bytes. Sans authentification. */
  'GET /api/tracks/:id/stream': { res: 'audio/*' };
  /** Supprime le fichier du disque. */
  'DELETE /api/tracks/:id': { res: { ok: true }; admin: true };
  'GET /api/albums': { query: AlbumQuery; res: Paginated<Album> };
  'GET /api/albums/:id': { res: AlbumDetail };
  'GET /api/artists': { query: ArtistQuery; res: Paginated<Artist> };
  'GET /api/artists/:id': { res: ArtistDetail };
  'GET /api/genres': { res: Genre[] };
  /** size = 96 | 300 | 600 | 1200 (défaut 600) ; WebP (ou JPEG si Accept ne le permet pas) ; cache long (immutable). */
  'GET /api/covers/:id': { query: { size?: number }; res: 'image/*' };

  'GET /api/playlists': { res: Playlist[] };
  'POST /api/playlists': { body: CreatePlaylistBody; res: PlaylistDetail };
  'GET /api/playlists/:id': { res: PlaylistDetail };
  'PATCH /api/playlists/:id': { body: UpdatePlaylistBody; res: Playlist };
  'DELETE /api/playlists/:id': { res: { ok: true } };
  'POST /api/playlists/:id/entries': { body: AddPlaylistEntriesBody; res: PlaylistDetail };
  'DELETE /api/playlists/:id/entries': { body: RemovePlaylistEntriesBody; res: PlaylistDetail };
  'POST /api/playlists/:id/entries/move': { body: MovePlaylistEntryBody; res: PlaylistDetail };

  'GET /api/favorites': { res: Track[] };
  'PUT /api/favorites/:trackId': { res: { ok: true } };
  'DELETE /api/favorites/:trackId': { res: { ok: true } };
  /** Écoute locale (mode perso) terminée : alimente l'historique et les statistiques. */
  'POST /api/plays': { body: RecordPlayBody; res: { ok: true } };

  'GET /api/zones': { res: Zone[] };
  'POST /api/zones': { body: CreateZoneBody; res: Zone; admin: true };
  'PATCH /api/zones/:id': { body: UpdateZoneBody; res: Zone; admin: true };
  /** Retire la zone de la bibliothèque (ne supprime aucun fichier). */
  'DELETE /api/zones/:id': { res: { ok: true }; admin: true };
  'POST /api/zones/:id/scan': { body: { full?: boolean }; res: ScanStatus };
  'POST /api/library/scan': { body: { full?: boolean }; res: ScanStatus };
  'GET /api/library/scan': { res: ScanStatus };
  /** Explorateur de dossiers du serveur, limité aux racines autorisées (/srv, /mnt, /media, /home, zones existantes). */
  'GET /api/fs/browse': { query: { path?: string }; res: BrowseResult; admin: true };
  /** multipart/form-data : champs « zoneId » (facultatif) puis un ou plusieurs fichiers « file ». */
  'POST /api/upload': { res: { results: UploadResult[] } };

  'GET /api/devices': { res: OutputDevice[] };
  /** Recherche des enceintes Cast sur le réseau (balayage du sous-réseau + mDNS si dispo). */
  'POST /api/devices/scan': { res: OutputDevice[] };
  'POST /api/devices/cast': { body: AddCastDeviceBody; res: OutputDevice };
  'DELETE /api/devices/:id': { res: { ok: true }; admin: true };

  'GET /api/session': { res: SessionState };
  /** Repli REST de la commande WebSocket (scripts, raccourcis). */
  'POST /api/session/command': { body: SessionCommand; res: { ok: true } };
  'GET /api/session/events': { res: SessionEvent[] };
}

/** URL relative du flux d'une piste. */
export const streamPath = (trackId: ID): string => `/api/tracks/${encodeURIComponent(trackId)}/stream`;
/** URL relative d'une pochette. */
export const coverPath = (coverId: ID, size: 96 | 300 | 600 | 1200 = 600): string =>
  `/api/covers/${encodeURIComponent(coverId)}?size=${size}`;
