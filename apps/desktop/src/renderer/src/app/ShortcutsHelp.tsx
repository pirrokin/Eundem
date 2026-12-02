/** Aide des raccourcis (F1 ou ?) : tableau de DESIGN §8.3 en lecture seule. */
import { Dialog } from '../components/Dialog';
import { useUi } from '../state/ui';

export const SHORTCUTS: ReadonlyArray<[string, string]> = [
  ['Lecture / Pause (contexte actif)', 'Espace'],
  ['Action par défaut (Lire / Ajouter au Salon)', 'Entrée'],
  ['Lire (dans le Salon : tout de suite pour tout le monde)', 'Double-clic'],
  ['Lire ensuite (dans le contexte actif)', 'Maj+Entrée'],
  ['Lire en dernier', 'Alt+Entrée'],
  ['Lire maintenant (confirmation en Salon)', 'Ctrl+Entrée'],
  ['Ajouter à la file du Salon (tout contexte)', 'Ctrl+Maj+Entrée'],
  ['Suivant (en Salon : voter) / Précédent', 'Ctrl+→ / Ctrl+←'],
  ['Avancer / Reculer de 10 s', 'Maj+→ / Maj+←'],
  ['Volume ±5 %', 'Ctrl+↑ / Ctrl+↓'],
  ['Couper le son', 'Ctrl+M'],
  ['Aléatoire / Répéter (cycle)', 'Ctrl+S / Ctrl+R'],
  ['Ajouter aux favoris / Retirer', 'Ctrl+D'],
  ['Infos du morceau', 'Ctrl+I'],
  ['Retirer (file, playlist)', 'Suppr'],
  ['Tout sélectionner', 'Ctrl+A'],
  ['Réagir 1 à 6 (vue Salon, plein écran en Salon)', '1 … 6'],
  ['Recharger les mods', 'Ctrl+Maj+R'],
  ['Menu contextuel', 'Maj+F10, touche Menu'],
  ['Rechercher partout', 'Ctrl+K'],
  ['Filtrer la vue (album, playlist, morceaux)', 'Ctrl+F'],
  ['Aller au morceau en cours', 'Ctrl+L'],
  ['Plein écran + paroles', 'Ctrl+Maj+L'],
  ['Plein écran système', 'F11'],
  ['Panneau À suivre / Historique', 'Ctrl+U / Ctrl+H'],
  ['Basculer Perso ↔ Salon', 'Ctrl+Maj+S'],
  ['Écouter sur… (sélecteur de sortie)', 'Ctrl+Maj+O'],
  ['Vues : Accueil, Salon, Ajouts récents, Artistes, Albums, Morceaux, Favoris, Playlists', 'Ctrl+1 … Ctrl+8'],
  ['Retour / Avancer', 'Alt+← / Alt+→, boutons souris 4 / 5'],
  ['Réglages', 'Ctrl+,'],
  ['Nouvelle playlist', 'Ctrl+N'],
  ['Renommer', 'F2'],
  ['Annuler la dernière action', 'Ctrl+Z'],
  ["Déplacer l'élément", 'Alt+↑ / Alt+↓'],
  ['Décalage des paroles −/+ 0,1 s (plein écran)', '− / +'],
  ['Aide des raccourcis', 'F1 (ou ?)'],
  ['Région suivante (barre latérale, vue, panneau, lecteur)', 'F6'],
  ['Fermer menu, panneau, plein écran, kiosque', 'Échap'],
  ['Mode sans échec (mods)', 'Maj maintenue au lancement'],
];

export function ShortcutsHelp() {
  const open = useUi((s) => s.shortcutsHelp);
  if (!open) return null;
  return (
    <Dialog title="Raccourcis clavier" size="lg" onCancel={() => useUi.getState().setShortcutsHelp(false)}>
      <table className="eu-shortcuts">
        <tbody>
          {SHORTCUTS.map(([label, keys]) => (
            <tr key={label}>
              <td>{label}</td>
              <td>
                <kbd className="eu-kbd">{keys}</kbd>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Dialog>
  );
}
