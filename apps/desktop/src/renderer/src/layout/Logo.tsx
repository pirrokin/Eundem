/** Logo d'Eundem : le signe (components/LogoMark) et, sur demande, le nom. */
import { LogoMark } from '../components/LogoMark';

export function Logo({ size = 28, withName = false }: { size?: number; withName?: boolean }) {
  return (
    <span className="eu-logo" data-with-name={withName || undefined}>
      <LogoMark size={size} />
      {withName && <span className="eu-logo__name">Eundem</span>}
    </span>
  );
}
