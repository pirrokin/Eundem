/** Éléments communs des vues bibliothèque : introuvable / erreur, en-tête de liste, saut dans une grille virtualisée. */
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { CircleAlert, SearchX } from 'lucide-react';
import { Banner, EmptyState } from '../../components';
import { errorMessage, isApiError } from '../../lib/errors';

/** Entité introuvable (404) ou erreur de chargement, avec retour. */
export function NotFound({ route, error, what }: { route: string; error: unknown; what: string }) {
  const navigate = useNavigate();
  const missing = isApiError(error) && error.status === 404;
  return (
    <div className="eu-page" data-route={route}>
      <EmptyState
        icon={missing ? SearchX : CircleAlert}
        title={missing ? `${what} n'existe plus` : 'Chargement impossible'}
        text={missing ? 'Il a peut-être été retiré de la bibliothèque.' : errorMessage(error)}
        action={{ label: 'Retour', onClick: () => navigate(-1), variant: 'glass' }}
      />
    </div>
  );
}

/** Erreur de chargement dans une vue de liste. */
export function LoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return <EmptyState icon={CircleAlert} title="Chargement impossible" text={errorMessage(error)} action={{ label: 'Réessayer', onClick: onRetry, variant: 'glass' }} />;
}

/** Liste partielle : une page suivante n'a pas pu être chargée (serveur injoignable). */
export function IncompleteBanner({ onRetry }: { onRetry: () => void }) {
  return (
    <Banner kind="warning" className="eu-lib-incomplete" action={{ label: 'Réessayer', onClick: onRetry }}>
      Chargement incomplet : une partie de la bibliothèque n'a pas pu être chargée.
    </Banner>
  );
}

/**
 * Fait défiler la vue jusqu'à l'élément `index` d'une grille virtualisée `.eu-grid[data-virtual]` (CardGrid) puis
 * focalise la carte nommée `title` : nombre de colonnes lu sur la grille, hauteur de rangée déduite de sa hauteur.
 */
export function scrollGridTo(grid: HTMLElement | null | undefined, index: number, total: number, title?: string): void {
  if (!grid) return;
  const scroller = grid.closest<HTMLElement>('.eu-main');
  if (!scroller) return;
  const cols = Number(getComputedStyle(grid).getPropertyValue('--eu-grid-cols')) || 1;
  const rows = Math.max(1, Math.ceil(total / cols));
  const rowH = grid.getBoundingClientRect().height / rows;
  const row = Math.floor(index / cols);
  const top = grid.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop + row * rowH;
  const offset = parseFloat(getComputedStyle(scroller).paddingTop) || 0;
  scroller.scrollTo({ top: Math.max(0, top - offset - 8) });
  if (title !== undefined) focusSoon(grid, '.eu-card', title);
}

/** Focalise (dès qu'il est rendu) l'élément `selector` dont l'aria-label vaut `label`. */
export function focusSoon(root: HTMLElement, selector: string, label: string, tries = 8): void {
  requestAnimationFrame(() => {
    const el = Array.from(root.querySelectorAll<HTMLElement>(selector)).find((c) => c.getAttribute('aria-label') === label);
    if (el) el.focus({ preventScroll: true });
    else if (tries > 0) focusSoon(root, selector, label, tries - 1);
  });
}

/** Ligne d'en-tête d'une liste maison (vue liste des albums). */
export function ListHeader({ children }: { children: ReactNode }) {
  return (
    <div className="eu-lib-list__header" role="row">
      {children}
    </div>
  );
}
