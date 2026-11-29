/** Choix proposés pour les profils (DESIGN §5.13, §6.15) : 12 couleurs, grille d'emojis 8×6. */

export const PROFILE_COLORS = [
  '#ff6b6b',
  '#ff9f43',
  '#feca57',
  '#1dd1a1',
  '#10ac84',
  '#48dbfb',
  '#2e86de',
  '#5f27cd',
  '#a29bfe',
  '#ff7eb6',
  '#c8d6e5',
  '#8395a7',
] as const;

export const PROFILE_EMOJIS = [
  '😀', '😎', '🤓', '🥳', '😺', '🐶', '🦊', '🐼',
  '🐨', '🦁', '🐯', '🐸', '🐵', '🐧', '🦉', '🦄',
  '🐙', '🦋', '🐢', '🐬', '🌵', '🌻', '🍄', '🌈',
  '⭐', '🔥', '⚡', '❄️', '🌙', '☀️', '🍕', '🍩',
  '🍓', '🥑', '🎸', '🎧', '🎹', '🥁', '🎤', '🎷',
  '⚽', '🏀', '🎮', '🚀', '🛹', '🎨', '📚', '👑',
] as const;

/** Couleur suivante non utilisée (repli : au hasard). */
export function suggestColor(used: ReadonlyArray<string>): string {
  const free = PROFILE_COLORS.filter((c) => !used.includes(c));
  const pool = free.length ? free : PROFILE_COLORS;
  return pool[Math.floor(Math.random() * pool.length)]!;
}

export const PIN_PATTERN = /^\d{4,8}$/;
