import type { ApiError, ErrorCode } from '@eundem/shared';

const STATUS: Record<ErrorCode, number> = {
  bad_request: 400,
  not_found: 404,
  forbidden: 403,
  admin_required: 401,
  conflict: 409,
  unsupported_media: 415,
  too_large: 413,
  unavailable: 503,
  internal: 500,
};

/** Erreur métier : le gestionnaire global la transforme en réponse ApiError (et en `ack` d'erreur côté WebSocket). */
export class EundemError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'EundemError';
    this.code = code;
    this.status = STATUS[code];
  }

  toJSON(): ApiError {
    return { error: { code: this.code, message: this.message } };
  }
}

export const badRequest = (message: string) => new EundemError('bad_request', message);
export const notFound = (message = 'Introuvable.') => new EundemError('not_found', message);
export const forbidden = (message = "Tu n'as pas la permission de faire ça.") => new EundemError('forbidden', message);
export const adminRequired = (message = 'Réservé aux administrateurs (PIN requis).') =>
  new EundemError('admin_required', message);
export const conflict = (message: string) => new EundemError('conflict', message);
export const unavailable = (message: string) => new EundemError('unavailable', message);

export function isEundemError(err: unknown): err is EundemError {
  return err instanceof EundemError;
}
