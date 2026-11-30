/**
 * Appli Windows : annonce une fois par lancement qu'une version plus récente est publiée sur le serveur
 * (`/api/info` → desktop.latestVersion, installeur servi par le serveur lui-même sous /updates/, sans GitHub ni quota).
 * Le toast mène à Réglages › Général › Mises à jour.
 */
import { appVersion, bridge } from '../lib/env';
import { navigate } from '../lib/navigation';
import { useConnection } from '../state/connection';
import { toast } from '../state/ui';

/** « 0.10.0 » > « 0.9.3 » : comparaison numérique par segment (suffixes ignorés). */
export function isNewerVersion(candidate: string | null | undefined, current: string): boolean {
  if (!candidate) return false;
  const parse = (v: string) => v.split(/[.+-]/).slice(0, 3).map((n) => Number.parseInt(n, 10) || 0);
  const a = parse(candidate);
  const b = parse(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

export function initUpdateNotice(): () => void {
  if (!bridge) return () => undefined;
  let announced = false;
  const check = () => {
    const latest = useConnection.getState().info?.desktop.latestVersion ?? null;
    if (announced || !isNewerVersion(latest, appVersion)) return;
    announced = true;
    toast({
      message: `Eundem ${latest} est disponible`,
      description: `Tu as la ${appVersion}. La mise à jour se télécharge depuis ton serveur.`,
      kind: 'info',
      duration: 12000,
      action: { label: 'Mettre à jour', onClick: () => navigate('/settings/general') },
    });
  };
  check();
  return useConnection.subscribe((cur, prev) => {
    if (cur.info !== prev.info) check();
  });
}
