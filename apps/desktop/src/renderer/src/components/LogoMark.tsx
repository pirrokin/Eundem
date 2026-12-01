/**
 * Signe d'Eundem `.eu-mark` : deux rubans qui s'enroulent (un « e ») et une étoile. Dessin vectoriel fait de tracés
 * épais à bouts ronds, ce qui permet de l'animer tracé par tracé (styles/components/logo.css) :
 *  - `static` : le logo, immobile ;
 *  - `intro`  : construction (les rubans se tracent, une lueur court en tête, les reflets arrivent, l'étoile jaillit) ;
 *  - `loop`   : boucle continue (lueur qui parcourt les rubans, respiration, étoile qui tourne) pour les attentes.
 * Les identifiants des dégradés sont propres à chaque instance (plusieurs logos peuvent coexister dans la page).
 */
import { useId } from 'react';
import { cx } from '../lib/dom';

/** Ruban supérieur : de l'extrémité droite, par le haut, jusqu'à la langue centrale. */
export const MARK_PATH_A = 'M724 512 C724 366 612 282 472 282 C322 282 204 390 204 528 C204 606 250 662 320 656 C392 650 412 572 480 558';
/** Langue centrale (dernier tronçon du ruban supérieur), assombrie. */
export const MARK_PATH_T = 'M320 656 C392 650 412 572 480 558';
/** Ruban inférieur : de sous le pli, par le bas, jusqu'à l'extrémité droite. */
export const MARK_PATH_B = 'M300 690 C310 776 386 818 482 818 C592 818 672 768 692 682';
/** Reflet le long du bord intérieur du ruban supérieur. */
const MARK_PATH_HI = 'M270 520 C258 400 350 290 470 262 C520 250 570 246 610 250';
const MARK_PATH_HI_B = 'M540 862 C600 830 628 770 640 700';
/** Étoile à quatre branches (centre 775, 243). */
export const MARK_PATH_STAR = 'M775 155 C781 214 802 236 860 243 C802 250 781 272 775 331 C769 272 748 250 690 243 C748 236 769 214 775 155 Z';
const MARK_PATH_SPARK = 'M0 -30 C2 -8 8 -2 30 0 C8 2 2 8 0 30 C-2 8 -8 2 -30 0 C-8 -2 -2 -8 0 -30 Z';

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
  const id = (name: string) => `eu-mark-${uid}-${name}`;
  const url = (name: string) => `url(#${id(name)})`;
  const animated = mode !== 'static';
  // En dessous de 48 px, ombres et reflets flous ne se voient pas : on ne garde que les rubans et l'étoile.
  const detail = size >= 48;
  return (
    <svg
      className={cx('eu-mark', className)}
      data-mode={mode}
      width={size}
      height={size}
      viewBox="110 130 780 780"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <defs>
        <radialGradient id={id('a')} cx="250" cy="340" r="540" gradientUnits="userSpaceOnUse" gradientTransform="translate(250 340) scale(1 1.667) translate(-250 -340)">
          <stop offset="0" stopColor="#40eaff" />
          <stop offset="0.2" stopColor="#38c4fa" />
          <stop offset="0.46" stopColor="#3d74ee" />
          <stop offset="0.66" stopColor="#5a4be6" />
          <stop offset="0.82" stopColor="#7c40d8" />
          <stop offset="0.93" stopColor="#b53ab6" />
          <stop offset="1" stopColor="#cf3aa4" />
        </radialGradient>
        <linearGradient id={id('t')} x1="300" y1="660" x2="490" y2="556" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2c58d8" stopOpacity="0" />
          <stop offset="0.5" stopColor="#2c4ccc" stopOpacity="0.9" />
          <stop offset="1" stopColor="#3038b2" />
        </linearGradient>
        <linearGradient id={id('b')} x1="290" y1="700" x2="720" y2="700" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#2a45c4" />
          <stop offset="0.3" stopColor="#2f6fe6" />
          <stop offset="0.55" stopColor="#3a94f4" />
          <stop offset="0.78" stopColor="#5a6cee" />
          <stop offset="1" stopColor="#7d48ea" />
        </linearGradient>
        <linearGradient id={id('blow')} x1="0" y1="700" x2="0" y2="890" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#48d8ff" stopOpacity="0" />
          <stop offset="1" stopColor="#48d8ff" stopOpacity="0.75" />
        </linearGradient>
        <linearGradient id={id('star')} x1="700" y1="160" x2="850" y2="330" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#6a78f6" />
          <stop offset="1" stopColor="#8a5cf0" />
        </linearGradient>
        <linearGradient id={id('hi')} x1="250" y1="480" x2="600" y2="230" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#fff" stopOpacity="0" />
          <stop offset="0.35" stopColor="#fff" stopOpacity="1" />
          <stop offset="0.75" stopColor="#fff" stopOpacity="0.55" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id('hib')} x1="520" y1="850" x2="640" y2="690" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#ffd0ff" stopOpacity="0" />
          <stop offset="0.5" stopColor="#f0b8ff" stopOpacity="0.7" />
          <stop offset="1" stopColor="#f0b8ff" stopOpacity="0" />
        </linearGradient>
        <filter id={id('soft')} x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <filter id={id('wide')} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="22" />
        </filter>
        <filter id={id('comet')} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="12" />
        </filter>
        <mask id={id('mb')} maskUnits="userSpaceOnUse" x="110" y="130" width="780" height="780">
          <path d={MARK_PATH_B} fill="none" stroke="#fff" strokeWidth="128" strokeLinecap="round" />
        </mask>
        <mask id={id('ma')} maskUnits="userSpaceOnUse" x="110" y="130" width="780" height="780">
          <path d={MARK_PATH_A} fill="none" stroke="#fff" strokeWidth="134" strokeLinecap="round" strokeLinejoin="round" />
        </mask>
      </defs>

      <g className="eu-mark__body">
        {/* Ruban inférieur */}
        <path className="eu-mark__ribbon eu-mark__b" d={MARK_PATH_B} pathLength={1} fill="none" stroke={url('b')} strokeWidth="128" strokeLinecap="round" />
        {detail && (
          <g className="eu-mark__shade" mask={url('mb')}>
            <rect x="200" y="690" width="600" height="220" fill={url('blow')} />
            <ellipse cx="330" cy="668" rx="160" ry="60" fill="#161a80" opacity="0.6" filter={url('wide')} />
            <path d={MARK_PATH_HI_B} fill="none" stroke={url('hib')} strokeWidth="7" strokeLinecap="round" filter={url('soft')} />
          </g>
        )}
        {animated && (
          <g mask={url('mb')}>
            <path className="eu-mark__comet eu-mark__comet--b" d={MARK_PATH_B} pathLength={1} fill="none" stroke="#fff" strokeWidth="64" strokeLinecap="round" filter={url('comet')} />
          </g>
        )}

        {/* Ruban supérieur et langue */}
        <path className="eu-mark__ribbon eu-mark__a" d={MARK_PATH_A} pathLength={1} fill="none" stroke={url('a')} strokeWidth="134" strokeLinecap="round" strokeLinejoin="round" />
        <path className="eu-mark__t" d={MARK_PATH_T} fill="none" stroke={url('t')} strokeWidth="134" strokeLinecap="round" />
        {detail && (
          <g className="eu-mark__gloss">
            <path d={MARK_PATH_HI} fill="none" stroke={url('hi')} strokeWidth="16" strokeLinecap="round" filter={url('wide')} />
            <path className="eu-mark__hi" d={MARK_PATH_HI} pathLength={1} fill="none" stroke={url('hi')} strokeWidth="7" strokeLinecap="round" filter={url('soft')} />
          </g>
        )}
        {animated && (
          <g mask={url('ma')}>
            <path className="eu-mark__comet eu-mark__comet--a" d={MARK_PATH_A} pathLength={1} fill="none" stroke="#fff" strokeWidth="68" strokeLinecap="round" filter={url('comet')} />
          </g>
        )}
      </g>

      {/* Étoile, éclat, et petites étincelles (boucle) */}
      {animated && <circle className="eu-mark__flash" cx="775" cy="243" r="46" fill="none" stroke="#b9b4ff" strokeWidth="6" />}
      <path className="eu-mark__star" d={MARK_PATH_STAR} fill={url('star')} />
      {mode === 'loop' && (
        <>
          <g transform="translate(652 176) scale(0.62)">
            <path className="eu-mark__spark eu-mark__spark--1" d={MARK_PATH_SPARK} fill="#8fd8ff" />
          </g>
          <g transform="translate(846 396) scale(0.8)">
            <path className="eu-mark__spark eu-mark__spark--2" d={MARK_PATH_SPARK} fill="#b79cff" />
          </g>
        </>
      )}
    </svg>
  );
}
