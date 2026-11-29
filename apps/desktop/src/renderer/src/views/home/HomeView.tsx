/** Vue « Accueil » — PLACEHOLDER de la fondation, à remplacer par l'agent des vues bibliothèque. */
import { PageHeader } from '../../components/Hero';

export function HomeView() {
  return (
    <div className="eu-page" data-route="home">
      <PageHeader title="Accueil" />
    </div>
  );
}
