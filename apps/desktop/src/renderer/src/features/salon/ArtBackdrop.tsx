/**
 * Fond flouté d'une pochette pour les surcouches plein écran (plein écran, kiosque) : garde de luminance L ≤ .38
 * (calculée par le Worker du fond de la coque), dérive lente ; OLED : masqué par la feuille (pochette nette sur noir).
 */
import { useEffect, useState } from 'react';
import { blurredArtwork } from '../../theme/Backdrop';
import { GUARD_DARK } from '../../theme/color';

export function ArtBackdrop({ coverId, className }: { coverId: string | null | undefined; className: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!coverId) {
      setUrl(null);
      return;
    }
    void blurredArtwork(coverId, { blurPx: 80, guard: GUARD_DARK }).then((r) => {
      if (alive) setUrl(r?.url ?? null);
    });
    return () => {
      alive = false;
    };
  }, [coverId]);
  return (
    <div className={className} aria-hidden="true">
      {url && <img key={url} src={url} alt="" draggable={false} />}
    </div>
  );
}

/** Masque le chrome et le curseur après `ms` sans mouvement de souris (DESIGN §6.3, §6.14). */
export function useIdle(ms = 3000): boolean {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const wake = () => {
      setIdle(false);
      if (t) clearTimeout(t);
      t = setTimeout(() => setIdle(true), ms);
    };
    wake();
    window.addEventListener('pointermove', wake);
    window.addEventListener('pointerdown', wake);
    window.addEventListener('keydown', wake);
    return () => {
      if (t) clearTimeout(t);
      window.removeEventListener('pointermove', wake);
      window.removeEventListener('pointerdown', wake);
      window.removeEventListener('keydown', wake);
    };
  }, [ms]);
  return idle;
}
