import type { Migration } from '../database.js';

/** Tables éventuelles du module session (sorties connues, etc.). L'état du Salon peut aussi vivre dans `kv`. */
export const m003Session: Migration = {
  version: 3,
  name: 'session',
  up() {
    // À implémenter par le module session si nécessaire.
  },
};
