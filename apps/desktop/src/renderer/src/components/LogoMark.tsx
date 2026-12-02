/**
 * Signe d'Eundem `.eu-mark` : l'image d'origine du logo (assets/logo.webp, détourée), jamais un redessin.
 *  - `static` : l'image telle quelle ;
 *  - `intro`  : construction. L'image est révélée par des masques : deux tracés épais suivent chacun un ruban et se
 *               dessinent (stroke-dashoffset), une lueur court en tête, un reflet balaie le signe, l'étoile jaillit ;
 *  - `loop`   : boucle continue pour les attentes (lueurs le long des rubans, reflet, respiration, étoile).
 * Animations : styles/components/logo.css. Repère du SVG : 0–1080, celui de l'image.
 * Les masques découpent l'image en trois calques (ruban du haut, ruban du bas, étoile) : la frontière entre les deux
 * rubans suit le bord du pli, là où celui du haut passe sur celui du bas.
 */
import { useId } from 'react';
import { cx } from '../lib/dom';
import logoUrl from '../assets/logo.webp';

/** Axe du ruban du haut : de son extrémité magenta (à droite), par le haut et la gauche, jusqu'à la langue centrale. */
const AXIS_A = 'M852 548 C872 380 760 244 540 244 C330 244 186 384 186 562 C186 664 244 722 332 716 C424 708 452 612 552 590';
/** Axe du ruban du bas : de sous le pli (à gauche), par le bas, jusqu'à son extrémité droite. */
const AXIS_B = 'M296 756 C318 882 420 922 546 922 C692 922 792 852 806 742';
/** Zone du ruban du bas : sous le bord du pli, puis par les vides entre les rubans jusqu'au bord droit. */
const REGION_B = 'M200 800 L243 771 C300 786 370 778 425 752 L520 745 L640 700 L720 640 L1080 640 L1080 1080 L150 1080 Z';
/**
 * Même zone, décalée de 3 unités vers le bas : c'est elle qu'on retire du calque du haut, qui déborde ainsi un peu
 * sur celui du bas le long du pli (pas de liseré entre deux bords lissés chacun de son côté).
 */
const REGION_B_INSET = 'M200 803 L243 774 C300 789 370 781 425 755 L520 748 L640 703 L720 643 L1080 643 L1080 1080 L150 1080 Z';
/** Étoile : son centre, et sa zone en losange (les quatre pointes, sans mordre sur le ruban voisin). */
const STAR = { cx: 920, cy: 188 };
const REGION_STAR = 'M920 58 L1048 188 L920 318 L792 188 Z';
const SPARK = 'M0 -30 C2 -8 8 -2 30 0 C8 2 2 8 0 30 C-2 8 -8 2 -30 0 C-8 -2 -2 -8 0 -30 Z';
/** Éclats projetés par l'étoile à son apparition : angle (degrés) et distance. */
const BURST = [
  [-150, 96],
  [-98, 118],
  [-38, 104],
  [22, 122],
  [78, 92],
  [140, 110],
] as const;

/** Identifiant du filtre qui teinte le signe à la couleur du thème (styles/components/logo.css). */
export const LOGO_TINT_ID = 'eu-logo-tint';

/**
 * Filtre « couleur du thème », monté une seule fois (App) : l'image garde ses volumes (luminance) mais prend la
 * teinte de `--eu-accent`. Corps = accent × luminance remontée ; reflets = parties les plus claires, en écran.
 * Un thème garde le logo d'origine avec `--eu-logo-filter: none`.
 */
export function LogoTintDefs() {
  return (
    <svg width="0" height="0" aria-hidden="true" focusable="false" style={{ position: 'absolute', overflow: 'hidden' }}>
      {/* Zone élargie : .eu-mark est en overflow visible (éclat et éclats de l'étoile débordent pendant l'intro) */}
      <filter id={LOGO_TINT_ID} x="-25%" y="-25%" width="150%" height="150%" colorInterpolationFilters="sRGB">
        <feColorMatrix in="SourceGraphic" type="matrix" values="0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0.2126 0.7152 0.0722 0 0  0 0 0 1 0" result="lum" />
        <feComponentTransfer in="lum" result="body">
          <feFuncR type="linear" slope="0.85" intercept="0.42" />
          <feFuncG type="linear" slope="0.85" intercept="0.42" />
          <feFuncB type="linear" slope="0.85" intercept="0.42" />
        </feComponentTransfer>
        <feComponentTransfer in="lum" result="hi">
          <feFuncR type="linear" slope="2.6" intercept="-1.75" />
          <feFuncG type="linear" slope="2.6" intercept="-1.75" />
          <feFuncB type="linear" slope="2.6" intercept="-1.75" />
        </feComponentTransfer>
        <feFlood style={{ floodColor: 'var(--eu-accent)' }} result="accent" />
        <feBlend in="accent" in2="body" mode="multiply" result="tinted" />
        <feBlend in="tinted" in2="hi" mode="screen" result="lit" />
        <feComposite in="lit" in2="SourceAlpha" operator="in" />
      </filter>
    </svg>
  );
}

export type LogoMarkMode = 'static' | 'intro' | 'loop';

export interface LogoMarkProps {
  size?: number;
  mode?: LogoMarkMode;
  className?: string;
  /** Nom accessible ; sans lui le signe est décoratif. */
  label?: string;
}

export function LogoMark({ size = 28, mode = 'static', className, label }: LogoMarkProps) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  if (mode === 'static') {
    return <img className={cx('eu-mark', className)} data-mode="static" src={logoUrl} width={size} height={size} alt={label ?? ''} aria-hidden={label ? undefined : true} draggable={false} />;
  }
  const id = (name: string) => `eu-mark-${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  const image = { href: logoUrl, x: 0, y: 0, width: 1080, height: 1080 };
  return (
    <svg className={cx('eu-mark', className)} data-mode={mode} width={size} height={size} viewBox="0 0 1080 1080" role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} focusable="false">
      <defs>
        <clipPath id={id('rb')}>
          <path d={REGION_B} />
        </clipPath>
        <clipPath id={id('ra')}>
          {/* Tout sauf la zone du ruban du bas et celle de l'étoile */}
          <path clipRule="evenodd" d={`M0 0 H1080 V1080 H0 Z ${REGION_B_INSET} ${REGION_STAR}`} />
        </clipPath>
        <clipPath id={id('rs')}>
          <path d={REGION_STAR} />
        </clipPath>
        {/* Silhouette blanche du logo : sert à contenir les lueurs et le reflet dans les rubans */}
        <filter id={id('white')} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feColorMatrix type="matrix" values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 1 0" />
        </filter>
        <filter id={id('glow')} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="16" />
        </filter>
        <mask id={id('ma')} maskUnits="userSpaceOnUse" x="0" y="0" width="1080" height="1080">
          <g clipPath={url('ra')}>
            <path className="eu-mark__draw eu-mark__draw--a" d={AXIS_A} pathLength={1} fill="none" stroke="#fff" strokeWidth="290" strokeLinecap="round" strokeLinejoin="round" />
          </g>
        </mask>
        <mask id={id('mb')} maskUnits="userSpaceOnUse" x="0" y="0" width="1080" height="1080">
          <g clipPath={url('rb')}>
            <path className="eu-mark__draw eu-mark__draw--b" d={AXIS_B} pathLength={1} fill="none" stroke="#fff" strokeWidth="270" strokeLinecap="round" />
          </g>
        </mask>
        <mask id={id('shape')} maskUnits="userSpaceOnUse" x="0" y="0" width="1080" height="1080">
          <image {...image} filter={url('white')} />
        </mask>
        <linearGradient id={id('sheen')} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.42" stopColor="#fff" stopOpacity="0.1" />
          <stop offset="0.5" stopColor="#fff" stopOpacity="0.85" />
          <stop offset="0.58" stopColor="#fff" stopOpacity="0.1" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>

      <g className="eu-mark__body">
        <image className="eu-mark__layer" {...image} mask={url('mb')} />
        <image className="eu-mark__layer" {...image} mask={url('ma')} />
        {/* Lumières : contenues dans la silhouette du logo */}
        <g mask={url('shape')}>
          <g clipPath={url('rb')}>
            <path className="eu-mark__comet eu-mark__comet--b" d={AXIS_B} pathLength={1} fill="none" stroke="#fff" strokeWidth="120" strokeLinecap="round" filter={url('glow')} />
          </g>
          <g clipPath={url('ra')}>
            <path className="eu-mark__comet eu-mark__comet--a" d={AXIS_A} pathLength={1} fill="none" stroke="#fff" strokeWidth="130" strokeLinecap="round" filter={url('glow')} />
          </g>
          <rect className="eu-mark__sheen" x="-420" y="-200" width="420" height="1480" fill={url('sheen')} />
        </g>
      </g>

      {/* Étoile : anneau d'éclat, éclats projetés, puis l'étoile elle-même */}
      <circle className="eu-mark__flash" cx={STAR.cx} cy={STAR.cy} r="64" fill="none" stroke="#b9b4ff" strokeWidth="8" />
      {mode === 'intro' &&
        BURST.map(([angle, distance], i) => (
          <g key={i} transform={`translate(${STAR.cx} ${STAR.cy}) rotate(${angle})`}>
            <circle className="eu-mark__burst" r={i % 2 ? 7 : 10} fill={i % 2 ? '#8fd8ff' : '#b79cff'} style={{ ['--_d' as string]: `${distance}px`, ['--_i' as string]: i }} />
          </g>
        ))}
      <g className="eu-mark__star">
        <image {...image} clipPath={url('rs')} />
      </g>
      {mode === 'loop' && (
        <>
          <g transform="translate(742 96) scale(0.9)">
            <path className="eu-mark__spark eu-mark__spark--1" d={SPARK} fill="#8fd8ff" />
          </g>
          <g transform="translate(1010 388) scale(1.15)">
            <path className="eu-mark__spark eu-mark__spark--2" d={SPARK} fill="#b79cff" />
          </g>
        </>
      )}
    </svg>
  );
}
