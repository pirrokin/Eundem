/**
 * Connexion au serveur : adresse (desktop : réglage « server.url », surchargé par --server ; web : même origine),
 * état de joignabilité, ServerInfo, et miroir de l'état du WebSocket.
 */
import { create } from 'zustand';
import { PROTOCOL_VERSION, type ServerInfo } from '@eundem/shared';
import { api, configureApi } from '../lib/api';
import { resetClock } from '../lib/clock';
import { DEFAULT_SERVER_URL, appVersion, bridge, launchArgs } from '../lib/env';
import { ApiError, errorMessage } from '../lib/errors';
import { getSetting, setSetting } from '../lib/storage';
import { ws, wsUrlFor, type WsSnapshot } from '../lib/ws';

export type ServerStatus = 'unknown' | 'checking' | 'online' | 'unreachable' | 'incompatible';

interface ConnectionState {
  /** Adresse normalisée (sans « / » final) ; '' = même origine (web). */
  serverUrl: string;
  /** Desktop : une adresse a été choisie (ou imposée par --server). Toujours vrai en web. */
  configured: boolean;
  status: ServerStatus;
  info: ServerInfo | null;
  error: string | null;
  ws: WsSnapshot;

  /** Teste une adresse (GET /api/info) sans l'enregistrer. */
  test(url: string): Promise<ServerInfo>;
  /** Teste puis enregistre l'adresse (desktop) et (re)connecte. */
  connectTo(url: string): Promise<ServerInfo>;
  /** Relit /api/info sur l'adresse courante. */
  refresh(): Promise<ServerInfo | null>;
  setInfo(info: ServerInfo): void;
}

/** « 192.168.1.67 » → « http://192.168.1.67:4747 » ; garde le schéma et le port s'ils sont donnés. */
export function normalizeServerUrl(input: string): string {
  let s = input.trim();
  if (!s) return '';
  const hadScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(s);
  if (!hadScheme) s = `http://${s}`;
  try {
    const u = new URL(s);
    if (!hadScheme && !u.port) u.port = '4747';
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return s.replace(/\/+$/, '');
  }
}

function initialServerUrl(): { url: string; configured: boolean } {
  if (!bridge) return { url: '', configured: true };
  if (launchArgs.serverUrl) return { url: normalizeServerUrl(launchArgs.serverUrl), configured: true };
  const saved = getSetting('server.url');
  if (typeof saved === 'string' && saved.trim()) return { url: normalizeServerUrl(saved), configured: true };
  return { url: DEFAULT_SERVER_URL, configured: false };
}

function versionMajorMinor(v: string): string {
  const m = /^(\d+)\.(\d+)/.exec(v);
  return m ? `v${m[1]}.${m[2]}` : `v${v}`;
}

function validateInfo(info: unknown): ServerInfo {
  const i = info as Partial<ServerInfo> | null;
  if (!i || typeof i !== 'object' || typeof i.protocol !== 'number' || typeof i.version !== 'string') {
    throw new ApiError('invalid_response');
  }
  if (i.protocol < PROTOCOL_VERSION) {
    throw new ApiError(
      'incompatible',
      `Le serveur (${versionMajorMinor(i.version)}) est plus ancien que l'appli (${versionMajorMinor(appVersion)}). Mets-le à jour.`,
    );
  }
  if (i.protocol > PROTOCOL_VERSION) {
    throw new ApiError(
      'incompatible',
      `L'appli (${versionMajorMinor(appVersion)}) est plus ancienne que le serveur (${versionMajorMinor(i.version)}). Mets-la à jour.`,
    );
  }
  return i as ServerInfo;
}

function unreachableMessage(url: string): string {
  const shown = url || location.origin;
  return `Impossible de joindre ${shown}. Vérifie que le serveur est allumé et que tu es sur le même réseau.`;
}

const initial = initialServerUrl();
configureApi({ baseUrl: initial.url });

export const useConnection = create<ConnectionState>()((set, get) => ({
  serverUrl: initial.url,
  configured: initial.configured,
  status: 'unknown',
  info: null,
  error: null,
  ws: ws.getSnapshot(),

  async test(url) {
    const baseUrl = bridge ? normalizeServerUrl(url) : '';
    try {
      const info = await api.info({ baseUrl, timeoutMs: 6000 });
      return validateInfo(info);
    } catch (err) {
      if (err instanceof ApiError && (err.code === 'network' || err.code === 'timeout')) {
        throw new ApiError(err.code, unreachableMessage(baseUrl));
      }
      throw err;
    }
  },

  async connectTo(url) {
    const normalized = bridge ? normalizeServerUrl(url) : '';
    set({ status: 'checking', error: null });
    try {
      const info = await get().test(normalized);
      const changed = normalized !== get().serverUrl;
      if (bridge) setSetting('server.url', normalized);
      configureApi({ baseUrl: normalized });
      set({ serverUrl: normalized, configured: true, status: 'online', info, error: null });
      if (changed) {
        resetClock();
        if (ws.getSnapshot().status !== 'idle') ws.connect(wsUrlFor(normalized));
      }
      return info;
    } catch (err) {
      const incompatible = err instanceof ApiError && err.code === 'incompatible';
      set({ status: incompatible ? 'incompatible' : 'unreachable', error: errorMessage(err) });
      throw err;
    }
  },

  async refresh() {
    const url = get().serverUrl;
    if (get().status !== 'online') set({ status: 'checking' });
    try {
      const info = await get().test(url);
      set({ status: 'online', info, error: null });
      return info;
    } catch (err) {
      const incompatible = err instanceof ApiError && err.code === 'incompatible';
      set({ status: incompatible ? 'incompatible' : 'unreachable', error: errorMessage(err) });
      return null;
    }
  },

  setInfo(info) {
    set({ info, status: 'online', error: null });
  },
}));

ws.subscribeStatus(() => {
  useConnection.setState({ ws: ws.getSnapshot() });
});

/** URL WebSocket de l'adresse courante. */
export function currentWsUrl(): string {
  return wsUrlFor(useConnection.getState().serverUrl);
}

/** Le WebSocket est connecté et identifié (welcome reçu). */
export function useWsOpen(): boolean {
  return useConnection((s) => s.ws.status === 'open');
}
