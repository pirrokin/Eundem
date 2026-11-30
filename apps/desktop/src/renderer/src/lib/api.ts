/**
 * Client REST typé : couvre toutes les routes de packages/shared/src/api.ts.
 * En-têtes X-Eundem-Profile / X-Eundem-Admin ajoutés automatiquement (cf. `configureApi`, piloté par les stores).
 * Toute erreur devient une ApiError au message français (réseau, délai, ApiError du serveur, réponse non Eundem).
 */
import {
  HEADER_ADMIN,
  HEADER_PROFILE,
  coverPath,
  streamPath,
  type AddCastDeviceBody,
  type AddPlaylistEntriesBody,
  type AdminUnlockBody,
  type AlbumQuery,
  type ApiRoutes,
  type ArtistQuery,
  type CoverSize,
  type CreatePlaylistBody,
  type CreateProfileBody,
  type CreateZoneBody,
  type FirstSetupBody,
  type ID,
  type MovePlaylistEntryBody,
  type RecordPlayBody,
  type RemovePlaylistEntriesBody,
  type ServerSettings,
  type SessionCommand,
  type TrackQuery,
  type UpdatePlaylistBody,
  type UpdateProfileBody,
  type UpdateZoneBody,
  type UploadResult,
} from '@eundem/shared';
import { ApiError } from './errors';

/** Type de réponse d'une route du contrat. */
export type ApiRes<K extends keyof ApiRoutes> = ApiRoutes[K]['res'];

export interface ApiConfig {
  /** Adresse du serveur sans « / » final ; '' = même origine (version web). */
  baseUrl: string;
  profileId: string | null;
  adminToken: string | null;
}

let config: ApiConfig = { baseUrl: '', profileId: null, adminToken: null };
const adminRejectedListeners = new Set<() => void>();

export function configureApi(patch: Partial<ApiConfig>): void {
  config = { ...config, ...patch };
}

export function getApiConfig(): Readonly<ApiConfig> {
  return config;
}

/** Appelé quand le serveur refuse le jeton admin présenté (expiré, révoqué) : le store des profils le retire. */
export function onAdminTokenRejected(cb: () => void): () => void {
  adminRejectedListeners.add(cb);
  return () => adminRejectedListeners.delete(cb);
}

/** URL absolue d'un chemin du serveur (« /api/… »). En web, relative à l'origine de la page. */
export function serverUrl(path: string, baseUrl = config.baseUrl): string {
  if (/^https?:\/\//i.test(path)) return path;
  if (baseUrl) return `${baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
  return new URL(path, location.origin).toString();
}

/** Adresse lisible du serveur (QR code, messages) : base configurée ou origine de la page. */
export function displayServerUrl(): string {
  return config.baseUrl || location.origin;
}

export function streamUrl(trackId: ID): string {
  return serverUrl(streamPath(trackId));
}

/** Choisit la taille de pochette servie la plus proche au-dessus de `cssPx` × densité de pixels. */
export function coverSizeFor(cssPx: number): CoverSize {
  const px = cssPx * (typeof devicePixelRatio === 'number' ? Math.min(devicePixelRatio, 2) : 1);
  if (px <= 96) return 96;
  if (px <= 300) return 300;
  if (px <= 600) return 600;
  return 1200;
}

export function coverUrl(coverId: ID, size: CoverSize = 300): string {
  return serverUrl(coverPath(coverId, size));
}

type QueryValue = string | number | boolean | null | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue> | object;
  body?: unknown;
  signal?: AbortSignal;
  /** Délai max (défaut 15 s). */
  timeoutMs?: number;
  /** Surcharge de l'adresse (test d'un serveur avant de l'enregistrer). */
  baseUrl?: string;
}

function buildUrl(path: string, query: RequestOptions['query'], baseUrl: string): string {
  const url = serverUrl(path, baseUrl);
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query as Record<string, QueryValue>)) {
    if (v === undefined || v === null || v === '') continue;
    params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${url}${url.includes('?') ? '&' : '?'}${qs}` : url;
}

function headers(json: boolean): Record<string, string> {
  const h: Record<string, string> = { Accept: 'application/json' };
  if (json) h['Content-Type'] = 'application/json';
  if (config.profileId) h[HEADER_PROFILE] = config.profileId;
  if (config.adminToken) h[HEADER_ADMIN] = config.adminToken;
  return h;
}

async function errorFromResponse(res: Response): Promise<ApiError> {
  let code: string = res.status === 429 ? 'rate_limited' : 'internal';
  let message: string | undefined;
  try {
    const data = (await res.json()) as { error?: { code?: string; message?: string } };
    if (data?.error) {
      if (res.status !== 429 && typeof data.error.code === 'string') code = data.error.code;
      if (typeof data.error.message === 'string') message = data.error.message;
    } else if (res.status === 404) {
      code = 'not_found';
    }
  } catch {
    if (res.status === 404) code = 'not_found';
    else if (res.status === 503) code = 'unavailable';
  }
  if (res.status === 401 && config.adminToken) for (const cb of [...adminRejectedListeners]) cb();
  return new ApiError(code, message, res.status);
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  const hasBody = opts.body !== undefined;
  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query, opts.baseUrl ?? config.baseUrl), {
      method,
      headers: headers(hasBody),
      body: hasBody ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (timedOut) throw new ApiError('timeout');
    if (opts.signal?.aborted) throw new ApiError('aborted');
    throw new ApiError('network', undefined, 0);
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
  }
  if (!res.ok) throw await errorFromResponse(res);
  if (res.status === 204) return undefined as T;
  const type = res.headers.get('content-type') ?? '';
  if (!type.includes('json')) throw new ApiError('invalid_response', undefined, res.status);
  try {
    return (await res.json()) as T;
  } catch {
    throw new ApiError('invalid_response', undefined, res.status);
  }
}

const enc = encodeURIComponent;

/** Photo de profil (multipart, champ « file ») : renvoie le profil à jour. */
async function uploadAvatar(id: ID, file: File): Promise<ApiRes<'POST /api/profiles/:id/avatar'>> {
  const form = new FormData();
  form.append('file', file, file.name);
  let res: Response;
  try {
    res = await fetch(buildUrl(`/api/profiles/${enc(id)}/avatar`, undefined, config.baseUrl), { method: 'POST', headers: headers(false), body: form });
  } catch {
    throw new ApiError('network', undefined, 0);
  }
  if (!res.ok) throw await errorFromResponse(res);
  return (await res.json()) as ApiRes<'POST /api/profiles/:id/avatar'>;
}

export interface UploadOptions {
  zoneId?: ID | null;
  onProgress?: (loaded: number, total: number) => void;
  signal?: AbortSignal;
}

/** Envoi multipart avec progression (XHR) : champ « zoneId » facultatif puis un ou plusieurs fichiers « file ». */
export function uploadFiles(files: File[], opts: UploadOptions = {}): Promise<ApiRes<'POST /api/upload'>> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', serverUrl('/api/upload'));
    xhr.setRequestHeader('Accept', 'application/json');
    if (config.profileId) xhr.setRequestHeader(HEADER_PROFILE, config.profileId);
    if (config.adminToken) xhr.setRequestHeader(HEADER_ADMIN, config.adminToken);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) opts.onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      let data: unknown = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300 && data && typeof data === 'object') {
        resolve(data as { results: UploadResult[] });
        return;
      }
      const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
      reject(new ApiError(e?.code ?? (xhr.status === 413 ? 'too_large' : 'internal'), e?.message, xhr.status));
    };
    xhr.onerror = () => reject(new ApiError('network'));
    xhr.onabort = () => reject(new ApiError('aborted'));
    opts.signal?.addEventListener('abort', () => xhr.abort(), { once: true });
    const form = new FormData();
    if (opts.zoneId) form.append('zoneId', opts.zoneId);
    for (const f of files) form.append('file', f, f.name);
    xhr.send(form);
  });
}

/** Toutes les routes du contrat, regroupées par domaine. */
export const api = {
  info: (opts?: { baseUrl?: string; signal?: AbortSignal; timeoutMs?: number }) =>
    request<ApiRes<'GET /api/info'>>('GET', '/api/info', opts),
  setup: (body: FirstSetupBody) => request<ApiRes<'POST /api/setup'>>('POST', '/api/setup', { body }),

  profiles: {
    list: () => request<ApiRes<'GET /api/profiles'>>('GET', '/api/profiles'),
    create: (body: CreateProfileBody) => request<ApiRes<'POST /api/profiles'>>('POST', '/api/profiles', { body }),
    update: (id: ID, body: UpdateProfileBody) =>
      request<ApiRes<'PATCH /api/profiles/:id'>>('PATCH', `/api/profiles/${enc(id)}`, { body }),
    remove: (id: ID) => request<ApiRes<'DELETE /api/profiles/:id'>>('DELETE', `/api/profiles/${enc(id)}`),
    uploadAvatar,
  },

  admin: {
    unlock: (body: AdminUnlockBody) => request<ApiRes<'POST /api/admin/unlock'>>('POST', '/api/admin/unlock', { body }),
    setPin: (pin: string | null) => request<ApiRes<'PUT /api/admin/pin'>>('PUT', '/api/admin/pin', { body: { pin } }),
  },

  settings: {
    get: () => request<ApiRes<'GET /api/settings'>>('GET', '/api/settings'),
    patch: (body: Partial<ServerSettings>) => request<ApiRes<'PATCH /api/settings'>>('PATCH', '/api/settings', { body }),
  },

  library: {
    stats: () => request<ApiRes<'GET /api/library/stats'>>('GET', '/api/library/stats'),
    scan: (full = false) => request<ApiRes<'POST /api/library/scan'>>('POST', '/api/library/scan', { body: { full } }),
    scanStatus: () => request<ApiRes<'GET /api/library/scan'>>('GET', '/api/library/scan'),
  },

  home: () => request<ApiRes<'GET /api/home'>>('GET', '/api/home'),
  search: (q: string, limit?: number, signal?: AbortSignal) =>
    request<ApiRes<'GET /api/search'>>('GET', '/api/search', { query: { q, limit }, signal }),

  tracks: {
    list: (query: TrackQuery = {}, signal?: AbortSignal) =>
      request<ApiRes<'GET /api/tracks'>>('GET', '/api/tracks', { query, signal }),
    get: (id: ID) => request<ApiRes<'GET /api/tracks/:id'>>('GET', `/api/tracks/${enc(id)}`),
    lyrics: (id: ID) => request<ApiRes<'GET /api/tracks/:id/lyrics'>>('GET', `/api/tracks/${enc(id)}/lyrics`),
    remove: (id: ID) => request<ApiRes<'DELETE /api/tracks/:id'>>('DELETE', `/api/tracks/${enc(id)}`),
    streamUrl,
  },

  albums: {
    list: (query: AlbumQuery = {}, signal?: AbortSignal) =>
      request<ApiRes<'GET /api/albums'>>('GET', '/api/albums', { query, signal }),
    get: (id: ID) => request<ApiRes<'GET /api/albums/:id'>>('GET', `/api/albums/${enc(id)}`),
  },

  artists: {
    list: (query: ArtistQuery = {}, signal?: AbortSignal) =>
      request<ApiRes<'GET /api/artists'>>('GET', '/api/artists', { query, signal }),
    get: (id: ID) => request<ApiRes<'GET /api/artists/:id'>>('GET', `/api/artists/${enc(id)}`),
  },

  genres: () => request<ApiRes<'GET /api/genres'>>('GET', '/api/genres'),
  coverUrl,

  playlists: {
    list: () => request<ApiRes<'GET /api/playlists'>>('GET', '/api/playlists'),
    create: (body: CreatePlaylistBody) => request<ApiRes<'POST /api/playlists'>>('POST', '/api/playlists', { body }),
    get: (id: ID) => request<ApiRes<'GET /api/playlists/:id'>>('GET', `/api/playlists/${enc(id)}`),
    update: (id: ID, body: UpdatePlaylistBody) =>
      request<ApiRes<'PATCH /api/playlists/:id'>>('PATCH', `/api/playlists/${enc(id)}`, { body }),
    remove: (id: ID) => request<ApiRes<'DELETE /api/playlists/:id'>>('DELETE', `/api/playlists/${enc(id)}`),
    addEntries: (id: ID, body: AddPlaylistEntriesBody) =>
      request<ApiRes<'POST /api/playlists/:id/entries'>>('POST', `/api/playlists/${enc(id)}/entries`, { body }),
    removeEntries: (id: ID, body: RemovePlaylistEntriesBody) =>
      request<ApiRes<'DELETE /api/playlists/:id/entries'>>('DELETE', `/api/playlists/${enc(id)}/entries`, { body }),
    moveEntry: (id: ID, body: MovePlaylistEntryBody) =>
      request<ApiRes<'POST /api/playlists/:id/entries/move'>>('POST', `/api/playlists/${enc(id)}/entries/move`, {
        body,
      }),
  },

  favorites: {
    list: () => request<ApiRes<'GET /api/favorites'>>('GET', '/api/favorites'),
    add: (trackId: ID) => request<ApiRes<'PUT /api/favorites/:trackId'>>('PUT', `/api/favorites/${enc(trackId)}`),
    remove: (trackId: ID) =>
      request<ApiRes<'DELETE /api/favorites/:trackId'>>('DELETE', `/api/favorites/${enc(trackId)}`),
  },

  plays: {
    record: (body: RecordPlayBody) => request<ApiRes<'POST /api/plays'>>('POST', '/api/plays', { body }),
  },

  zones: {
    list: () => request<ApiRes<'GET /api/zones'>>('GET', '/api/zones'),
    create: (body: CreateZoneBody) => request<ApiRes<'POST /api/zones'>>('POST', '/api/zones', { body }),
    update: (id: ID, body: UpdateZoneBody) =>
      request<ApiRes<'PATCH /api/zones/:id'>>('PATCH', `/api/zones/${enc(id)}`, { body }),
    remove: (id: ID) => request<ApiRes<'DELETE /api/zones/:id'>>('DELETE', `/api/zones/${enc(id)}`),
    scan: (id: ID, full = false) =>
      request<ApiRes<'POST /api/zones/:id/scan'>>('POST', `/api/zones/${enc(id)}/scan`, { body: { full } }),
  },

  fs: {
    browse: (path?: string) => request<ApiRes<'GET /api/fs/browse'>>('GET', '/api/fs/browse', { query: { path } }),
  },

  upload: uploadFiles,

  devices: {
    list: () => request<ApiRes<'GET /api/devices'>>('GET', '/api/devices'),
    scan: () => request<ApiRes<'POST /api/devices/scan'>>('POST', '/api/devices/scan', { timeoutMs: 60_000 }),
    addCast: (body: AddCastDeviceBody) =>
      request<ApiRes<'POST /api/devices/cast'>>('POST', '/api/devices/cast', { body, timeoutMs: 30_000 }),
    remove: (id: ID) => request<ApiRes<'DELETE /api/devices/:id'>>('DELETE', `/api/devices/${enc(id)}`),
  },

  session: {
    get: () => request<ApiRes<'GET /api/session'>>('GET', '/api/session'),
    /** Repli REST : préférer `ws.command()` (même effet, avec ack). */
    command: (cmd: SessionCommand) =>
      request<ApiRes<'POST /api/session/command'>>('POST', '/api/session/command', { body: cmd }),
    events: () => request<ApiRes<'GET /api/session/events'>>('GET', '/api/session/events'),
  },
};
