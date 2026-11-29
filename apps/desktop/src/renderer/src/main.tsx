/**
 * Point d'entrée du renderer (Electron et version web).
 * Ordre : feuilles de style (couches eu.*), réglages chargés en mémoire, thème appliqué tôt (pas de flash), services,
 * puis rendu de l'appli.
 */
import './styles/index.css';
import { createRoot } from 'react-dom/client';
import { initSettings } from './lib/storage';

async function start(): Promise<void> {
  await initSettings();
  // Les stores lisent les réglages à leur création : ils ne sont importés qu'après initSettings().
  const [{ applyEarlyTheme }, { startServices }, { App }] = await Promise.all([
    import('./theme/apply'),
    import('./app/lifecycle'),
    import('./app/App'),
  ]);
  applyEarlyTheme();
  startServices();
  createRoot(document.getElementById('root')!).render(<App />);
}

void start();
