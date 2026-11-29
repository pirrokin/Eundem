/**
 * Formatage français (DESIGN §10.1). Réutilise les utilitaires du paquet partagé et complète :
 * nombres, pluriels (Intl.PluralRules), durées longues, dates, temps relatifs, guillemets.
 */
export { clamp, formatBytes, formatDuration, formatLongDuration, sortKey } from '@eundem/shared';
import { formatDuration } from '@eundem/shared';

const numberFormat = new Intl.NumberFormat('fr-FR');
const pluralRules = new Intl.PluralRules('fr-FR');
const dateFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const dateShortFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });
const timeFormat = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const relativeFormat = new Intl.RelativeTimeFormat('fr', { numeric: 'auto' });

/** Espace insécable et espace fine insécable (avant ; : ! ?). */
export const NBSP = ' ';
export const NNBSP = ' ';

/** 10482 → « 10 482 ». */
export function formatNumber(n: number): string {
  return numberFormat.format(n);
}

/** count(3, 'morceau', 'morceaux') → « 3 morceaux » ; count(1, …) → « 1 morceau » (règles françaises : 0 et 1 au singulier). */
export function count(n: number, singular: string, pluralForm: string): string {
  return `${formatNumber(n)} ${pluralRules.select(n) === 'one' ? singular : pluralForm}`;
}

/** Forme seule (sans le nombre). */
export function pluralWord(n: number, singular: string, pluralForm: string): string {
  return pluralRules.select(n) === 'one' ? singular : pluralForm;
}

/** « morceau(x) » : 3 → « 3 morceaux ». */
export function tracksLabel(n: number): string {
  return count(n, 'morceau', 'morceaux');
}

/**
 * Durée « ailleurs que dans les lignes » : « 40 min 27 s » (< 1 h), « 2 h 10 min » (< 1 j), « 28 j 4 h ».
 */
export function formatDurationText(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec} s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) {
    const s = totalSec % 60;
    return s === 0 ? `${totalMin} min` : `${totalMin} min ${s} s`;
  }
  const totalHours = Math.floor(totalMin / 60);
  if (totalHours < 24) {
    const m = totalMin % 60;
    return m === 0 ? `${totalHours} h` : `${totalHours} h ${m} min`;
  }
  const d = Math.floor(totalHours / 24);
  const h = totalHours % 24;
  return h === 0 ? `${d} j` : `${d} j ${h} h`;
}

/** « 1 min 02 s » — utilisé pour aria-valuetext des curseurs. */
export function formatDurationSpoken(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  if (h > 0) return `${h} h ${m} min ${s} s`;
  return `${m} min ${s} s`;
}

/** Valeur d'un curseur de progression : « 1 min 02 s sur 3 min 09 s ». */
export function progressValueText(positionMs: number, durationMs: number): string {
  return `${formatDurationSpoken(positionMs)} sur ${formatDurationSpoken(durationMs)}`;
}

/** Temps de ligne (« 3:09 »), alias explicite. */
export const formatClock = formatDuration;

/** « 12 nov. 2026 ». */
export function formatDate(ts: number): string {
  return dateFormat.format(ts);
}

/** « 12 nov. » (année omise si c'est l'année en cours). */
export function formatDateSmart(ts: number, now = Date.now()): string {
  return new Date(ts).getFullYear() === new Date(now).getFullYear() ? dateShortFormat.format(ts) : dateFormat.format(ts);
}

/** « 21:42 ». */
export function formatTimeOfDay(ts: number): string {
  return timeFormat.format(ts);
}

/** « à l'instant », « il y a 3 min », « il y a 2 h », « hier », « il y a 3 jours », puis la date. */
export function formatRelative(ts: number, now = Date.now()): string {
  const diff = Math.round((ts - now) / 1000);
  const abs = Math.abs(diff);
  if (abs < 45) return "à l'instant";
  if (abs < 3600) return relativeFormat.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return relativeFormat.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 7) return relativeFormat.format(Math.round(diff / 86400), 'day');
  return formatDate(ts);
}

/** Texte entre guillemets français avec espaces insécables : « Titre ». */
export function quote(text: string): string {
  return `«${NBSP}${text}${NBSP}»`;
}

/** Salutation de l'Accueil : « Bonjour, Kinam » (5 h–18 h), « Bonsoir, Kinam » ensuite. */
export function greeting(name: string | null, date = new Date()): string {
  const h = date.getHours();
  const word = h >= 5 && h < 18 ? 'Bonjour' : 'Bonsoir';
  return name ? `${word}, ${name}` : word;
}

/** Initiale d'un prénom pour les avatars. */
export function initialOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '?';
  const first = [...trimmed][0] ?? '?';
  return first.toLocaleUpperCase('fr-FR');
}

/** Pourcentage arrondi : 0,7 → « 70 % ». */
export function formatPercent(ratio: number): string {
  return `${Math.round(ratio * 100)}${NBSP}%`;
}
