/**
 * Pochettes : `.eu-cover` (image servie à la bonne taille, fondu 150 ms, couleur `colors.dark` en attendant),
 * `.eu-cover-mosaic` (2×2 des 4 premières pochettes) et `.eu-cover-generated[data-kind]` (100 % CSS).
 */
import { useState, type CSSProperties } from 'react';
import { Clock, Heart, ListMusic, Speaker, type LucideIcon } from 'lucide-react';
import type { CoverColors } from '@eundem/shared';
import { coverSizeFor, coverUrl } from '../lib/api';
import { cx } from '../lib/dom';

export type CoverRadius = 'card' | 'hero' | 'sm' | 'xs' | 'round' | 'none';

export interface CoverProps {
  coverId: string | null | undefined;
  colors?: CoverColors | null;
  /** Taille d'affichage en px CSS (choisit la taille servie 96/300/600/1200). */
  size: number;
  alt?: string;
  radius?: CoverRadius;
  /** Pas de chargement paresseux (pochette héros, plein écran). */
  eager?: boolean;
  className?: string;
  style?: CSSProperties;
  /** Nom de View Transition (carte → héros). */
  transitionName?: string;
}

export function Cover({ coverId, colors, size, alt = '', radius = 'card', eager, className, style, transitionName }: CoverProps) {
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const src = coverId ? coverUrl(coverId, coverSizeFor(size)) : null;
  const showImg = src && failed !== src;
  return (
    <div
      className={cx('eu-cover', className)}
      data-radius={radius}
      data-loaded={src !== null && loaded === src ? true : undefined}
      style={{
        ...style,
        ...(colors ? { ['--eu-cover-bg' as string]: colors.dark } : {}),
        ...(transitionName ? { viewTransitionName: transitionName } : {}),
      }}
    >
      {showImg ? (
        <img
          src={src}
          alt={alt}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(src)}
          onError={() => setFailed(src)}
        />
      ) : (
        <ListMusic className="eu-cover__placeholder" aria-hidden="true" strokeWidth={1.5} />
      )}
    </div>
  );
}

export interface CoverMosaicProps {
  coverIds: ReadonlyArray<string>;
  size: number;
  alt?: string;
  radius?: CoverRadius;
  className?: string;
}

/** Mosaïque de playlist : 4 pochettes en 2×2 (séparées par 1 px de --eu-bg), sinon la première, sinon générée. */
export function CoverMosaic({ coverIds, size, alt = '', radius = 'card', className }: CoverMosaicProps) {
  if (coverIds.length === 0) return <GeneratedCover kind="playlist" radius={radius} className={className} />;
  if (coverIds.length < 4) return <Cover coverId={coverIds[0]} size={size} alt={alt} radius={radius} className={className} />;
  return (
    <div className={cx('eu-cover-mosaic', className)} data-radius={radius} role="img" aria-label={alt || undefined}>
      {coverIds.slice(0, 4).map((id) => (
        <Cover key={id} coverId={id} size={size / 2} radius="none" />
      ))}
    </div>
  );
}

const GLYPHS: Record<GeneratedCoverKind, LucideIcon> = {
  favorites: Heart,
  recent: Clock,
  salon: Speaker,
  empty: ListMusic,
  playlist: ListMusic,
};

export type GeneratedCoverKind = 'favorites' | 'recent' | 'salon' | 'empty' | 'playlist';

export function GeneratedCover({ kind, radius = 'card', className }: { kind: GeneratedCoverKind; radius?: CoverRadius; className?: string }) {
  const Glyph = GLYPHS[kind];
  return (
    <div className={cx('eu-cover-generated', className)} data-kind={kind} data-radius={radius} aria-hidden="true">
      <Glyph className="eu-cover-generated__glyph" strokeWidth={1.75} fill={kind === 'favorites' ? 'currentColor' : 'none'} />
    </div>
  );
}
