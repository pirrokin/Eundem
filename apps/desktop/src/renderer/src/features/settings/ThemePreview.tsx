/**
 * Aperçu de thème `.eu-theme-preview` : une maquette de l'appli (barre latérale, titre, pochettes, boutons, barre de
 * lecture) dessinée en CSS par-dessus le fond choisi — l'image envoyée, un fond façon pochette floue ou un noir uni.
 * Les couleurs passées en propriétés remplacent celles du thème actif à l'intérieur de l'aperçu seulement ; sans
 * propriété, l'aperçu reprend ce qui est appliqué (variables `--eu-*` héritées).
 */
import type { CSSProperties } from 'react';
import { contrastRatio, readableOn } from '../../theme/color';

export interface ThemePreviewProps {
  /** Fond : image (URL data:/https:), façon pochette floue, ou uni. */
  background: 'image' | 'artwork' | 'solid';
  image?: string | null;
  /** Couleur principale (#rrggbb) ; absente = celle du thème actif. */
  accent?: string | null;
  /** Couleur du Salon ; absente = celle du thème actif. */
  salon?: string | null;
  /** Couleur des boutons principaux ; absente = celle du thème actif. */
  buttons?: string | null;
  /** Une seule couleur : le Salon et les boutons suivent la couleur principale. */
  single?: boolean;
  /** Part de transparence de la fenêtre (0–0,4) : le fond s'éclaircit pour l'évoquer. */
  windowAlpha?: number;
  label?: string;
}

const HEX = /^#[0-9a-f]{6}$/i;

export function ThemePreview({ background, image, accent, salon, buttons, single, windowAlpha = 0, label = 'Aperçu du thème' }: ThemePreviewProps) {
  const vars: Record<string, string> = {};
  if (accent && HEX.test(accent)) {
    vars['--eu-accent'] = accent;
    // Même règle qu'à la création : un accent trop sombre ne sert pas de couleur de texte.
    vars['--eu-accent-text'] = contrastRatio(accent, '#050506') >= 4.5 ? accent : '#f4f3ef';
    vars['--eu-accent-contrast'] = readableOn(accent);
  }
  if (single) {
    vars['--eu-salon'] = 'var(--eu-accent)';
    vars['--eu-salon-contrast'] = 'var(--eu-accent-contrast)';
  } else if (salon && HEX.test(salon)) {
    vars['--eu-salon'] = salon;
    vars['--eu-salon-contrast'] = readableOn(salon);
  }
  if (buttons && HEX.test(buttons)) {
    vars['--eu-btn-primary-bg'] = buttons;
    vars['--eu-btn-primary-fg'] = readableOn(buttons);
  } else if (single) {
    vars['--eu-btn-primary-bg'] = 'var(--eu-accent)';
    vars['--eu-btn-primary-fg'] = 'var(--eu-accent-contrast)';
  }
  vars['--_alpha'] = String(Math.min(0.4, Math.max(0, windowAlpha)));
  const showImage = background === 'image' && !!image && !/["\\]/.test(image);
  return (
    <div className="eu-theme-preview" data-background={showImage ? 'image' : background === 'image' ? 'solid' : background} role="img" aria-label={label} style={vars as CSSProperties}>
      <span className="eu-theme-preview__bg" style={showImage ? { backgroundImage: `url("${image}")` } : undefined} />
      <span className="eu-theme-preview__scrim" />
      <span className="eu-theme-preview__sidebar">
        <b>Eundem</b>
        <i data-active="true">Accueil</i>
        <i>Salon</i>
        <em>Rejoindre le Salon</em>
        <i>Albums</i>
        <i>Morceaux</i>
      </span>
      <span className="eu-theme-preview__main">
        <strong>Bonsoir</strong>
        <span className="eu-theme-preview__tiles">
          <i />
          <i />
          <i />
          <i />
        </span>
        <span className="eu-theme-preview__actions">
          <u data-kind="primary">Lire</u>
          <u>Aléatoire</u>
          <a>Tout afficher</a>
        </span>
      </span>
      <span className="eu-theme-preview__player">
        <i />
        <span>
          <b>Titre du morceau</b>
          <small>Artiste</small>
        </span>
        <s />
      </span>
    </div>
  );
}
