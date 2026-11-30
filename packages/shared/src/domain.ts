/**
 * Modèle de domaine d'Eundem (bibliothèque, profils, playlists, zones de stockage).
 * Tous les horodatages sont des millisecondes epoch (Date.now() côté serveur).
 * Tous les identifiants sont des chaînes opaques (le client ne doit jamais les interpréter).
 */

export type ID = string;

/* ------------------------------------------------------------------ Profils */

export interface Profile {
  id: ID;
  name: string;
  /** Couleur d'avatar (#rrggbb). */
  color: string;
  /** Ancien emoji d'avatar : plus affiché (gardé pour la compatibilité des anciens clients). */
  emoji: string | null;
  /** Photo de profil (identifiant d'image, servie par /api/covers/:id) ; null = initiale sur la couleur. */
  avatarId: string | null;
  /** Petite phrase de statut (60 caractères max.), affichée sous le prénom. */
  tagline: string | null;
  isAdmin: boolean;
  createdAt: number;
}

/** Référence légère à un profil, embarquée dans les entrées de file / playlists / événements. */
export interface ProfileRef {
  id: ID;
  name: string;
  color: string;
  emoji: string | null;
  /** Photo de profil (absente dans les états enregistrés par d'anciennes versions). */
  avatarId?: string | null;
}

/* --------------------------------------------------------------- Pochettes */

/** Palette extraite d'une pochette par le serveur (toutes en #rrggbb). */
export interface CoverColors {
  /** Couleur la plus représentée. */
  dominant: string;
  /** Couleur saturée la plus marquante (accent dynamique). */
  vibrant: string;
  /** Variante désaturée, pour les fonds. */
  muted: string;
  /** Variante sombre lisible sous du texte blanc. */
  dark: string;
  /** Variante claire lisible sous du texte noir. */
  light: string;
  /** true si la pochette est globalement sombre. */
  isDark: boolean;
}

/** Tailles servies par GET /api/covers/:id?size=… */
export type CoverSize = 96 | 300 | 600 | 1200;

/* ------------------------------------------------------------- Bibliothèque */

export interface Track {
  id: ID;
  title: string;
  /** Artiste du morceau (tel qu'affiché). */
  artist: string;
  artistId: ID;
  albumArtist: string;
  album: string;
  albumId: ID;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  genre: string | null;
  durationMs: number;
  /** 'mp3' | 'flac' | 'aac' | 'opus' | 'vorbis' | 'wav' | 'alac' … */
  codec: string;
  /** kb/s */
  bitrate: number | null;
  sampleRate: number | null;
  sizeBytes: number;
  coverId: ID | null;
  colors: CoverColors | null;
  hasLyrics: boolean;
  addedAt: number;
  /** Nombre d'écoutes tous profils confondus. */
  playCount: number;
  zoneId: ID;
  /** Relatif au profil de la requête (en-tête X-Eundem-Profile) ; false si inconnu. */
  favorite: boolean;
}

export interface Album {
  id: ID;
  title: string;
  /** Artiste de l'album (album artist, ou « Artistes multiples » pour une compilation). */
  artist: string;
  artistId: ID;
  year: number | null;
  genre: string | null;
  trackCount: number;
  discCount: number;
  durationMs: number;
  coverId: ID | null;
  colors: CoverColors | null;
  /** Date d'ajout du premier morceau de l'album. */
  addedAt: number;
  isCompilation: boolean;
}

export interface AlbumDetail extends Album {
  /** Triés par disque puis numéro de piste. */
  tracks: Track[];
}

export interface Artist {
  id: ID;
  name: string;
  albumCount: number;
  trackCount: number;
  /** Pochette représentative (album le plus récent). */
  coverId: ID | null;
  colors: CoverColors | null;
}

export interface ArtistDetail extends Artist {
  /** Albums dont il est l'album artist, du plus récent au plus ancien. */
  albums: Album[];
  /** Albums où il apparaît sur au moins un morceau sans en être l'album artist. */
  appearsOn: Album[];
  /** Morceaux les plus écoutés (max 10), à défaut les plus récents. */
  topTracks: Track[];
}

export interface Genre {
  name: string;
  trackCount: number;
  albumCount: number;
  /** Jusqu'à 4 pochettes pour une mosaïque. */
  coverIds: ID[];
}

export interface LibraryStats {
  tracks: number;
  albums: number;
  artists: number;
  genres: number;
  playlists: number;
  durationMs: number;
  sizeBytes: number;
}

/* ------------------------------------------------------------------ Paroles */

export interface LyricsLine {
  timeMs: number;
  text: string;
}

export interface Lyrics {
  trackId: ID;
  /** Paroles synchronisées (triées par temps) ou null. */
  synced: LyricsLine[] | null;
  /** Paroles brutes (non synchronisées) ou null. */
  plain: string | null;
  source: 'lrc' | 'embedded' | null;
}

/* ---------------------------------------------------------------- Playlists */

export interface Playlist {
  id: ID;
  name: string;
  description: string;
  owner: ProfileRef | null;
  /** Collaborative : tout le monde peut ajouter / retirer / réordonner. */
  isCollaborative: boolean;
  trackCount: number;
  durationMs: number;
  /** Jusqu'à 4 pochettes distinctes pour la mosaïque. */
  coverIds: ID[];
  colors: CoverColors | null;
  createdAt: number;
  updatedAt: number;
}

export interface PlaylistEntry {
  /** Identifiant de l'entrée (une même piste peut apparaître plusieurs fois). */
  entryId: ID;
  position: number;
  track: Track;
  addedBy: ProfileRef | null;
  addedAt: number;
}

export interface PlaylistDetail extends Playlist {
  entries: PlaylistEntry[];
}

/* -------------------------------------------------------- Zones de stockage */

export type ZoneStatus = 'ok' | 'missing' | 'unreadable' | 'scanning' | 'disabled';

/** Une zone de stockage = un dossier du serveur indexé dans la bibliothèque. */
export interface Zone {
  id: ID;
  name: string;
  /** Chemin absolu côté serveur. */
  path: string;
  enabled: boolean;
  /** Zone où atterrissent les fichiers envoyés depuis l'appli. */
  isUploadTarget: boolean;
  /** Ranger automatiquement les envois en Artiste/Album/NN Titre.ext. */
  organizeUploads: boolean;
  /** Indication affichée aux utilisateurs, ex. « \\\\192.168.1.67\\kinam\\Musique ». */
  accessHint: string | null;
  status: ZoneStatus;
  trackCount: number;
  sizeBytes: number;
  freeBytes: number | null;
  totalBytes: number | null;
  lastScanAt: number | null;
  lastScanError: string | null;
}

export interface ScanStatus {
  running: boolean;
  zoneId: ID | null;
  phase: 'idle' | 'listing' | 'reading' | 'cleaning';
  processed: number;
  total: number;
  added: number;
  updated: number;
  removed: number;
  relinked: number;
  errors: number;
  startedAt: number | null;
  finishedAt: number | null;
  currentFile: string | null;
}

export interface UploadResult {
  fileName: string;
  status: 'added' | 'duplicate' | 'rejected' | 'error';
  trackId: ID | null;
  message: string | null;
}

/* ---------------------------------------------------------- Accueil/Recherche */

export interface HomeFeed {
  /** Écoutés récemment par ce profil (albums ou playlists dédoublonnés). */
  recentlyPlayed: Album[];
  recentlyAdded: Album[];
  /** Les plus écoutés par ce profil (repli : global). */
  mostPlayed: Track[];
  /** Favoris récents de ce profil. */
  favorites: Track[];
  /** Albums écoutés autrefois mais pas depuis 30 jours (ou jamais écoutés). */
  rediscover: Album[];
  /** Sélection aléatoire renouvelée à chaque appel. */
  randomAlbums: Album[];
  topArtists: Artist[];
}

export interface SearchResults {
  query: string;
  tracks: Track[];
  albums: Album[];
  artists: Artist[];
  playlists: Playlist[];
}

export interface Paginated<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}
