import type { Migration } from '../database.js';
import { m001Core } from './001_core.js';
import { m002Library } from './002_library.js';
import { m003Session } from './003_session.js';
import { m004ProfileCustom } from './004_profile_custom.js';

/** Ajouter les migrations suivantes à la fin (versions 4, 5…), jamais modifier une migration publiée. */
export const MIGRATIONS: Migration[] = [m001Core, m002Library, m003Session, m004ProfileCustom];
