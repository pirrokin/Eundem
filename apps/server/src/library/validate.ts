/**
 * Validation manuelle légère des corps et paramètres de requête (messages en français).
 */
import { badRequest } from '../errors.js';
import { isSafeId } from './ids.js';

export type Json = Record<string, unknown>;

/** Corps JSON attendu sous forme d'objet ({} si absent). */
export function bodyObject(body: unknown): Json {
  if (body === undefined || body === null || body === '') return {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('Corps de requête invalide : un objet JSON est attendu.');
  }
  return body as Json;
}

function cleanString(value: string, multiline: boolean): string {
  const noCtrl = multiline
    ? value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    : value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ');
  return noCtrl.trim();
}

interface StringOptions {
  max: number;
  min?: number;
  multiline?: boolean;
}

export function requiredString(o: Json, key: string, opts: StringOptions): string {
  const v = o[key];
  if (v === undefined || v === null) throw badRequest(`Le champ « ${key} » est requis.`);
  return checkString(key, v, opts);
}

export function optionalString(o: Json, key: string, opts: StringOptions): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (v === null) throw badRequest(`Le champ « ${key} » ne peut pas être nul.`);
  return checkString(key, v, opts);
}

/** undefined = absent ; null ou chaîne vide = effacer. */
export function optionalNullableString(o: Json, key: string, opts: StringOptions): string | null | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (v === null) return null;
  const s = checkString(key, v, { ...opts, min: 0 });
  return s === '' ? null : s;
}

function checkString(key: string, v: unknown, opts: StringOptions): string {
  if (typeof v !== 'string') throw badRequest(`Le champ « ${key} » doit être une chaîne de caractères.`);
  const s = cleanString(v, !!opts.multiline);
  const min = opts.min ?? 1;
  if (s.length < min) {
    throw badRequest(min <= 1 ? `Le champ « ${key} » ne peut pas être vide.` : `Le champ « ${key} » est trop court.`);
  }
  if (s.length > opts.max) throw badRequest(`Le champ « ${key} » doit faire au plus ${opts.max} caractères.`);
  return s;
}

/* ------------------------------------------------------------- Chemins */

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Chemin de fichier : gardé TEL QUEL (pas de rognage ni de fusion d'espaces : « Musique  (NAS) » est un nom valide),
 * seuls les caractères de contrôle et les longueurs excessives sont refusés.
 */
function checkPath(key: string, v: unknown, max: number): string {
  if (typeof v !== 'string') throw badRequest(`Le champ « ${key} » doit être une chaîne de caractères.`);
  if (v === '') throw badRequest(`Le champ « ${key} » ne peut pas être vide.`);
  if (v.length > max) throw badRequest(`Le champ « ${key} » doit faire au plus ${max} caractères.`);
  if (CONTROL_CHARS.test(v)) throw badRequest(`Le champ « ${key} » contient des caractères invalides.`);
  return v;
}

export function requiredPath(o: Json, key: string, opts: { max: number }): string {
  const v = o[key];
  if (v === undefined || v === null) throw badRequest(`Le champ « ${key} » est requis.`);
  return checkPath(key, v, opts.max);
}

export function optionalPath(o: Json, key: string, opts: { max: number }): string | undefined {
  const v = o[key];
  if (v === undefined) return undefined;
  if (v === null) throw badRequest(`Le champ « ${key} » ne peut pas être nul.`);
  return checkPath(key, v, opts.max);
}

export function optionalBoolean(o: Json, key: string): boolean | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw badRequest(`Le champ « ${key} » doit être un booléen.`);
  return v;
}

export function requiredInteger(o: Json, key: string, min: number, max: number): number {
  const v = o[key];
  if (v === undefined || v === null) throw badRequest(`Le champ « ${key} » est requis.`);
  return checkInteger(key, v, min, max);
}

export function optionalInteger(o: Json, key: string, min: number, max: number): number | undefined {
  const v = o[key];
  if (v === undefined || v === null) return undefined;
  return checkInteger(key, v, min, max);
}

function checkInteger(key: string, v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw badRequest(`Le champ « ${key} » doit être un entier entre ${min} et ${max}.`);
  }
  return v;
}

/** Liste d'identifiants (chaînes sûres), dédoublonnage laissé à l'appelant. */
export function idArray(o: Json, key: string, opts: { max: number; required?: boolean; min?: number }): string[] {
  const v = o[key];
  if (v === undefined || v === null) {
    if (opts.required) throw badRequest(`Le champ « ${key} » est requis.`);
    return [];
  }
  if (!Array.isArray(v) || !v.every(isSafeId)) {
    throw badRequest(`Le champ « ${key} » doit être une liste d'identifiants.`);
  }
  if (v.length > opts.max) throw badRequest(`Le champ « ${key} » contient trop d'éléments (max ${opts.max}).`);
  if (opts.min && v.length < opts.min) throw badRequest(`Le champ « ${key} » ne peut pas être vide.`);
  return v;
}

export function requiredId(o: Json, key: string): string {
  const v = o[key];
  if (v === undefined || v === null || v === '') throw badRequest(`Le champ « ${key} » est requis.`);
  if (!isSafeId(v)) throw badRequest(`Le champ « ${key} » n'est pas un identifiant valide.`);
  return v;
}

/* ------------------------------------------------------------- Paramètres d'URL */

export type Query = Record<string, unknown>;

function firstValue(q: Query, key: string): string | undefined {
  const v = q[key];
  if (Array.isArray(v)) return typeof v[0] === 'string' ? v[0] : undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

/** Entier tolérant : absent ou invalide → défaut ; hors bornes → borné. */
export function queryInt(q: Query, key: string, def: number, min: number, max: number): number {
  const raw = firstValue(q, key);
  if (raw === undefined || raw.trim() === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

export function queryBool(q: Query, key: string): boolean {
  const raw = firstValue(q, key);
  return raw !== undefined && /^(1|true|yes|oui|on)$/i.test(raw.trim());
}

export function queryEnum<T extends string>(q: Query, key: string, allowed: readonly T[]): T | undefined {
  const raw = firstValue(q, key);
  return raw !== undefined && (allowed as readonly string[]).includes(raw) ? (raw as T) : undefined;
}

export function queryString(q: Query, key: string, max: number): string | undefined {
  const raw = firstValue(q, key);
  if (raw === undefined) return undefined;
  const s = cleanString(raw, false);
  if (!s) return undefined;
  return s.length > max ? s.slice(0, max) : s;
}

/** Chemin passé en paramètre d'URL : absent ou vide → undefined ; sinon gardé tel quel (voir checkPath). */
export function queryPath(q: Query, key: string, max: number): string | undefined {
  const raw = firstValue(q, key);
  if (raw === undefined || raw === '') return undefined;
  return checkPath(key, raw, max);
}

export function queryId(q: Query, key: string): string | undefined {
  const raw = firstValue(q, key);
  return raw !== undefined && isSafeId(raw) ? raw : undefined;
}

/** Paramètre de route : identifiant sûr, sinon 404 (`notFoundMessage`). */
export function paramId(params: unknown, key: string, onInvalid: () => Error): string {
  const v = (params as Record<string, unknown> | undefined)?.[key];
  if (!isSafeId(v)) throw onInvalid();
  return v;
}
