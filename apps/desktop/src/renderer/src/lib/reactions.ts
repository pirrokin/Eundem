/** Les 6 réactions du Salon (REACTIONS du paquet partagé) et leurs libellés (DESIGN §5.11, §10.2). */
import { REACTIONS } from '@eundem/shared';

export const REACTION_LABELS: Record<(typeof REACTIONS)[number], string> = {
  '🔥': 'Ça chauffe',
  '❤️': "J'adore",
  '😂': 'Trop drôle',
  '🕺': 'Ça danse',
  '👏': 'Bravo',
  '😴': 'Bof',
};

export const REACTION_LIST = REACTIONS.map((emoji) => ({ emoji, label: REACTION_LABELS[emoji] }));
