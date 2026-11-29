/** Petits utilitaires partagés (formatage français). */

/** 187000 → « 3:07 » ; 3725000 → « 1:02:05 ». */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** 4320000 → « 1 h 12 min » ; 2400000 → « 40 min » ; 30000 → « 1 min ». */
export function formatLongDuration(ms: number): string {
  const totalMin = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** plural(3, 'morceau', 'morceaux') → « 3 morceaux ». */
export function plural(n: number, singular: string, pluralForm?: string): string {
  const word = n > 1 || n === 0 ? (pluralForm ?? `${singular}s`) : singular;
  return `${n.toLocaleString('fr-FR')} ${word}`;
}

/** 1536000 → « 1,5 Mo ». */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 o';
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const v = bytes / 1024 ** i;
  return `${v.toLocaleString('fr-FR', { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${units[i]}`;
}

export function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/** Clé de tri/recherche : minuscules, sans accents, articles initiaux ignorés (« The », « Le », « La », « Les », « L' »). */
export function sortKey(s: string): string {
  const base = s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[‘’‛ʼ`´]/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  // « Les Rita Mitsouko » → « rita mitsouko », « L'Impératrice » → « imperatrice », mais « Lady Gaga » reste « lady gaga ».
  return base.replace(/^(?:(?:the|les|le|la)\s+|l'\s*)/, '') || base;
}
