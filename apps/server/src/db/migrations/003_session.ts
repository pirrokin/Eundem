import type { Migration } from '../database.js';

/**
 * Module session : aucune table dédiée. Tout vit dans `kv` :
 *  - kv['session.state'] : état du Salon (file, morceau en cours, position, réglages, sortie) — reprise en pause ;
 *  - kv['outputs.cast']  : enceintes Chromecast connues (identifiant, nom, adresse, port, modèle).
 */
export const m003Session: Migration = {
  version: 3,
  name: 'session',
  up() {
    // Rien à créer (voir ci-dessus).
  },
};
