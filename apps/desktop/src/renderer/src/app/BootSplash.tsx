/**
 * Écran de démarrage `.eu-splash` : le logo se construit (LogoMark en mode « intro »), le nom arrive lettre par
 * lettre, puis l'écran s'efface sur l'appli déjà chargée derrière. Un clic ou une touche le passe.
 * Pas d'écran : appli lancée cachée (démarrage avec Windows), visite de captures, ou rechargement de la version web
 * dans la même session du navigateur.
 */
import { useEffect, useState } from 'react';
import { LogoMark } from '../components/LogoMark';
import { prefersReducedMotionNow } from '../lib/dom';
import { bridge, launchArgs } from '../lib/env';

/** Durées alignées sur styles/components/logo.css (tenue puis sortie de 460 ms). */
const HOLD_MS = 2650;
const HOLD_REDUCED_MS = 900;
const OUT_MS = 460;
const SKIP_OUT_MS = 320;
const SEEN_KEY = 'eundem.splash.seen';

function shouldShow(): boolean {
  if (launchArgs.startedHidden || launchArgs.screenshotTour) return false;
  if (bridge) return true;
  try {
    if (sessionStorage.getItem(SEEN_KEY)) return false;
    sessionStorage.setItem(SEEN_KEY, '1');
  } catch {
    /* stockage indisponible : on montre l'écran */
  }
  return true;
}

export function BootSplash() {
  const [phase, setPhase] = useState<'shown' | 'leaving' | 'gone'>(() => (shouldShow() ? 'shown' : 'gone'));

  useEffect(() => {
    if (phase !== 'shown') return;
    // Même source que le CSS (attribut data-motion : réglage de l'appli, puis préférence du système).
    const hold = prefersReducedMotionNow() ? HOLD_REDUCED_MS : HOLD_MS;
    const done = setTimeout(() => setPhase('gone'), hold + OUT_MS + 40);
    return () => clearTimeout(done);
  }, [phase]);

  // Tant que l'écran est là, clavier et souris ne s'adressent qu'à lui : le geste qui le passe ne doit pas aussi
  // lancer la lecture, changer de vue ou cliquer dans l'appli cachée derrière (écoute en capture, avant tout le monde).
  useEffect(() => {
    if (phase === 'gone') return;
    const swallow = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const skip = (e: Event) => {
      swallow(e);
      setPhase((cur) => (cur === 'shown' ? 'leaving' : cur));
    };
    const opts = { capture: true };
    window.addEventListener('keydown', skip, opts);
    window.addEventListener('pointerdown', skip, opts);
    for (const type of ['keyup', 'keypress', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'wheel'] as const) {
      window.addEventListener(type, swallow, { capture: true, passive: false });
    }
    return () => {
      window.removeEventListener('keydown', skip, opts);
      window.removeEventListener('pointerdown', skip, opts);
      for (const type of ['keyup', 'keypress', 'mousedown', 'mouseup', 'click', 'auxclick', 'contextmenu', 'wheel'] as const) {
        window.removeEventListener(type, swallow, { capture: true });
      }
    };
  }, [phase === 'gone']);

  useEffect(() => {
    if (phase !== 'leaving') return;
    const t = setTimeout(() => setPhase('gone'), SKIP_OUT_MS + 20);
    return () => clearTimeout(t);
  }, [phase]);

  if (phase === 'gone') return null;
  return (
    <div className="eu-splash" data-leaving={phase === 'leaving' || undefined} aria-hidden="true">
      <span className="eu-splash__halo" />
      <LogoMark className="eu-splash__mark" size={176} mode="intro" />
      <p className="eu-splash__name">
        {'Eundem'.split('').map((letter, i) => (
          <span key={i} style={{ ['--_i' as string]: i }}>
            {letter}
          </span>
        ))}
      </p>
    </div>
  );
}
