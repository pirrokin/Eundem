/**
 * Métadonnées des routes : clé `data-route` (DESIGN §6) et titre (barre du haut mobile, titre de fenêtre).
 */
export type RouteKey =
  | 'home'
  | 'salon'
  | 'search'
  | 'recent'
  | 'artists'
  | 'artist'
  | 'albums'
  | 'album'
  | 'songs'
  | 'genres'
  | 'genre'
  | 'favorites'
  | 'playlists'
  | 'playlist'
  | 'settings';

interface RouteInfo {
  key: RouteKey;
  title: string;
}

const TABLE: Array<[RegExp, RouteInfo]> = [
  [/^\/$/, { key: 'home', title: 'Accueil' }],
  [/^\/salon\/?$/, { key: 'salon', title: 'Salon' }],
  [/^\/search\/?$/, { key: 'search', title: 'Rechercher' }],
  [/^\/library\/recent\/?$/, { key: 'recent', title: 'Ajouts récents' }],
  [/^\/library\/artists\/?$/, { key: 'artists', title: 'Artistes' }],
  [/^\/artist\//, { key: 'artist', title: 'Artiste' }],
  [/^\/library\/albums\/?$/, { key: 'albums', title: 'Albums' }],
  [/^\/album\//, { key: 'album', title: 'Album' }],
  [/^\/library\/songs\/?$/, { key: 'songs', title: 'Morceaux' }],
  [/^\/library\/genres\/?$/, { key: 'genres', title: 'Genres' }],
  [/^\/genre\//, { key: 'genre', title: 'Genre' }],
  [/^\/library\/favorites\/?$/, { key: 'favorites', title: 'Favoris' }],
  [/^\/playlists\/?$/, { key: 'playlists', title: 'Playlists' }],
  [/^\/playlist\//, { key: 'playlist', title: 'Playlist' }],
  [/^\/settings/, { key: 'settings', title: 'Réglages' }],
];

export function routeInfo(pathname: string): RouteInfo {
  for (const [re, info] of TABLE) if (re.test(pathname)) return info;
  return { key: 'home', title: 'Accueil' };
}

/** Onglet mobile actif : Accueil · Salon · Rechercher · Bibliothèque. */
export function mobileTabOf(key: RouteKey): 'home' | 'salon' | 'search' | 'library' {
  if (key === 'home') return 'home';
  if (key === 'salon') return 'salon';
  if (key === 'search') return 'search';
  return 'library';
}
