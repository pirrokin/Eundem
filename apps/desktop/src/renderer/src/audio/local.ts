/**
 * Instance du moteur pour l'écoute perso (Web Audio activé : analyseur exposé aux mods).
 * La file perso et les règles de lecture sont dans state/player.ts.
 */
import { AudioEngine } from './engine';

export const localEngine = new AudioEngine({ webAudio: true, label: 'Écoute perso' });
