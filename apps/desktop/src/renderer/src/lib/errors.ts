/**
 * Erreurs côté client : toute erreur réseau / HTTP / WebSocket devient une `ApiError` au message français affichable.
 */
import type { ErrorCode } from '@eundem/shared';

export type ClientErrorCode =
  | ErrorCode
  /** Serveur injoignable (réseau, DNS, serveur éteint). */
  | 'network'
  /** Pas de réponse dans le délai. */
  | 'timeout'
  /** Réponse qui n'est pas celle d'un serveur Eundem. */
  | 'invalid_response'
  /** Trop de tentatives (429). */
  | 'rate_limited'
  /** WebSocket fermé : commande impossible. */
  | 'offline'
  | 'aborted';

const FALLBACK_MESSAGES: Record<ClientErrorCode, string> = {
  bad_request: 'Requête invalide.',
  not_found: 'Introuvable.',
  forbidden: "Tu n'as pas la permission de faire ça.",
  admin_required: 'Réservé aux admins : déverrouille avec le code admin.',
  conflict: "Action impossible dans l'état actuel.",
  unsupported_media: 'Format de fichier non pris en charge.',
  too_large: 'Fichier trop volumineux.',
  unavailable: 'Service momentanément indisponible.',
  internal: 'Erreur interne du serveur.',
  network: "Impossible de joindre le serveur. Vérifie qu'il est allumé et que tu es sur le même réseau.",
  timeout: 'Le serveur ne répond pas.',
  invalid_response: "Ce serveur n'est pas un serveur Eundem.",
  rate_limited: "Trop d'essais. Réessaie dans 1 min.",
  offline: 'Connexion au serveur perdue.',
  aborted: 'Action annulée.',
};

export class ApiError extends Error {
  readonly code: ClientErrorCode | string;
  readonly status: number;

  constructor(code: ClientErrorCode | string, message?: string, status = 0) {
    super(message || FALLBACK_MESSAGES[code as ClientErrorCode] || 'Erreur inattendue.');
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }
}

export function isApiError(err: unknown): err is ApiError {
  return err instanceof ApiError;
}

export function isAbortError(err: unknown): boolean {
  return (
    (err instanceof DOMException && err.name === 'AbortError') || (err instanceof ApiError && err.code === 'aborted')
  );
}

/** Message français à afficher pour n'importe quelle erreur. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof DOMException && err.name === 'AbortError') return FALLBACK_MESSAGES.aborted;
  if (err instanceof Error && err.message) return err.message;
  return 'Erreur inattendue.';
}

export function fallbackMessage(code: ClientErrorCode): string {
  return FALLBACK_MESSAGES[code];
}
