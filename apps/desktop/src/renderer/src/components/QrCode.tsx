/**
 * QR code en SVG (`.eu-invite-qr`), dessiné à partir de la matrice de la bibliothèque qrcode (aucun innerHTML).
 */
import { useMemo } from 'react';
import QRCode from 'qrcode';
import { cx } from '../lib/dom';

export interface QrCodeProps {
  value: string;
  /** Taille en px CSS. */
  size?: number;
  label?: string;
  className?: string;
}

export function QrCode({ value, size = 180, label, className }: QrCodeProps) {
  const path = useMemo(() => {
    try {
      const qr = QRCode.create(value, { errorCorrectionLevel: 'M' });
      const n = qr.modules.size;
      const data = qr.modules.data;
      let d = '';
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) if (data[y * n + x]) d += `M${x + 2} ${y + 2}h1v1h-1z`;
      }
      return { d, n: n + 4 };
    } catch {
      return null;
    }
  }, [value]);
  if (!path) return null;
  return (
    <svg
      className={cx('eu-invite-qr', className)}
      width={size}
      height={size}
      viewBox={`0 0 ${path.n} ${path.n}`}
      role="img"
      aria-label={label ?? `QR code : ${value}`}
      shapeRendering="crispEdges"
    >
      <rect width={path.n} height={path.n} fill="#ffffff" rx={1} />
      <path d={path.d} fill="#000000" />
    </svg>
  );
}
