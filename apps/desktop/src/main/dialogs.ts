/**
 * Boîtes de dialogue natives du processus principal. Elles sont hors de portée du renderer (et donc des scripts de
 * mods) : c'est là que passent les confirmations qui protègent l'utilisateur (installer une mise à jour, quitter le
 * PC qui joue le Salon…).
 */
import { dialog, type BrowserWindow, type MessageBoxOptions } from 'electron';

/**
 * Affiche une question et renvoie l'index du bouton choisi. La fenêtre ne sert de parent que si elle est affichée :
 * rattaché à une fenêtre cachée dans la zone de notification, le dialogue risquerait de rester invisible.
 */
export async function ask(win: BrowserWindow | null, options: MessageBoxOptions): Promise<number> {
  const parent = win && !win.isDestroyed() && win.isVisible() && !win.isMinimized() ? win : null;
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return response;
}
