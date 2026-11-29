/** Vue « Réglages » — PLACEHOLDER de la fondation, à remplacer par l'agent des vues réglages. */
import { PageHeader } from '../../components/Hero';

export function SettingsView() {
  return (
    <div className="eu-page" data-route="settings">
      <PageHeader title="Réglages" />
    </div>
  );
}
