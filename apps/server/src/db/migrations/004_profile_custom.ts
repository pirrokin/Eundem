import type { Migration } from '../database.js';

/** Profils personnalisables : photo (pochette du magasin d'images, `covers.id`) et petite phrase de statut. */
export const m004ProfileCustom: Migration = {
  version: 4,
  name: 'profile-custom',
  up(db) {
    db.exec('ALTER TABLE profiles ADD COLUMN avatar_id TEXT');
    db.exec('ALTER TABLE profiles ADD COLUMN tagline TEXT');
  },
};
