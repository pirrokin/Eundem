/**
 * Horloge latérale — exemple de mod à script pour Eundem (appli Windows uniquement).
 *
 * Un script de mod est un module ES : il exporte par défaut une fonction qui reçoit l'API `EundemModAPI`
 * (voir docs/MODDING.md) et peut renvoyer une fonction de nettoyage, appelée à la désactivation ou au rechargement à
 * chaud. Tout ce que le mod enregistre via l'API (éléments de barre latérale, styles, abonnements) est de toute façon
 * retiré automatiquement ; seuls les minuteurs et éléments DOM créés à la main doivent être nettoyés ici.
 *
 * @param {import('@eundem/shared').EundemModAPI} api
 */
export default function horlogeLaterale(api) {
  const heure = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const jour = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });

  // Préférence mémorisée par mod (api.storage) : afficher ou non les secondes.
  const avecSecondes = api.storage.get('secondes') === true;
  const heureSecondes = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  let retirer = null;

  function afficher() {
    const maintenant = new Date();
    // Un même `id` remplace l'élément existant : pas de doublon à chaque minute.
    retirer = api.ui.addSidebarItem({
      id: 'horloge',
      label: (avecSecondes ? heureSecondes : heure).format(maintenant),
      icon: 'timer',
      onClick: () => {
        const texte = jour.format(new Date());
        api.ui.toast(`Nous sommes ${texte}.`, 'info');
      },
    });
  }

  // Mise à jour calée sur la seconde ou la minute suivante (pas de dérive).
  const pas = avecSecondes ? 1000 : 60_000;
  let minuteur = 0;
  function planifier() {
    minuteur = setTimeout(() => {
      afficher();
      planifier();
    }, pas - (Date.now() % pas) + 20);
  }

  afficher();
  planifier();

  return () => {
    clearTimeout(minuteur);
    retirer?.();
  };
}
