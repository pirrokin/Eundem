/**
 * Panneau d'envoi `.eu-upload-tray` — PLACEHOLDER de la fondation, à remplacer par l'agent des réglages / envois.
 * Contrat : consomme `useUi().uploadRequest` (File[] déposés) et `uploadToSalon`, puis appelle `clearUploadRequest()`.
 * Envoi réel : `uploadFiles(files, { zoneId, onProgress })` (lib/api).
 */
import { useUi } from '../../state/ui';
import { count } from '../../lib/format';

export function UploadPanel() {
  const files = useUi((s) => s.uploadRequest);
  if (!files) return null;
  return (
    <div className="eu-upload-tray" role="status">
      <span>Envoi de {count(files.length, 'fichier', 'fichiers')}</span>
      <button type="button" className="eu-btn" data-variant="ghost" data-size="sm" onClick={() => useUi.getState().clearUploadRequest()}>
        <span className="eu-btn__label">Fermer</span>
      </button>
    </div>
  );
}
