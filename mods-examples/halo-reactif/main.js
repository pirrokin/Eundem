/**
 * Halo réactif — exemple de mod à script : lit l'analyseur Web Audio de la lecture perso (api.audio.getAnalyser) et
 * fait pulser un halo de la couleur d'accent sur les basses.
 *
 * - En contexte Salon, le son ne passe pas par ce PC : l'analyseur vaut null et le halo s'éteint.
 * - Rien ne joue (pause, Salon) ou fenêtre masquée (réduite, zone de notification) : la boucle s'arrête pour ne rien
 *   consommer, et repart sur l'événement playstate ou visibilitychange.
 * - Le calque et la boucle sont créés à la main : la fonction renvoyée les retire (désactivation, rechargement à chaud).
 *
 * @param {import('@eundem/shared').EundemModAPI} api
 */
export default function haloReactif(api) {
  const calque = document.createElement('div');
  calque.className = 'halo-reactif';
  calque.dataset.idle = '';
  calque.setAttribute('aria-hidden', 'true');
  document.body.append(calque);

  let analyseur = null;
  let donnees = null;
  let lisse = 0;
  const initial = api.player.getState();
  let joue = initial.playing && initial.context === 'local';
  let image = 0;

  function fenetreMasquee() {
    return document.visibilityState === 'hidden' || document.documentElement.dataset.window === 'hidden';
  }

  function boucle() {
    image = 0;
    if (fenetreMasquee()) return; // relancée par l'événement visibilitychange
    if (!joue) {
      // Pause, Salon : on éteint et on s'arrête ; l'événement playstate relancera la boucle.
      calque.dataset.idle = '';
      lisse = 0;
      return;
    }
    analyseur = api.audio.getAnalyser();
    if (!analyseur) {
      // Lecture perso qui démarre : le graphe Web Audio arrive dans quelques images.
      calque.dataset.idle = '';
      image = requestAnimationFrame(boucle);
      return;
    }
    if (!donnees || donnees.length !== analyseur.frequencyBinCount) donnees = new Uint8Array(analyseur.frequencyBinCount);
    analyseur.getByteFrequencyData(donnees);
    // Énergie des basses : les ~8 % premières cases (≈ 20–250 Hz avec fftSize 2048 à 44,1 kHz).
    const n = Math.max(4, Math.floor(donnees.length * 0.08));
    let somme = 0;
    for (let i = 0; i < n; i++) somme += donnees[i];
    const energie = Math.min(1, somme / n / 200);
    // Attaque rapide, relâche lente : un pouls lisible plutôt qu'un scintillement.
    lisse = energie > lisse ? lisse + (energie - lisse) * 0.5 : lisse + (energie - lisse) * 0.08;
    delete calque.dataset.idle;
    calque.style.setProperty('--halo', lisse.toFixed(3));
    image = requestAnimationFrame(boucle);
  }

  const relancer = () => {
    if (!image && !fenetreMasquee()) image = requestAnimationFrame(boucle);
  };
  document.addEventListener('visibilitychange', relancer);
  const observateur = new MutationObserver(relancer);
  observateur.observe(document.documentElement, { attributes: true, attributeFilter: ['data-window'] });

  // Abonnements de l'API : retirés automatiquement à la désactivation.
  api.on('playstate', (etat) => {
    joue = etat.playing && etat.context === 'local';
    if (joue) relancer();
  });
  api.on('themechange', () => {
    // Les couleurs viennent des variables CSS (--eu-accent) : rien à recalculer, mais on repart d'un halo neutre.
    lisse = 0;
  });

  relancer();

  return () => {
    cancelAnimationFrame(image);
    document.removeEventListener('visibilitychange', relancer);
    observateur.disconnect();
    calque.remove();
  };
}
